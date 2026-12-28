//go:build integration

package query_test

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"net/http"
	"net/url"
	"slices"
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

// Some reads go through fewer rows than the plain statement that defines
// their answer. The tests in this file run that plain statement on the same
// rows and want the same answer from the API.

// TestIngestStatusMatchesFullRead: the first and last request and the count
// of the last hour, for projects whose requests lie at any distance from now
// and from the oldest request of the table.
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

// TestRequestLogMatchesOneRead pages through the request log and wants the
// requests one read of the whole window gives, in the same order: around the
// edges of the steps the log is read in, with several requests at one time,
// and with filters that keep few or none.
func TestRequestLogMatchesOneRead(t *testing.T) {
	ctx, conn, mine, theirs, get := endpointRequestsEnv(t)
	rnd := rand.New(rand.NewPCG(1, 2))
	// The 7-day window ends at the next full hour, and the steps count back from there.
	end := time.Now().UTC().Truncate(time.Hour).Add(time.Hour)
	var at []time.Time
	for _, minutes := range []time.Duration{15, 75, 315, 1275, 5115} {
		edge := end.Add(-minutes * time.Minute)
		for _, off := range []time.Duration{-time.Second, -time.Millisecond, 0, time.Millisecond, time.Second} {
			at = append(at, edge.Add(off), edge.Add(off), edge.Add(off))
		}
	}
	for range 300 {
		ago := math.Pow(rnd.Float64(), 4) * float64(6*24*time.Hour) // most of them recent
		at = append(at, end.Add(-time.Duration(ago)-time.Second).Truncate(time.Millisecond))
	}
	rows := make([]pipeline.RequestRow, 0, len(at))
	for i, ts := range at {
		p := mine
		if i%7 == 6 {
			p = theirs
		}
		rows = append(rows, pipeline.RequestRow{
			ProjectID: p.ProjectID, AppID: p.AppID, Environment: []string{"production", "staging"}[rnd.IntN(2)], Timestamp: ts,
			Method: "GET", Path: "/orders", RawPath: "/orders", StatusCode: []uint16{200, 200, 404, 500}[rnd.IntN(4)], ResponseTimeMs: 10,
			Sampled: true, ResponsePayload: []string{`{"note":"paid"}`, `{"note":"refund"}`}[rnd.IntN(2)],
			TraceID: fmt.Sprintf("%016x%016x", rnd.Uint64(), rnd.Uint64()),
		})
	}
	if err := pipeline.ClickHouseInserters(conn).Requests(ctx, rows); err != nil {
		t.Fatal(err)
	}

	from, to := end.Add(-30*time.Hour), end.Add(-20*time.Minute)
	for _, tc := range []struct{ params, where string }{
		{"", ""},
		{"&env=staging", " AND environment = 'staging'"},
		{"&filter=" + url.QueryEscape("status:eq:500"), " AND status_code = 500"},
		{"&payload_contains=REFUND", " AND response_payload ILIKE '%refund%'"},
		{"&url_contains=nothing", " AND 0"},
		{
			"&from=" + from.Format(time.RFC3339) + "&to=" + to.Format(time.RFC3339),
			fmt.Sprintf(" AND timestamp >= toDateTime(%d) AND timestamp < toDateTime(%d)", from.Unix(), to.Unix()),
		},
	} {
		want := []string{}
		stored, err := conn.Query(ctx, `SELECT toUnixTimestamp64Milli(timestamp), trace_id FROM api_requests
			WHERE project_id = ?`+tc.where+` ORDER BY timestamp DESC, trace_id DESC`, mine.ProjectID)
		if err != nil {
			t.Fatal(err)
		}
		for stored.Next() {
			var (
				ms    int64
				trace string
			)
			if err := stored.Scan(&ms, &trace); err != nil {
				t.Fatal(err)
			}
			want = append(want, fmt.Sprint(ms, " ", trace))
		}
		_ = stored.Close()
		if err := stored.Err(); err != nil {
			t.Fatal(err)
		}
		if (len(want) == 0) != (tc.where == " AND 0") {
			t.Fatalf("%q: %d requests to compare", tc.params, len(want))
		}
		for _, limit := range []int{3, 50, 200} {
			got, cursor := []string{}, ""
			for {
				var page struct {
					Requests []struct {
						Timestamp time.Time `json:"timestamp"`
						TraceID   string    `json:"trace_id"`
					} `json:"requests"`
					NextCursor string `json:"next_cursor"`
				}
				path := fmt.Sprintf("/api/v1/requests?range=7d&limit=%d%s&cursor=%s", limit, tc.params, url.QueryEscape(cursor))
				if code := get(mine.ReadKey, path, &page); code != http.StatusOK {
					t.Fatalf("GET %s = %d", path, code)
				}
				if page.Requests == nil || len(page.Requests) > limit || (page.NextCursor != "" && len(page.Requests) != limit) {
					t.Fatalf("GET %s: %d requests, next cursor %q", path, len(page.Requests), page.NextCursor)
				}
				for _, r := range page.Requests {
					got = append(got, fmt.Sprint(r.Timestamp.UnixMilli(), " ", r.TraceID))
				}
				if cursor = page.NextCursor; cursor == "" || len(got) > len(want) {
					break
				}
			}
			if !slices.Equal(got, want) {
				t.Errorf("%q in pages of %d: %d requests, want the %d of one read in the same order", tc.params, limit, len(got), len(want))
			}
		}
	}
}

