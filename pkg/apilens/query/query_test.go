package query_test

import (
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apilens/apilens/internal/analytics/query/engine"
	"github.com/apilens/apilens/internal/analytics/query/spec"
	"github.com/apilens/apilens/pkg/apilens/query"
)

// jobRuns is a module's dataset, declared with the exported names only.
func jobRuns() query.Dataset {
	return query.Dataset{
		Name: "job_runs", Label: "Job runs", Tenant: "project_id",
		Sources: []query.Source{{Table: "module_job_runs", Time: "started_at", Retention: 30 * 24 * time.Hour, MaxSpan: 7 * 24 * time.Hour}},
		Fields: []query.Field{
			{Key: "queue", Type: query.TypeString, Match: query.MatchText, Columns: []string{"queue_name"}, Group: "queue_name", Select: "queue_name",
				Ops: []query.Op{query.OpEq, query.OpNeq, query.OpContains}},
			{Key: "attempts", Type: query.TypeNumber, Match: query.MatchNumber, Columns: []string{"attempt"}, Select: "attempt",
				Ops: []query.Op{query.OpGte, query.OpLte}},
		},
		Measures: []query.Measure{{Key: "runs", Raw: "count()"}},
	}
}

func register(t *testing.T, d query.Dataset) {
	t.Helper()
	if err := query.Register(d); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { query.Unregister(d.Name) })
}

func prepare(project uuid.UUID, q spec.Query) (*engine.Planned, error) {
	return engine.New(query.Default(), nil).Prepare(engine.Request{Project: project, Query: q})
}

func runs(filters ...string) spec.Query {
	return spec.Query{Dataset: "job_runs", RequestType: spec.Scalar, Time: spec.Time{Range: "1h"}, Filters: filters,
		Aggregations: []spec.Aggregation{{Measure: "runs"}}}
}

// Whatever a module declares, its reads carry the tenant predicate and take
// what the client wrote as arguments, never as SQL.
func TestModuleDatasetQueriesAreTenantScoped(t *testing.T) {
	register(t, jobRuns())
	project := uuid.New()
	const hostile = `x' OR 1=1 --`
	q := runs("queue:eq:" + hostile)
	q.Where = "attempts >= 3"
	q.GroupBy = []string{"queue"}
	pl, err := prepare(project, q)
	if err != nil {
		t.Fatal(err)
	}
	sql, args := pl.Statement.SQL, pl.Statement.Args
	if !strings.Contains(sql, "FROM module_job_runs WHERE project_id = ?") || !slices.Contains(args, any(project)) {
		t.Errorf("not scoped to the project: %s %v", sql, args)
	}
	if strings.Contains(sql, "1=1") || !slices.Contains(args, any(hostile)) {
		t.Errorf("the filter value is not an argument: %s %v", sql, args)
	}
	if strings.Count(sql, "?") != len(args) {
		t.Errorf("%d placeholders for %d arguments: %s", strings.Count(sql, "?"), len(args), sql)
	}

	if _, err := prepare(uuid.Nil, runs()); err == nil {
		t.Error("a query without a project was prepared")
	}
}

func TestModuleDatasetRefusesWhatItDidNotDeclare(t *testing.T) {
	register(t, jobRuns())
	noMeasure := runs()
	noMeasure.Aggregations = []spec.Aggregation{{Measure: "sum(secret)"}}
	noGroup := runs()
	noGroup.GroupBy = []string{"attempts"} // declares no Group expression
	for name, q := range map[string]spec.Query{
		"unknown field":         runs("queue_name:eq:mail"),
		"operator not listed":   runs("attempts:eq:3"),
		"value of another type": runs("attempts:gt:many"),
		"unknown measure":       noMeasure,
		"field not groupable":   noGroup,
	} {
		if pl, err := prepare(uuid.New(), q); !engine.IsInput(err) {
			t.Errorf("%s: %+v, %v; want an input error", name, pl, err)
		}
	}
}

// Retention is optional: a dataset that does not set it keeps its rows, and
// is queryable at any age.
func TestModuleDatasetWithoutRetentionIsQueryable(t *testing.T) {
	d := jobRuns()
	d.Sources = []query.Source{
		{Table: "module_job_runs", Time: "started_at"},
		{Table: "module_job_runs_1h", Time: "bucket", Grain: time.Hour},
	}
	d.Measures = append(d.Measures, query.Measure{Key: "total", Raw: "count()", Rollup: "sum(runs)"})
	register(t, d)
	q := runs()
	pl, err := prepare(uuid.New(), q)
	if err != nil {
		t.Fatalf("raw rows: %v", err)
	}
	if pl.Plan.Source.Table != "module_job_runs" || pl.Plan.Clamped {
		t.Errorf("read %s, clamped %v", pl.Plan.Source.Table, pl.Plan.Clamped)
	}
	q.Aggregations = []spec.Aggregation{{Measure: "total"}}
	q.Time.Range = "30d"
	if pl, err = prepare(uuid.New(), q); err != nil || pl.Plan.Source.Table != "module_job_runs_1h" {
		t.Errorf("the rollup was not read: %+v, %v", pl, err)
	}
}

func TestUnregisteredDatasetStopsServing(t *testing.T) {
	register(t, jobRuns())
	if _, err := prepare(uuid.New(), runs()); err != nil {
		t.Fatal(err)
	}
	query.Unregister("job_runs")
	query.Unregister("job_runs") // switching a module off twice is harmless
	if _, err := prepare(uuid.New(), runs()); !engine.IsInput(err) {
		t.Errorf("query after Unregister = %v, want an unknown dataset error", err)
	}
	if err := query.Register(jobRuns()); err != nil {
		t.Errorf("the module cannot be switched on again: %v", err)
	}
}

// A refused registration changes nothing: the first dataset keeps serving.
func TestRefusedRegistrationKeepsTheFirst(t *testing.T) {
	register(t, jobRuns())
	impostor := jobRuns()
	impostor.Label, impostor.Tenant = "Impostor", "other_column"
	if err := query.Register(impostor); err == nil {
		t.Fatal("a second dataset took a registered name")
	}
	unguarded := jobRuns()
	unguarded.Name, unguarded.Tenant = "job_runs_unguarded", ""
	if err := query.Register(unguarded); err == nil {
		t.Fatal("a dataset without a tenant column was registered")
	}
	if d, ok := query.Default().Get("job_runs"); !ok || d.Label != "Job runs" || d.Tenant != "project_id" {
		t.Errorf("job_runs = %+v, %v", d, ok)
	}
	if _, ok := query.Default().Get("job_runs_unguarded"); ok {
		t.Error("the refused dataset is listed")
	}
}

func TestConcurrentRegistrationsHaveOneWinner(t *testing.T) {
	t.Cleanup(func() { query.Unregister("job_runs") })
	var wins atomic.Int32
	var wg sync.WaitGroup
	for range 16 {
		wg.Go(func() {
			if query.Register(jobRuns()) == nil {
				wins.Add(1)
			}
			query.Default().List()
		})
	}
	wg.Wait()
	if wins.Load() != 1 {
		t.Errorf("%d registrations of one name succeeded, want 1", wins.Load())
	}
}
