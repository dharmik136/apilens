//go:build integration

package query_test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apilens/apilens/internal/analytics/query"
	"github.com/apilens/apilens/internal/controlplane/bootstrap"
	"github.com/apilens/apilens/internal/controlplane/store/db"
	"github.com/apilens/apilens/internal/ingest/pipeline"
	"github.com/apilens/apilens/internal/migrations"
	"github.com/apilens/apilens/internal/platform/ch"
	"github.com/apilens/apilens/internal/testutil"
)

// TestIngestStatusMatchesFullRead: ingest status reads only the requests
// around a project's first and last hour. Its answer must be that of one read
// of all of them, for projects whose requests lie at any distance from now and
// from the oldest request of the table.
func TestIngestStatusMatchesFullRead(t *testing.T) {
	ctx := context.Background()
	pool := testutil.MigratedPostgres(t)
	chCfg := testutil.ClickHouse(t)
	if err := migrations.UpClickHouse(ctx, chCfg, testutil.Logger(t)); err != nil {
		t.Fatal(err)
	}
	conn, err := ch.Connect(ctx, chCfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })

	const (
		day = 24 * time.Hour
		// The day retention removes below. The hourly rollup keeps its hours.
		dropped = 60 * day
	)
	now := time.Now().UTC().Truncate(time.Millisecond)
	projects := map[string]struct {
		ages []time.Duration // how long ago each request was made
		left uint64          // requests left once the day is dropped
	}{
		"steady":  {[]time.Duration{40 * day, 39 * day, 3 * day, 90 * time.Minute, 30 * time.Minute, time.Minute}, 6},
		"new":     {[]time.Duration{2 * day, 5 * time.Hour, 10 * time.Minute}, 3},
		"quiet":   {[]time.Duration{20 * day, 3*day + time.Hour, 3 * day}, 3},
		"stopped": {[]time.Duration{40*day - time.Hour, 35 * day}, 2},
		"ahead":   {[]time.Duration{2 * time.Hour, 10 * time.Minute, -10 * time.Minute}, 3},
		"older":   {[]time.Duration{dropped, 40*day - 2*time.Hour, time.Minute}, 2},
		"gap":     {[]time.Duration{dropped, 12 * day, 2 * time.Minute}, 2},
		"gone":    {[]time.Duration{dropped}, 0},
		"empty":   {nil, 0},
	}
	checker := projectChecker{}
	ids := map[string]uuid.UUID{}
	var rows []pipeline.RequestRow
	for name, p := range projects {
		seed, err := bootstrap.Seed(ctx, pool, bootstrap.Options{OrgSlug: "acme", ProjectSlug: name, AppSlug: "api", Environment: "production"})
		if err != nil {
			t.Fatal(err)
		}
		ids[name], checker[seed.ProjectID.String()] = seed.ProjectID, true
		for i, ago := range p.ages {
			app := seed.AppID
			if i%2 == 1 {
				app = uuid.New()
			}
			rows = append(rows, pipeline.RequestRow{
				ProjectID: seed.ProjectID, AppID: app, Environment: "production", Timestamp: now.Add(-ago),
				Method: "GET", Path: "/", RawPath: "/", StatusCode: 200,
			})
		}
	}
	if err := pipeline.ClickHouseInserters(conn).Requests(ctx, rows); err != nil {
		t.Fatal(err)
	}
	if err := conn.Exec(ctx, `ALTER TABLE api_requests DROP PARTITION '`+now.Add(-dropped).Format(time.DateOnly)+`'`); err != nil {
		t.Fatal(err)
	}

	type status struct {
		Received bool       `json:"received"`
		FirstAt  *time.Time `json:"first_at"`
		LastAt   *time.Time `json:"last_at"`
		Count1h  uint64     `json:"count_1h"`
	}
	ts := signedInServer(t, pool, query.NewService(conn, db.New(pool)), checker)
	get := func(project string) (out status) {
		t.Helper()
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/v1/projects/"+project+"/ingest-status", nil)
		req.Header.Set(testUserHeader, uuid.NewString())
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s: status = %d", project, resp.StatusCode)
		}
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	for name, p := range projects {
		var (
			count, hour uint64
			first, last time.Time
		)
		if err := conn.QueryRow(ctx, `SELECT count(), min(timestamp), max(timestamp), countIf(timestamp >= ?)
			FROM api_requests WHERE project_id = ?`, time.Now().UTC().Add(-time.Hour), ids[name]).Scan(&count, &first, &last, &hour); err != nil {
			t.Fatal(err)
		}
		if count != p.left {
			t.Fatalf("%s: %d requests stored, want %d", name, count, p.left)
		}
		got := get(name)
		same := got.Received == (count > 0) && got.Count1h == hour && (got.FirstAt != nil) == (count > 0) && (got.LastAt != nil) == (count > 0)
		if same && count > 0 {
			same = got.FirstAt.Equal(first) && got.LastAt.Equal(last)
		}
		if !same {
			t.Errorf("%s: %+v (first %v, last %v), want %d requests from %s to %s, %d in the last hour",
				name, got, got.FirstAt, got.LastAt, count, first, last, hour)
		}
	}
}
