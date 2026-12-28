//go:build integration

package query_test

import (
	"math"
	"net/http"
	"testing"
	"time"

	"github.com/apilens/apilens/internal/ingest/pipeline"
)

// TestEndpointsP99: the endpoints list returns each endpoint's p99, apart from its p95, from the
// rollups and from the raw requests (a status filter reads those).
func TestEndpointsP99(t *testing.T) {
	ctx, conn, mine, _, get := endpointRequestsEnv(t)
	at := time.Now().UTC().Add(-10 * time.Minute)
	row := func(path string, ms float64) pipeline.RequestRow {
		return pipeline.RequestRow{
			ProjectID: mine.ProjectID, AppID: mine.AppID, Environment: "production", Timestamp: at,
			Method: "GET", Path: path, RawPath: path, StatusCode: 200, ResponseTimeMs: ms,
		}
	}
	// /tail: 970 requests at 100 ms and 30 at 2000 ms, so p95 is 100 and p99 is 2000.
	// /rare: two requests, so p99 is the slower one.
	rows := []pipeline.RequestRow{row("/rare", 50), row("/rare", 900)}
	for i := range 1000 {
		ms := 100.0
		if i >= 970 {
			ms = 2000
		}
		rows = append(rows, row("/tail", ms))
	}
	if err := pipeline.ClickHouseInserters(conn).Requests(ctx, rows); err != nil {
		t.Fatal(err)
	}

	for _, q := range []string{"range=1h", "range=1h&status=2xx"} {
		var out struct {
			Endpoints []struct {
				Path     string  `json:"path"`
				Requests uint64  `json:"requests"`
				P50Ms    float64 `json:"p50_ms"`
				P95Ms    float64 `json:"p95_ms"`
				P99Ms    float64 `json:"p99_ms"`
			} `json:"endpoints"`
		}
		if code := get(mine.ReadKey, "/api/v1/traffic/endpoints?"+q, &out); code != http.StatusOK {
			t.Fatalf("%s: status %d", q, code)
		}
		if len(out.Endpoints) != 2 {
			t.Fatalf("%s: endpoints = %+v, want 2", q, out.Endpoints)
		}
		near := func(got, want float64) bool { return math.Abs(got-want) <= want*0.01 }
		tail, rare := out.Endpoints[0], out.Endpoints[1]
		if tail.Path != "/tail" || tail.Requests != 1000 || !near(tail.P50Ms, 100) || !near(tail.P95Ms, 100) || !near(tail.P99Ms, 2000) {
			t.Errorf("%s: /tail = %+v, want p50 and p95 100, p99 2000", q, tail)
		}
		if rare.Path != "/rare" || rare.Requests != 2 || !near(rare.P99Ms, 900) {
			t.Errorf("%s: /rare = %+v, want p99 900", q, rare)
		}
	}
}
