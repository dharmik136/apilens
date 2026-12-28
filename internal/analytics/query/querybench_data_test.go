//go:build integration && querybench

package query_test

import (
	"math"
	"math/rand/v2"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/apilens/apilens/internal/ingest/fingerprint"
	"github.com/apilens/apilens/internal/ingest/pipeline"
)

// The data of tools/querybench: 30 days of requests to one large project and
// three small ones. The same seed and end give the same rows on every run.

const (
	benchSeed  = 20261228
	benchHours = 30 * 24
	benchBatch = 50_000 // most rows of one insert
	// benchRare is in the response body of three requests: in the last hour, 20 hours and 5 days ago.
	benchRare = "zx-rare-7f3a9c"
)

func benchID(name string) uuid.UUID {
	return uuid.NewSHA1(uuid.NameSpaceOID, []byte("querybench/"+name))
}

type benchProject struct {
	slug  string
	id    uuid.UUID
	apps  []uuid.UUID
	share float64 // of the rows of the large project
}

type benchRoute struct {
	app             int
	method, path    string
	before, after   string // the path around its {id}
	hasID           bool
	ms, serverError float64 // median latency, share of 5xx
}

type benchConsumer struct{ id, name, group string }

type benchData struct {
	end      time.Time
	projects []benchProject
	routes   []benchRoute
	// A random entry is a route, or consumer, picked by its share of the traffic.
	routeOf, consumerOf []uint16
	consumers           []benchConsumer
	words               []string
}

// zipfTable has size entries of 0 to n-1, each in proportion to 1 / (i+1)^s.
func zipfTable(n, size int, s float64) []uint16 {
	weights, total := make([]float64, n), 0.0
	for i := range weights {
		weights[i] = 1 / math.Pow(float64(i+1), s)
		total += weights[i]
	}
	out, sum := make([]uint16, 0, size), 0.0
	for i, w := range weights {
		sum += w
		for len(out) < size && float64(len(out)) < sum/total*float64(size) {
			out = append(out, uint16(i))
		}
	}
	for len(out) < size {
		out = append(out, uint16(n-1))
	}
	return out
}

func newBenchData(end time.Time) *benchData {
	rnd := rand.New(rand.NewPCG(benchSeed, 0))
	d := &benchData{end: end}
	for _, p := range []struct {
		slug  string
		share float64
	}{{"main", 1}, {"small-a", 0.01}, {"small-b", 0.004}, {"small-c", 0.001}} {
		project := benchProject{slug: p.slug, id: benchID(p.slug), share: p.share}
		for _, app := range []string{"storefront", "orders", "billing", "search"} {
			project.apps = append(project.apps, benchID(p.slug+"/"+app))
		}
		d.projects = append(d.projects, project)
	}
	resources := []string{
		"orders", "products", "customers", "carts", "payments", "refunds", "invoices", "shipments", "returns", "reviews", "coupons", "prices", "stock",
		"warehouses", "suppliers", "users", "sessions", "addresses", "categories", "wishlists", "subscriptions", "webhooks", "reports", "tickets", "messages",
	}
	patterns := []struct{ method, suffix string }{
		{"GET", ""}, {"GET", "/{id}"}, {"POST", ""}, {"PATCH", "/{id}"}, {"PUT", "/{id}"}, {"DELETE", "/{id}"}, {"GET", "/{id}/events"}, {"POST", "/{id}/actions"},
	}
	for i, r := range resources {
		for _, p := range patterns {
			route := benchRoute{app: i % 4, method: p.method, path: "/v1/" + r + p.suffix, ms: 6 * math.Exp(rnd.Float64()*4), serverError: 0.002 + 0.02*math.Pow(rnd.Float64(), 4)}
			route.before, route.after, route.hasID = strings.Cut(route.path, "{id}")
			d.routes = append(d.routes, route)
		}
	}
	rnd.Shuffle(len(d.routes), func(i, j int) { d.routes[i], d.routes[j] = d.routes[j], d.routes[i] })
	d.routeOf = zipfTable(len(d.routes), 1<<14, 1.1)
	for i := range 5000 {
		n := strconv.Itoa(i)
		d.consumers = append(d.consumers, benchConsumer{id: "cus_" + strings.Repeat("0", 6-len(n)) + n, name: "Customer " + n, group: "Company " + strconv.Itoa(i%60)})
	}
	d.consumerOf = zipfTable(len(d.consumers), 1<<16, 0.9)
	syllables := []string{"ka", "lo", "mi", "ren", "tas", "vo", "shi", "du", "pel", "gra", "nor", "eth", "ul", "zan", "fi", "qua"}
	for range 600 {
		word := syllables[rnd.IntN(len(syllables))]
		for range 1 + rnd.IntN(3) {
			word += syllables[rnd.IntN(len(syllables))]
		}
		d.words = append(d.words, word)
	}
	return d
}

