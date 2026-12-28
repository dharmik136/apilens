//go:build integration && querybench

package query_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/ClickHouse/clickhouse-go/v2/lib/driver"
	"github.com/google/uuid"

	"github.com/apilens/apilens/internal/analytics/query"
	"github.com/apilens/apilens/internal/controlplane/store/db"
	"github.com/apilens/apilens/internal/ingest/pipeline"
	"github.com/apilens/apilens/internal/migrations"
	"github.com/apilens/apilens/internal/platform/ch"
	"github.com/apilens/apilens/internal/platform/config"
	"github.com/apilens/apilens/internal/testutil"
)

// The steps of tools/querybench/run.sh, which starts ClickHouse and sets the
// variables: load the data, measure the dashboard's reads with one version of
// the code, and compare two such measurements.

func benchEnv(name, otherwise string) string {
	if v := os.Getenv("QUERYBENCH_" + name); v != "" {
		return v
	}
	return otherwise
}

func benchNumber(t *testing.T, name string, otherwise int64) int64 {
	t.Helper()
	n, err := strconv.ParseInt(benchEnv(name, strconv.FormatInt(otherwise, 10)), 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

// benchEnd is the full hour the data ends at.
func benchEnd(t *testing.T) time.Time {
	t.Helper()
	end, err := time.Parse(time.RFC3339, benchEnv("END", ""))
	if err != nil || !end.Equal(end.Truncate(time.Hour)) {
		t.Fatalf("QUERYBENCH_END must be a full hour: %v", err)
	}
	return end.UTC()
}

func benchClickHouse(t *testing.T) driver.Conn {
	t.Helper()
	cfg := config.ClickHouseConfig{
		Addr: []string{benchEnv("ADDR", "127.0.0.1:19000")}, Database: "apilens", Username: "apilens", Password: "apilens",
		MaxOpenConns: 8, DialTimeout: 10 * time.Second,
	}
	if err := migrations.UpClickHouse(context.Background(), cfg, testutil.Logger(t)); err != nil {
		t.Fatal(err)
	}
	conn, err := ch.Connect(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return conn
}

// TestQueryBenchLoad inserts the data, newest hour first, through the
// server's own inserters, so the rollups are fed as in an install. When
// QUERYBENCH_MINUTES run out, it stops at a shorter history.
func TestQueryBenchLoad(t *testing.T) {
	ctx := context.Background()
	conn := benchClickHouse(t)
	want, end := benchNumber(t, "ROWS", 50_000_000), benchEnd(t)
	deadline := time.Now().Add(time.Duration(benchNumber(t, "MINUTES", 45)) * time.Minute)
	data := newBenchData(end)
	insert := pipeline.ClickHouseInserters(conn)

	type batch struct{ project, hour, part, rows int }
	jobs := make(chan batch)
	var (
		wg     sync.WaitGroup
		loaded atomic.Int64
		failed atomic.Bool
	)
	for range 4 {
		wg.Go(func() {
			for b := range jobs {
				rows, logs, spans := data.batch(b.project, b.hour, b.part, b.rows)
				err := insert.Requests(ctx, rows)
				if err == nil && len(logs) > 0 {
					err = insert.Logs(ctx, logs)
				}
				if err == nil && len(spans) > 0 {
					err = insert.Spans(ctx, spans)
				}
				if err != nil {
					failed.Store(true)
					t.Errorf("insert %+v: %v", b, err)
					continue
				}
				loaded.Add(int64(len(rows)))
			}
		})
	}
	start, hours := time.Now(), 0
	for h := range benchHours {
		if failed.Load() || time.Now().After(deadline) {
			break
		}
		for p := range data.projects {
			for n, part := data.hourly(p, h, want), 0; n > 0; n, part = n-benchBatch, part+1 {
				jobs <- batch{p, h, part, min(n, benchBatch)}
			}
		}
		if hours++; hours%24 == 0 {
			took := time.Since(start).Seconds()
			fmt.Printf("loaded %2d days, %d requests, %.0f s, %.0f requests/s\n", hours/24, loaded.Load(), took, float64(loaded.Load())/took)
		}
	}
	close(jobs)
	wg.Wait()
	if failed.Load() {
		t.FailNow()
	}
	fmt.Printf("loaded %d requests over %d hours in %s\n", loaded.Load(), hours, time.Since(start).Round(time.Second))

	// Let the merges of the inserted parts finish, as they have in an install.
	for wait := time.Now(); time.Since(wait) < 6*time.Minute; time.Sleep(2 * time.Second) {
		var merges uint64
		if err := conn.QueryRow(ctx, `SELECT count() FROM system.merges`).Scan(&merges); err != nil {
			t.Fatal(err)
		}
		if merges == 0 {
			fmt.Printf("merges finished after %s\n", time.Since(wait).Round(time.Second))
			break
		}
	}
	printTables(t, conn)
}

func printTables(t *testing.T, conn driver.Conn) {
	t.Helper()
	rows, err := conn.Query(context.Background(), `
		SELECT table, sum(rows) AS n, count(), formatReadableSize(sum(bytes_on_disk)), formatReadableSize(sum(data_uncompressed_bytes))
		FROM system.parts WHERE active AND database = currentDatabase() GROUP BY table HAVING n > 0 ORDER BY sum(bytes_on_disk) DESC`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	fmt.Printf("%-32s %12s %6s %12s %12s\n", "table", "rows", "parts", "on disk", "uncompressed")
	for rows.Next() {
		var (
			table, disk, plain string
			n, parts           uint64
		)
		if err := rows.Scan(&table, &n, &parts, &disk, &plain); err != nil {
			t.Fatal(err)
		}
		fmt.Printf("%-32s %12d %6d %12s %12s\n", table, n, parts, disk, plain)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
}

// recordingConn gives every statement its own query id, to find it in
// system.query_log.
type recordingConn struct {
	driver.Conn
	mu  sync.Mutex
	ids []string
}

func (c *recordingConn) record(ctx context.Context) context.Context {
	id := uuid.NewString()
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ids = append(c.ids, id)
	return clickhouse.Context(ctx, clickhouse.WithQueryID(id))
}

// take returns the ids recorded since the last call.
func (c *recordingConn) take() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	ids := c.ids
	c.ids = nil
	return ids
}

func (c *recordingConn) Query(ctx context.Context, q string, args ...any) (driver.Rows, error) {
	return c.Conn.Query(c.record(ctx), q, args...)
}

func (c *recordingConn) QueryRow(ctx context.Context, q string, args ...any) driver.Row {
	return c.Conn.QueryRow(c.record(ctx), q, args...)
}

func (c *recordingConn) Select(ctx context.Context, dest any, q string, args ...any) error {
	return c.Conn.Select(c.record(ctx), dest, q, args...)
}

func (c *recordingConn) Exec(ctx context.Context, q string, args ...any) error {
	return c.Conn.Exec(c.record(ctx), q, args...)
}

// benchCall is one thing a person sees in the dashboard. Its reads run one
// after another, although a browser sends some of them side by side.
type benchCall struct {
	Page, Name, Range string
	paths             []string
	body              string // of a POST
}

func benchCalls(requestID string, data *benchData) []benchCall {
	var out []benchCall
	add := func(page, name, span string, paths ...string) {
		for i := range paths {
			paths[i] = strings.ReplaceAll(paths[i], "$R", span)
		}
		out = append(out, benchCall{Page: page, Name: name, Range: span, paths: paths})
	}
	facets := func(limit int, filter string, fields ...string) (paths []string) {
		for _, f := range fields {
			paths = append(paths, fmt.Sprintf("/requests/facets?field=%s&range=$R&limit=%d%s", f, limit, filter))
		}
		return paths
	}
	filter := func(text string) string { return "&filter=" + url.QueryEscape(text) }
	production := filter("env:eq:production")
	busiest := data.routes[0]
	endpoint := "/endpoints/" + busiest.method + "/" + url.PathEscape(busiest.path)

	add("Project list", "open a project (status)", "all", "/projects/main/ingest-status")
	for _, span := range []string{"1h", "24h", "7d"} {
		add("Traffic", "summary", span, "/traffic/summary?range=$R&env=production")
		add("Traffic", "chart", span, "/traffic/timeseries?range=$R&env=production")
		add("Traffic", "endpoint table", span, "/traffic/endpoints?range=$R&env=production&limit=500")
		add("Traffic", "filter values (5 reads)", span, append(facets(20, production, "method", "app", "consumer", "status"), facets(20, "", "env")...)...)
		add("Traffic", "consumers card", span, "/consumers?range=$R&env=production&limit=1")
	}
	for _, span := range []string{"1h", "24h", "7d"} {
		add("Explore", "list", span, "/requests?range=$R&limit=100")
		timeline := "/requests/timeline?range=$R"
		if span == "1h" {
			timeline += "&bucket=minute"
		}
		add("Explore", "chart", span, timeline)
		add("Explore", "values of path", span, facets(50, "", "path")...)
		add("Explore", "values of consumer", span, facets(50, "", "consumer")...)
		add("Explore", "list, status 500", span, "/requests?range=$R&limit=100"+filter("status:eq:500"))
		add("Explore", "list, nothing matches", span, "/requests?range=$R&limit=100"+filter("path:eq:/none"))
	}
	for _, text := range []struct{ name, needle string }{{"common text", "refund"}, {"rare text", benchRare}, {"text not there", "no-such-text-41"}} {
		for _, span := range []string{"1h", "24h", "7d"} {
			add("Explore", "body search, list, "+text.name, span, "/requests?range=$R&limit=100"+filter("payload:contains:"+text.needle))
			add("Explore", "body search, chart, "+text.name, span, "/requests/timeline?range=$R"+filter("payload:contains:"+text.needle))
		}
	}
	add("Explore", "one request", "24h", "/requests/"+url.PathEscape(requestID))
	add("Explore", "field names", "all", "/requests/fields?limit=100")
	add("Explore", "one consumer", "24h", "/consumers/"+data.consumers[0].id+"?range=$R&limit=10")
	for _, span := range []string{"24h", "7d"} {
		add("Insights", "consumers", span, "/consumers?range=$R&limit=100")
		add("Insights", "errors by status", span, "/errors/status?range=$R")
		add("Insights", "errors", span, "/errors?range=$R")
		add("Insights", "latency", span, "/traffic/latency?range=$R")
		add("Insights", "slowest requests", span, "/requests/slowest?range=$R")
		add("Insights", "one endpoint, requests", span, endpoint+"/requests?range=$R")
		add("Insights", "one endpoint, latency", span, endpoint+"/latency?range=$R")
		add("Insights", "one endpoint, errors", span, endpoint+"/errors?range=$R")
	}
	for _, q := range []struct{ name, span, measures, group string }{
		{"query: requests over time", "30d", `{"measure":"requests"}`, ""},
		{"query: consumers per group", "7d", `{"measure":"consumers"}`, `,"group_by":["consumer_group"]`},
	} {
		kind := "timeseries"
		if q.group != "" {
			kind = "scalar"
		}
		out = append(out, benchCall{
			Page: "Insights", Name: q.name, Range: q.span, paths: []string{"/query"},
			body: `{"dataset":"requests","request_type":"` + kind + `","time":{"range":"` + q.span + `"},"aggregations":[` + q.measures + `]` + q.group + `}`,
		})
	}
	return out
}

// benchResult is one call measured with one version of the code: medians of
// its runs, and its answer.
type benchResult struct {
	Page, Name, Range           string
	Runs, Statements            int
	Error                       string `json:",omitempty"`
	Millis, Fastest, Slowest    float64
	ReadRows, ReadBytes, Memory uint64
	Steady                      bool // every run gave the same answer
	Answer                      []json.RawMessage
}

type statementStats struct {
	ms, rows, bytes, memory uint64
	text                    string
}

func median[T float64 | uint64](v []T) T {
	s := slices.Sorted(slices.Values(v))
	return s[len(s)/2]
}

// TestQueryBenchMeasure times the calls against the loaded data and writes
// the results to QUERYBENCH_OUT.
func TestQueryBenchMeasure(t *testing.T) {
	ctx := context.Background()
	conn := benchClickHouse(t)
	end := benchEnd(t)
	data := newBenchData(end)

	pool := testutil.MigratedPostgres(t)
	q := db.New(pool)
	org := benchID("org")
	if _, err := q.UpsertOrganization(ctx, db.UpsertOrganizationParams{ID: org, Slug: "querybench", Name: "querybench"}); err != nil {
		t.Fatal(err)
	}
	checker := projectChecker{}
	for _, p := range data.projects {
		if _, err := q.UpsertProject(ctx, db.UpsertProjectParams{ID: p.id, OrgID: org, Slug: p.slug, Name: p.slug}); err != nil {
			t.Fatal(err)
		}
		for i, app := range p.apps {
			name := []string{"storefront", "orders", "billing", "search"}[i]
			if _, err := q.UpsertApp(ctx, db.UpsertAppParams{ID: app, ProjectID: p.id, Slug: name, Name: name, Framework: "fastapi"}); err != nil {
				t.Fatal(err)
			}
		}
		for _, env := range []string{"production", "staging", "development"} {
			if _, err := q.UpsertEnvironment(ctx, db.UpsertEnvironmentParams{ID: benchID(p.slug + "/env/" + env), ProjectID: p.id, Name: env}); err != nil {
				t.Fatal(err)
			}
		}
		checker[p.id.String()] = true
	}
	rec := &recordingConn{Conn: conn}
	svc := query.NewService(rec, q)
	svc.SetNow(func() time.Time { return end.Add(-30 * time.Second) })
	ts := signedInServer(t, pool, svc, checker)

	user := uuid.NewString()
	call := func(path, body string) ([]byte, error) {
		sep := "?"
		if strings.Contains(path, "?") {
			sep = "&"
		}
		method, payload := http.MethodGet, io.Reader(nil)
		if body != "" {
			method, payload = http.MethodPost, strings.NewReader(body)
		}
		req, err := http.NewRequestWithContext(ctx, method, ts.URL+"/api/v1"+path+sep+"project=main", payload)
		if err != nil {
			return nil, err
		}
		req.Header.Set(testUserHeader, user)
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return nil, err
		}
		defer func() { _ = resp.Body.Close() }()
		answer, err := io.ReadAll(resp.Body)
		if err == nil && resp.StatusCode != http.StatusOK {
			err = fmt.Errorf("HTTP %d: %.300s", resp.StatusCode, answer)
		}
		return answer, err
	}

	// The request to open: the newest one with bodies.
	var log struct {
		Requests []struct {
			ID string `json:"id"`
		} `json:"requests"`
	}
	if answer, err := call("/requests?range=24h&limit=1&sampled=true", ""); err != nil {
		t.Fatal(err)
	} else if err := json.Unmarshal(answer, &log); err != nil || len(log.Requests) != 1 {
		t.Fatalf("no request to open: %v %.300s", err, answer)
	}
	rec.take()

	var results []benchResult
	for _, c := range benchCalls(log.Requests[0].ID, data) {
		res := benchResult{Page: c.Page, Name: c.Name, Range: c.Range, Steady: true}
		var (
			millis []float64
			ids    [][]string
		)
		runs := int(benchNumber(t, "RUNS", 5))
		for run := 0; run <= runs; run++ { // the first one warms the caches and does not count
			// A cached filter result would hide what the statement costs.
			if err := conn.Exec(ctx, `SYSTEM DROP QUERY CONDITION CACHE`); err != nil {
				t.Fatal(err)
			}
			start, failure := time.Now(), ""
			answers := make([]json.RawMessage, 0, len(c.paths))
			for _, path := range c.paths {
				answer, err := call(path, c.body)
				if err != nil {
					failure, answer = err.Error(), []byte("null")
				}
				answers = append(answers, answer)
			}
			took := time.Since(start)
			statements := rec.take()
			if run == 0 {
				res.Answer = answers
				if took > 8*time.Second {
					runs = min(runs, 3)
				}
				continue
			}
			if failure != "" {
				res.Error = failure
			}
			for i := range answers {
				res.Steady = res.Steady && bytes.Equal(answers[i], res.Answer[i])
			}
			res.Answer = answers
			millis, ids = append(millis, float64(took.Microseconds())/1000), append(ids, statements)
		}

		stats := readStatements(t, conn, slices.Concat(ids...))
		var rows, read, memory []uint64
		for _, run := range ids {
			var r, b, m uint64
			for _, id := range run {
				s := stats[id]
				r, b, m = r+s.rows, b+s.bytes, max(m, s.memory)
			}
			rows, read, memory = append(rows, r), append(read, b), append(memory, m)
		}
		res.Runs, res.Statements = len(millis), len(ids[len(ids)-1])
		res.Millis, res.Fastest, res.Slowest = median(millis), slices.Min(millis), slices.Max(millis)
		res.ReadRows, res.ReadBytes, res.Memory = median(rows), median(read), median(memory)
		results = append(results, res)
		fmt.Printf("%-13s %-40s %-4s %8.0f ms (%.0f to %.0f) %12d rows %9s read %9s memory %s\n", res.Page, res.Name, res.Range,
			res.Millis, res.Fastest, res.Slowest, res.ReadRows, mib(res.ReadBytes), mib(res.Memory), res.Error)
		for _, id := range ids[len(ids)-1] {
			s := stats[id]
			fmt.Printf("    %6d ms %11d rows %9s read %9s memory  %.150s\n", s.ms, s.rows, mib(s.bytes), mib(s.memory), s.text)
		}
		if res.Error != "" && benchEnv("STRICT", "") != "" {
			t.Errorf("%s, %s, %s: %s", res.Page, res.Name, res.Range, res.Error)
		}
	}
	out, err := json.Marshal(results)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(benchEnv("OUT", "querybench.json"), out, 0o600); err != nil {
		t.Fatal(err)
	}
}

// readStatements reads what ClickHouse logged about the statements.
func readStatements(t *testing.T, conn driver.Conn, ids []string) map[string]statementStats {
	t.Helper()
	ctx := context.Background()
	if err := conn.Exec(ctx, `SYSTEM FLUSH LOGS`); err != nil {
		t.Fatal(err)
	}
	rows, err := conn.Query(ctx, `
		SELECT query_id, query_duration_ms, read_rows, read_bytes, memory_usage, replaceRegexpAll(query, '\\s+', ' ')
		FROM system.query_log WHERE type != 'QueryStart' AND event_date >= yesterday() AND has(?, query_id)`, ids)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]statementStats{}
	for rows.Next() {
		var (
			id string
			s  statementStats
		)
		if err := rows.Scan(&id, &s.ms, &s.rows, &s.bytes, &s.memory, &s.text); err != nil {
			t.Fatal(err)
		}
		out[id] = s
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if len(out) != len(ids) {
		t.Errorf("%d statements sent, %d in system.query_log", len(ids), len(out))
	}
	return out
}

func mib(n uint64) string { return fmt.Sprintf("%.1f MiB", float64(n)/(1<<20)) }

// TestQueryBenchCompare prints a Markdown table of the measurements
// QUERYBENCH_BEFORE and QUERYBENCH_AFTER, and fails when an answer differs.
func TestQueryBenchCompare(t *testing.T) {
	read := func(name string) (out []benchResult) {
		t.Helper()
		b, err := os.ReadFile(benchEnv(name, ""))
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(b, &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	before, after := read("BEFORE"), read("AFTER")
	if len(before) != len(after) {
		t.Fatalf("%d calls before, %d after", len(before), len(after))
	}
	var table strings.Builder
	table.WriteString("| Page | Read | Range | Time before | Time after | Rows read before | Rows read after | Data read before | Data read after | Peak memory before | Peak memory after | Answer |\n" +
		"| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |\n")
	millis := func(r benchResult) string {
		if r.Error != "" {
			return fmt.Sprintf("failed after %.0f ms", r.Millis)
		}
		return fmt.Sprintf("%.0f ms", r.Millis)
	}
	for i, b := range before {
		a := after[i]
		answer := "same"
		if b.Error != "" || a.Error != "" {
			answer = "not compared"
		} else if d := differs(b.Answer, a.Answer); d.exact != "" && !b.Steady {
			answer = "varies between two runs of the old code too"
		} else if d.exact != "" {
			answer = "DIFFERENT"
			t.Errorf("%s, %s, %s: the answer differs at %s", b.Page, b.Name, b.Range, d.exact)
		} else if d.estimate > 0 {
			answer = fmt.Sprintf("same; percentiles within %.2f%%", d.estimate*100)
		}
		fmt.Fprintf(&table, "| %s | %s | %s | %s | %s | %d | %d | %s | %s | %s | %s | %s |\n", b.Page, b.Name, b.Range, millis(b), millis(a),
			b.ReadRows, a.ReadRows, mib(b.ReadBytes), mib(a.ReadBytes), mib(b.Memory), mib(a.Memory), answer)
	}
	fmt.Print(table.String())
	if err := os.WriteFile(benchEnv("REPORT", "querybench.md"), []byte(table.String()), 0o600); err != nil {
		t.Fatal(err)
	}
}

// difference is the first exact value two answers disagree on, and the
// largest relative difference of their estimates.
type difference struct {
	exact    string
	estimate float64
}

func differs(before, after []json.RawMessage) (d difference) {
	for i := range before {
		var b, a any
		if json.Unmarshal(before[i], &b) != nil || json.Unmarshal(after[i], &a) != nil {
			return difference{exact: "an answer that is not JSON"}
		}
		d.walk(fmt.Sprintf("[%d]", i), "", b, a)
	}
	return d
}

// walk compares two decoded answers. A percentile is a t-digest estimate that
// depends on the order rows are merged in, so it varies between two runs of
// one statement: up to 2% is the same answer. A sum of fractions may differ in
// its last digits for the same reason. All else must be equal.
func (d *difference) walk(at, key string, b, a any) {
	if d.exact != "" {
		return
	}
	switch b := b.(type) {
	case map[string]any:
		a, ok := a.(map[string]any)
		if !ok || len(a) != len(b) {
			d.exact = at
			return
		}
		for k, v := range b {
			// The address of the schema has the port of the test server; meta of
			// POST /query says how long it took and what it read.
			if k == "$schema" || k == "meta" {
				continue
			}
			w, ok := a[k]
			if !ok {
				d.exact = at + "." + k
				return
			}
			d.walk(at+"."+k, k, v, w)
		}
	case []any:
		a, ok := a.([]any)
		if !ok || len(a) != len(b) {
			d.exact = at
			return
		}
		for i := range b {
			d.walk(at+"["+strconv.Itoa(i)+"]", key, b[i], a[i])
		}
	case float64:
		a, ok := a.(float64)
		if ok && a == b {
			return
		}
		off := math.Abs(a-b) / math.Max(math.Abs(b), 1)
		if ok && off < 1e-12 && b != math.Trunc(b) {
			return
		}
		if !ok || !isPercentile(key) || off > 0.02 {
			d.exact = fmt.Sprintf("%s: %v before, %v after", at, b, a)
			return
		}
		d.estimate = math.Max(d.estimate, off)
	default:
		if a != b {
			d.exact = fmt.Sprintf("%s: %v before, %v after", at, b, a)
		}
	}
}

// isPercentile reports whether a field holds a percentile: p50, p95_ms and so on.
func isPercentile(key string) bool {
	digits := strings.TrimPrefix(key, "p")
	return key != digits && digits != "" && digits[0] >= '0' && digits[0] <= '9'
}