// TestConsumersMatchSeparateReads: the totals, summary, series and total of
// the consumers read, which come from one statement, against one plain
// statement for each of them.
func TestConsumersMatchSeparateReads(t *testing.T) {
	ctx, conn, mine, theirs, get := endpointRequestsEnv(t)
	rnd := rand.New(rand.NewPCG(3, 4))
	now := time.Now().UTC().Truncate(time.Millisecond)
	rows := make([]pipeline.RequestRow, 0, 2000)
	for i := range cap(rows) {
		p := mine
		if i%5 == 4 {
			p = theirs // the same consumer ids, seen at other times
		}
		// Consumer k is not seen before k*3 hours ago, so some are new in each range.
		k := rnd.IntN(40)
		consumer, name := fmt.Sprintf("c%02d", k), []string{"Alice", "Bob", ""}[k%3]
		if k == 0 {
			consumer = ""
		}
		ago := time.Duration(math.Pow(rnd.Float64(), 3) * float64(k+1) * float64(3*time.Hour))
		rows = append(rows, pipeline.RequestRow{
			ProjectID: p.ProjectID, AppID: p.AppID, Environment: []string{"production", "staging"}[rnd.IntN(2)], Timestamp: now.Add(-ago),
			Method: "GET", Path: []string{"/orders", "/users"}[rnd.IntN(2)], RawPath: "/", ResponseTimeMs: 10,
			StatusCode: []uint16{200, 204, 302, 404, 422, 500, 503}[rnd.IntN(7)],
			ConsumerID: consumer, ConsumerName: name, ConsumerGroup: []string{"Acme", "Globex", ""}[rnd.IntN(3)],
		})
	}
	if err := pipeline.ClickHouseInserters(conn).Requests(ctx, rows); err != nil {
		t.Fatal(err)
	}

	type counts struct {
		Consumers uint64 `json:"consumers"`
		New       uint64 `json:"new"`
		Returning uint64 `json:"returning"`
	}
	type split struct {
		Requests     uint64 `json:"requests"`
		Successful   uint64 `json:"successful"`
		ClientErrors uint64 `json:"client_errors"`
		ServerErrors uint64 `json:"server_errors"`
	}
	const (
		firstSeen = `(SELECT consumer_id, min(first_seen) AS first_seen FROM api_consumers WHERE project_id = ? GROUP BY consumer_id)`
		byName    = ` HAVING positionCaseInsensitiveUTF8(consumer_id, 'ali') > 0 OR positionCaseInsensitiveUTF8(name, 'ali') > 0`
	)
	old := now.Add(-6 * 24 * time.Hour).Truncate(time.Hour)
	for _, tc := range []struct{ params, where, having string }{
		{"range=1h", "", ""},
		{"range=24h", "", ""},
		{"range=7d", "", ""},
		{"range=24h&env=staging", " AND environment = 'staging'", ""},
		{"range=24h&group=Acme", " AND consumer_group = 'Acme'", ""},
		{"range=24h&status=5xx", " AND status_code >= 500", ""},
		{"range=7d&path=/users&method=GET", " AND path = '/users'", ""},
		{"range=24h&search=ali", "", byName},
		{"range=24h&search=nobody", "", " HAVING 0"},
		// A window without a single request.
		{"from=" + old.Format(time.RFC3339) + "&to=" + old.Add(time.Hour).Format(time.RFC3339), "", ""},
	} {
		var got struct {
			From          time.Time `json:"from"`
			To            time.Time `json:"to"`
			BucketSeconds int       `json:"bucket_seconds"`
			Total         uint64    `json:"total"`
			Totals        split     `json:"totals"`
			Summary       counts    `json:"summary"`
			Points        []struct {
				TS time.Time `json:"ts"`
				counts
			} `json:"points"`
		}
		if code := get(mine.ReadKey, "/api/v1/consumers?"+tc.params, &got); code != http.StatusOK {
			t.Fatalf("%s = %d", tc.params, code)
		}
		where := `project_id = ? AND timestamp >= ? AND timestamp < ? AND consumer_id != ''` + tc.where
		args := []any{mine.ProjectID, got.From, got.To}

		var (
			total   uint64
			totals  split
			summary counts
		)
		if err := conn.QueryRow(ctx, `SELECT count() FROM (SELECT consumer_id, argMax(consumer_name, timestamp) AS name
			FROM api_requests WHERE `+where+` GROUP BY consumer_id`+tc.having+`)`, args...).Scan(&total); err != nil {
			t.Fatal(err)
		}
		if err := conn.QueryRow(ctx, `SELECT count(), countIf(status_code < 400), countIf(status_code >= 400 AND status_code < 500), countIf(status_code >= 500)
			FROM api_requests WHERE `+where, args...).Scan(&totals.Requests, &totals.Successful, &totals.ClientErrors, &totals.ServerErrors); err != nil {
			t.Fatal(err)
		}
		if err := conn.QueryRow(ctx, `SELECT count(), countIf(f.first_seen >= ?) FROM (SELECT DISTINCT consumer_id FROM api_requests WHERE `+where+`) AS r
			LEFT JOIN `+firstSeen+` AS f ON r.consumer_id = f.consumer_id`,
			append(append([]any{got.From}, args...), mine.ProjectID)...).Scan(&summary.Consumers, &summary.New); err != nil {
			t.Fatal(err)
		}
		summary.Returning = summary.Consumers - summary.New
		if got.Total != total || got.Totals != totals || got.Summary != summary {
			t.Errorf("%s: total %d, totals %+v, summary %+v, want %d, %+v, %+v", tc.params, got.Total, got.Totals, got.Summary, total, totals, summary)
		}

		points := map[int64]counts{}
		perBucket, err := conn.Query(ctx, fmt.Sprintf(`
			SELECT r.t, count(), countIf(f.first_seen >= r.t AND f.first_seen < r.t + INTERVAL %[1]d SECOND)
			FROM (SELECT DISTINCT toDateTime(toStartOfInterval(timestamp, INTERVAL %[1]d SECOND), 'UTC') AS t, consumer_id
			      FROM api_requests WHERE %[2]s) AS r
			LEFT JOIN %[3]s AS f ON r.consumer_id = f.consumer_id
			GROUP BY r.t`, got.BucketSeconds, where, firstSeen), append(append([]any{}, args...), mine.ProjectID)...)
		if err != nil {
			t.Fatal(err)
		}
		for perBucket.Next() {
			var (
				ts time.Time
				c  counts
			)
			if err := perBucket.Scan(&ts, &c.Consumers, &c.New); err != nil {
				t.Fatal(err)
			}
			c.Returning = c.Consumers - c.New
			points[ts.Unix()] = c
		}
		_ = perBucket.Close()
		if err := perBucket.Err(); err != nil {
			t.Fatal(err)
		}
		seen := 0
		for _, p := range got.Points {
			if p.counts != points[p.TS.Unix()] {
				t.Errorf("%s: bucket %s = %+v, want %+v", tc.params, p.TS, p.counts, points[p.TS.Unix()])
			}
			if p.Consumers > 0 {
				seen++
			}
		}
		if seen != len(points) {
			t.Errorf("%s: %d buckets with consumers, want %d", tc.params, seen, len(points))
		}
	}
}