// hourly is how many requests a project gets in the hour that ends h hours
// before the end, of rows in all: a daily and a weekly rhythm.
func (d *benchData) hourly(project, h int, rows int64) int {
	shape := func(h int) float64 {
		day := 0.3 + 0.7*(0.5+0.5*math.Cos(2*math.Pi*float64(h%24-3)/24))
		if weekday := h / 24 % 7; weekday == 5 || weekday == 6 {
			day *= 0.55
		}
		return day
	}
	total := 0.0
	for i := range benchHours {
		total += shape(i)
	}
	return int(float64(rows) * d.projects[project].share * shape(h) / total)
}

func hexText(rnd *rand.Rand, n int) string {
	b := make([]byte, n)
	var v uint64
	for i := range b {
		if i%16 == 0 {
			v = rnd.Uint64()
		}
		b[i], v = "0123456789abcdef"[v&15], v>>4
	}
	return string(b)
}

func (d *benchData) text(b *strings.Builder, rnd *rand.Rand, words int) {
	for i := range words {
		if i > 0 {
			b.WriteByte(' ')
		}
		b.WriteString(d.words[rnd.IntN(len(d.words))])
	}
}

// body is a JSON document of roughly the given number of text words.
func (d *benchData) body(rnd *rand.Rand, words int) string {
	var b strings.Builder
	b.Grow(words*9 + 400)
	b.WriteString(`{"id":"obj_`)
	b.WriteString(hexText(rnd, 16))
	b.WriteString(`","status":"`)
	b.WriteString([]string{"paid", "open", "closed", "pending"}[rnd.IntN(4)])
	b.WriteString(`","currency":"INR","lines":[`)
	for i := range 1 + rnd.IntN(5) {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(`{"sku":"SKU-`)
		b.WriteString(strconv.Itoa(rnd.IntN(90000)))
		b.WriteString(`","quantity":`)
		b.WriteString(strconv.Itoa(1 + rnd.IntN(9)))
		b.WriteString(`,"price":`)
		b.WriteString(strconv.Itoa(10 + rnd.IntN(5000)))
		b.WriteByte('}')
	}
	b.WriteString(`],"note":"`)
	d.text(&b, rnd, words)
	if rnd.IntN(50) == 0 {
		b.WriteString(" customer asked for a refund")
	}
	b.WriteString(`"}`)
	return b.String()
}

