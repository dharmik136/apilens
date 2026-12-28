package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
)

// exportOutput is an answer that chooses its own caching.
type exportOutput struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		OK bool `json:"ok"`
	}
}

func TestBrowserHeaders(t *testing.T) {
	s := newTestServer(t)
	RegisterMeta(s.API(), []string{"edge"})
	huma.Register(s.API(), huma.Operation{OperationID: "get-export", Method: http.MethodGet, Path: APIPrefix + "/export"},
		func(context.Context, *struct{}) (*exportOutput, error) {
			return &exportOutput{CacheControl: "private, no-store"}, nil
		})
	ok := func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) }
	s.Mux().HandleFunc("POST /v1/requests", ok)
	s.Mux().HandleFunc("GET /oauth/authorize", ok)
	s.Mux().HandleFunc("GET /.well-known/jwks.json", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "public, max-age=300")
	})
	s.Mux().HandleFunc("GET /api/v1/boom", func(http.ResponseWriter, *http.Request) { panic("boom") })
	h := s.Handler()

	for _, tc := range []struct {
		name, method, path string
		code               int
		policy, cache      string
	}{
		{"api answer", http.MethodGet, APIPrefix + "/meta", http.StatusOK, apiContentPolicy, "no-store"},
		{"api answer with its own caching", http.MethodGet, APIPrefix + "/export", http.StatusOK, apiContentPolicy, "private, no-store"},
		{"unknown api path", http.MethodGet, APIPrefix + "/nope", http.StatusNotFound, apiContentPolicy, "no-store"},
		{"the api prefix itself", http.MethodGet, APIPrefix, http.StatusNotFound, apiContentPolicy, "no-store"},
		{"panic under the api prefix", http.MethodGet, APIPrefix + "/boom", http.StatusInternalServerError, apiContentPolicy, "no-store"},
		{"a path that only starts alike", http.MethodGet, "/api/v1x", http.StatusNotFound, "", ""},
		{"ingest", http.MethodPost, "/v1/requests", http.StatusOK, "", ""},
		{"key set", http.MethodGet, "/.well-known/jwks.json", http.StatusOK, "", "public, max-age=300"},
		{"openid provider", http.MethodGet, "/oauth/authorize", http.StatusOK, "", ""},
		{"health", http.MethodGet, "/livez", http.StatusOK, "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(tc.method, tc.path, nil))
			if rec.Code != tc.code {
				t.Fatalf("status = %d, want %d: %s", rec.Code, tc.code, rec.Body)
			}
			for name, want := range map[string]string{
				"X-Content-Type-Options":  "nosniff",
				"Content-Security-Policy": tc.policy,
				"Cache-Control":           tc.cache,
			} {
				// Joined, so a value added next to the default shows up too.
				if got := strings.Join(rec.Header().Values(name), ", "); got != want {
					t.Errorf("%s = %q, want %q", name, got, want)
				}
			}
		})
	}
}
