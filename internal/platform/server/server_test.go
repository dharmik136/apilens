package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/apilens/apilens/internal/platform/config"
)

func newTestServer(t *testing.T) *Server {
	t.Helper()
	return New(config.ServerConfig{Addr: ":0", PublicMetrics: true}, slog.New(slog.NewTextHandler(io.Discard, nil)), prometheus.NewRegistry())
}

func TestHealthEndpoints(t *testing.T) {
	s := newTestServer(t)
	s.AddReadinessCheck("ok", func(context.Context) error { return nil })
	h := s.Handler()

	for _, path := range []string{"/livez", "/readyz", "/metrics"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK {
			t.Errorf("%s = %d", path, rec.Code)
		}
	}

	s.draining.Store(true)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if !strings.Contains(rec.Body.String(), "draining") {
		t.Fatalf("expected draining, got %s", rec.Body)
	}
}

// /readyz is unauthenticated: it names the failed checks, and only the log
// has their errors.
func TestReadyzKeepsErrorsInTheLog(t *testing.T) {
	const detail = "dial tcp 10.0.0.7:5432: user=apilens refused"
	var logs bytes.Buffer
	s := New(config.ServerConfig{Addr: ":0"}, slog.New(slog.NewTextHandler(&logs, nil)), prometheus.NewRegistry())
	s.AddReadinessCheck("ok", func(context.Context) error { return nil })
	s.AddReadinessCheck("db", func(context.Context) error { return errors.New(detail) })

	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("readyz = %d %s", rec.Code, rec.Body)
	}
	if got, want := strings.TrimSpace(rec.Body.String()), `{"failed":["db"],"status":"unavailable"}`; got != want {
		t.Errorf("readyz body = %s, want %s", got, want)
	}
	if !strings.Contains(logs.String(), "check=db") || !strings.Contains(logs.String(), detail) {
		t.Errorf("log misses the failed check or its error: %s", logs.String())
	}
}

// The admin listener always has /metrics and, with server.pprof, pprof. The
// public one has /metrics only with server.public_metrics, and never pprof.
func TestMetricsAndPprofListeners(t *testing.T) {
	for _, cfg := range []config.ServerConfig{
		{},
		{PublicMetrics: true},
		{Pprof: true},
		{PublicMetrics: true, Pprof: true},
	} {
		s := New(cfg, slog.New(slog.NewTextHandler(io.Discard, nil)), prometheus.NewRegistry())
		public, admin := s.Handler(), s.adminServer().Handler
		// Counted once it is answered, so /metrics has a request to show.
		public.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/livez", nil))

		for _, tc := range []struct {
			listener string
			handler  http.Handler
			path     string
			served   bool
		}{
			{"public", public, "/metrics", cfg.PublicMetrics},
			{"public", public, "/debug/pprof/", false},
			{"public", public, "/debug/pprof/heap", false},
			{"admin", admin, "/metrics", true},
			{"admin", admin, "/debug/pprof/", cfg.Pprof},
			{"admin", admin, "/debug/pprof/heap", cfg.Pprof},
			{"admin", admin, "/debug/pprof/cmdline", cfg.Pprof},
		} {
			want := http.StatusNotFound
			if tc.served {
				want = http.StatusOK
			}
			rec := httptest.NewRecorder()
			tc.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, tc.path, nil))
			if rec.Code != want {
				t.Errorf("public_metrics=%t pprof=%t: %s %s = %d, want %d", cfg.PublicMetrics, cfg.Pprof, tc.listener, tc.path, rec.Code, want)
			}
			if tc.path == "/metrics" && tc.served && !strings.Contains(rec.Body.String(), "apilens_http_requests_total") {
				t.Errorf("public_metrics=%t pprof=%t: %s /metrics has no request count", cfg.PublicMetrics, cfg.Pprof, tc.listener)
			}
		}
	}
}

func TestMetaAndOpenAPI(t *testing.T) {
	s := newTestServer(t)
	RegisterMeta(s.API(), []string{"edge"})
	h := s.Handler()

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/meta", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("meta = %d %s", rec.Code, rec.Body)
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body["name"] != "apilens" {
		t.Fatalf("body = %v", body)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/openapi.json", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"get-meta"`) {
		t.Fatalf("openapi = %d", rec.Code)
	}
	for _, tag := range []string{TagAuth, TagUsers, TagOrganizations, TagProjects} {
		if !strings.Contains(rec.Body.String(), `"name":"`+tag+`"`) {
			t.Fatalf("openapi.json does not list tag %q", tag)
		}
	}
}

func TestPanicIsRecovered(t *testing.T) {
	s := newTestServer(t)
	s.Mux().HandleFunc("GET /boom", func(http.ResponseWriter, *http.Request) { panic("boom") })
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/boom", nil))
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("code = %d", rec.Code)
	}
}

func TestUseMiddlewareOrder(t *testing.T) {
	s := newTestServer(t)
	var order []string
	for _, name := range []string{"a", "b"} {
		s.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				order = append(order, name)
				next.ServeHTTP(w, r)
			})
		})
	}
	rec := httptest.NewRecorder()
	// Middleware also sees requests that match no route.
	s.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/nope", nil))
	if rec.Code != http.StatusNotFound || strings.Join(order, ",") != "a,b" {
		t.Fatalf("code=%d order=%v", rec.Code, order)
	}
}