// TestEndpointApdexMatchesTextKey: the Apdex of the endpoint table is counted
// per app, method and path; the definition is per text key of the three.
func TestEndpointApdexMatchesTextKey(t *testing.T) {
	ctx, conn, mine, theirs, get := endpointRequestsEnv(t)
	rnd := rand.New(rand.NewPCG(5, 6))
	now := time.Now().UTC().Truncate(time.Millisecond)
	apps := []uuid.UUID{mine.AppID, uuid.New(), uuid.New()}
	rows := make([]pipeline.RequestRow, 0, 1500)
	for i := range cap(rows) {
		project := mine.ProjectID
		if i%6 == 5 {
			project = theirs.ProjectID
		}
		rows = append(rows, pipeline.RequestRow{
			ProjectID: project, AppID: apps[rnd.IntN(len(apps))], Environment: "production",
			Timestamp: now.Add(-time.Duration(rnd.Int64N(int64(20 * time.Hour)))),
			Method:    []string{"GET", "POST", "DELETE"}[rnd.IntN(3)],
			// Paths that read alike once app, method and path are one text.
			Path: []string{"/a", "/a b", "GET /a", "/a/{id}", "/b"}[rnd.IntN(5)], RawPath: "/",
			StatusCode: []uint16{200, 200, 404, 500}[rnd.IntN(4)], ResponseTimeMs: float64(rnd.IntN(4000)),
		})
	}
	if err := pipeline.ClickHouseInserters(conn).Requests(ctx, rows); err != nil {
		t.Fatal(err)
	}

	want := map[string]float64{}
	stored, err := conn.Query(ctx, `
		SELECT concat(toString(app_id), ' ', method, ' ', path) AS k,
		       count(), countIf(status_code < 500 AND response_time_ms <= 500),
		       countIf(status_code < 500 AND response_time_ms > 500 AND response_time_ms <= 2000)
		FROM api_requests WHERE project_id = ? GROUP BY k`, mine.ProjectID)
	if err != nil {
		t.Fatal(err)
	}
	for stored.Next() {
		var (
			key                         string
			count, satisfied, tolerated uint64
		)
		if err := stored.Scan(&key, &count, &satisfied, &tolerated); err != nil {
			t.Fatal(err)
		}
		want[key] = math.Round((float64(satisfied)+float64(tolerated)/2)/float64(count)*100) / 100
	}
	_ = stored.Close()
	if err := stored.Err(); err != nil {
		t.Fatal(err)
	}

	var got struct {
		Endpoints []struct {
			AppID  string   `json:"app_id"`
			Method string   `json:"method"`
			Path   string   `json:"path"`
			Apdex  *float64 `json:"apdex"`
		} `json:"endpoints"`
	}
	if code := get(mine.ReadKey, "/api/v1/traffic/endpoints?range=24h&limit=500", &got); code != http.StatusOK {
		t.Fatalf("endpoints = %d", code)
	}
	if len(got.Endpoints) != len(want) {
		t.Fatalf("%d endpoints, want %d", len(got.Endpoints), len(want))
	}
	for _, e := range got.Endpoints {
		key := e.AppID + " " + e.Method + " " + e.Path
		if score, ok := want[key]; !ok || e.Apdex == nil || *e.Apdex != score {
			t.Errorf("%q: apdex %v, want %v", key, e.Apdex, score)
		}
	}
}