// batch is one insert: n requests of an hour, with logs and spans for some.
func (d *benchData) batch(project, h, part, n int) ([]pipeline.RequestRow, []pipeline.LogRow, []pipeline.SpanRow) {
	rnd := rand.New(rand.NewPCG(benchSeed, uint64(h)<<16|uint64(project)<<8|uint64(part)))
	p := d.projects[project]
	start := d.end.Add(-time.Duration(h+1) * time.Hour)
	release := "2026.12." + strconv.Itoa((benchHours-h)/72)
	commit := strings.ReplaceAll(benchID(release).String(), "-", "") + "00000000"
	rows := make([]pipeline.RequestRow, n)
	var logs []pipeline.LogRow
	var spans []pipeline.SpanRow
	for i := range rows {
		route := d.routes[d.routeOf[rnd.IntN(len(d.routeOf))]]
		r := &rows[i]
		r.ProjectID, r.AppID = p.id, p.apps[route.app]
		r.Environment = "production"
		if e := rnd.IntN(100); e >= 97 {
			r.Environment = "development"
		} else if e >= 88 {
			r.Environment = "staging"
		}
		r.Timestamp = start.Add(time.Duration(rnd.IntN(3_600_000)) * time.Millisecond)
		r.Method, r.Path, r.RawPath = route.method, route.path, route.path
		if route.hasID {
			r.RawPath = route.before + strconv.Itoa(1000+rnd.IntN(2_000_000)) + route.after
		} else if route.method == "GET" && rnd.IntN(3) == 0 {
			r.RawPath += "?page=" + strconv.Itoa(1+rnd.IntN(40)) + "&per_page=50"
		}
		r.ResponseTimeMs = math.Round(route.ms*math.Exp(rnd.NormFloat64()*0.6)*100) / 100
		if rnd.IntN(100) == 0 {
			r.ResponseTimeMs *= 3 + rnd.Float64()*20
		}
		switch f := rnd.Float64(); {
		case f < route.serverError:
			r.StatusCode = []uint16{500, 500, 500, 502, 503, 504}[rnd.IntN(6)]
		case f < route.serverError+0.027:
			r.StatusCode = []uint16{400, 401, 403, 404, 404, 404, 409, 422, 422, 429}[rnd.IntN(10)]
		case route.method == "POST":
			r.StatusCode = 201
		case route.method == "DELETE":
			r.StatusCode = 204
		default:
			r.StatusCode = 200
		}
		if rnd.IntN(10) > 0 {
			c := d.consumers[d.consumerOf[rnd.IntN(len(d.consumerOf))]]
			r.ConsumerID, r.ConsumerName, r.ConsumerGroup = c.id, c.name, c.group
		}
		r.IPAddress = "10." + strconv.Itoa(rnd.IntN(4)) + "." + strconv.Itoa(rnd.IntN(64)) + "." + strconv.Itoa(1+rnd.IntN(250))
		r.UserAgent = "shop-client/" + strconv.Itoa(1+rnd.IntN(6)) + "." + strconv.Itoa(rnd.IntN(10)) + " (Android 16; Mobile)"
		r.RequestSize, r.ResponseSize = uint64(rnd.IntN(900)), uint64(200*math.Exp(rnd.NormFloat64()*1.2))
		r.BaseURL = "https://api.example.com"
		r.TraceID, r.SpanID = hexText(rnd, 32), hexText(rnd, 16)
		r.Release, r.Commit = release, commit
		r.InstanceID = "instance-" + strconv.Itoa(route.app) + "-" + strconv.Itoa(rnd.IntN(6))
		if rnd.IntN(10) < 6 {
			ms := r.ResponseTimeMs * 0.4
			r.Deps = append(r.Deps, pipeline.Dependency{Kind: "db", System: "postgresql", Target: "shop", Operation: "SELECT", Calls: uint32(1 + rnd.IntN(8)), TotalMs: ms, MaxMs: ms / 2})
			if rnd.IntN(4) == 0 {
				r.Deps = append(r.Deps, pipeline.Dependency{Kind: "http", System: "http", Target: "payments.example.com", Operation: "POST", Calls: 1, TotalMs: ms / 2, MaxMs: ms / 2})
			}
		}
		rare := project == 0 && part == 0 && i == 100 && (h == 0 || h == 20 || h == 120)
		if r.Sampled = rare || rnd.IntN(5) == 0; r.Sampled {
			r.RequestHeaders = `{"accept":"application/json","content-type":"application/json","x-request-id":"` + r.TraceID + `"}`
			r.ResponseHeaders = `{"content-type":"application/json","cache-control":"no-store"}`
			if route.method != "GET" && route.method != "DELETE" {
				r.RequestPayload = d.body(rnd, 20+rnd.IntN(60))
			}
			switch {
			case rare:
				r.ResponsePayload = `{"note":"` + benchRare + `"}`
			case r.StatusCode >= 400:
				r.ResponsePayload = `{"error":{"code":"E` + strconv.Itoa(int(r.StatusCode)) + `","message":"` + route.path + ` failed for ` + strconv.Itoa(rnd.IntN(1_000_000)) + `"}}`
			case r.StatusCode != http.StatusNoContent:
				r.ResponsePayload = d.body(rnd, 60+rnd.IntN(120))
			}
		}
		if r.StatusCode >= 400 {
			r.Fingerprint, r.FingerprintVersion = fingerprint.Response(r.StatusCode, r.ResponsePayload), fingerprint.Version
		}
		if rnd.IntN(50) == 0 {
			for range 2 {
				var message strings.Builder
				d.text(&message, rnd, 12)
				logs = append(logs, pipeline.LogRow{
					ProjectID: p.id, AppID: r.AppID, Environment: r.Environment, Timestamp: r.Timestamp, Level: "INFO", Message: message.String(), LoggerName: "shop",
					EndpointMethod: r.Method, EndpointPath: r.Path, StatusCode: r.StatusCode, ConsumerID: r.ConsumerID, TraceID: r.TraceID, SpanID: r.SpanID,
					Release: release, Commit: commit, LogID: uuid.UUID([]byte(hexText(rnd, 16))),
				})
			}
			parent := ""
			for k, name := range []string{r.Method + " " + r.Path, "SELECT shop", "POST payments.example.com"} {
				id := r.SpanID
				if k > 0 {
					id = hexText(rnd, 16)
				}
				spans = append(spans, pipeline.SpanRow{
					ProjectID: p.id, AppID: r.AppID, Environment: r.Environment, Timestamp: r.Timestamp, TraceID: r.TraceID, SpanID: id, ParentSpanID: parent,
					Name: name, Kind: []string{"server", "client", "client"}[k], ServiceName: "shop", DurationMs: r.ResponseTimeMs / float64(k+1), Status: "ok",
					Release: release, Commit: commit, RootMethod: r.Method, RootPath: r.Path, ConsumerID: r.ConsumerID, ConsumerGroup: r.ConsumerGroup, Attribution: "request",
				})
				parent = r.SpanID
			}
		}
	}
	return rows, logs, spans
}
