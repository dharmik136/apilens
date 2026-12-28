//go:build integration

package outbox_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	v1 "github.com/authzed/authzed-go/proto/authzed/api/v1"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	schema "github.com/apilens/apilens/authz"
	"github.com/apilens/apilens/internal/controlplane/authz"
	"github.com/apilens/apilens/internal/controlplane/outbox"
	"github.com/apilens/apilens/internal/platform/spicedb"
	tu "github.com/apilens/apilens/internal/testutil"
)

// insertRow writes an outbox row past Emit's validation, the way another
// version of the binary or a manual edit would, and returns its id.
func insertRow(t *testing.T, env relayEnv, topic string, agg uuid.UUID, payload string) int64 {
	t.Helper()
	var id int64
	if err := env.pool.QueryRow(context.Background(),
		`INSERT INTO outbox (topic, aggregate_id, payload) VALUES ($1, $2, $3::jsonb) RETURNING id`,
		topic, agg.String(), payload).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func (env relayEnv) can(t *testing.T, u uuid.UUID, perm authz.Permission, res authz.Resource) bool {
	t.Helper()
	ok, err := env.authz.Check(context.Background(), authz.User(u.String()), perm, res)
	if err != nil {
		t.Fatal(err)
	}
	return ok
}

func TestRelayBadRowDoesNotBlockAnotherOrg(t *testing.T) {
	env := newRelayEnv(t)
	bad, org, owner := uuid.New(), uuid.New(), uuid.New()
	insertRow(t, env, string(outbox.MembershipUpserted), bad,
		`{"org_id":"`+bad.String()+`","user_id":"`+uuid.NewString()+`","role":"superuser"}`)
	emit(t, env.pool, outbox.OrgCreated, org, outbox.OrgCreatedPayload{OrgID: org, OwnerUserID: owner})

	relay := outbox.NewRelay(env.pool, env.sdb, env.authz, outbox.RelayOptions{}, tu.Logger(t), nil)
	if _, err := relay.Drain(context.Background()); err != nil {
		t.Errorf("drain: %v", err)
	}
	if !env.can(t, owner, authz.OrgManage, authz.Organization(org.String())) {
		t.Fatal("a row of one org that can never be applied blocks another org")
	}
}

// rowState is what the relay recorded on an outbox row.
type rowState struct {
	Processed, SetAside bool
	Attempts            int
	LastError           string
}

func state(t *testing.T, pool *pgxpool.Pool, id int64) rowState {
	t.Helper()
	var s rowState
	if err := pool.QueryRow(context.Background(),
		`SELECT processed_at IS NOT NULL, retry_at IS NOT NULL, attempts, last_error FROM outbox WHERE id = $1`, id).
		Scan(&s.Processed, &s.SetAside, &s.Attempts, &s.LastError); err != nil {
		t.Fatal(err)
	}
	return s
}

func exec(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

func TestRelayHoldsOnlyTheAggregateOfABadRowAndKeepsItsOrder(t *testing.T) {
	env := newRelayEnv(t)
	ctx := context.Background()
	reg := prometheus.NewRegistry()
	repairs := 0
	relay := outbox.NewRelay(env.pool, env.sdb, env.authz, outbox.RelayOptions{
		Repair: func(context.Context) error { repairs++; return nil },
	}, tu.Logger(t), reg)

	org, owner, user, proj, other, otherOwner := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	emit(t, env.pool, outbox.OrgCreated, org, outbox.OrgCreatedPayload{OrgID: org, OwnerUserID: owner})
	bad := insertRow(t, env, string(outbox.MembershipUpserted), org,
		`{"org_id":"`+org.String()+`","user_id":"`+user.String()+`","role":"superuser"}`)
	// Behind the bad row: the user is made admin, then removed.
	emit(t, env.pool, outbox.MembershipUpserted, org, outbox.MembershipUpsertedPayload{OrgID: org, UserID: user, Role: "admin"})
	emit(t, env.pool, outbox.MembershipDeleted, org, outbox.MembershipDeletedPayload{OrgID: org, UserID: user})
	// Other aggregates: a project of the same org and another org.
	emit(t, env.pool, outbox.ProjectCreated, proj, outbox.ProjectCreatedPayload{ProjectID: proj, OrgID: org})
	emit(t, env.pool, outbox.OrgCreated, other, outbox.OrgCreatedPayload{OrgID: other, OwnerUserID: otherOwner})

	n, err := relay.Drain(ctx)
	if err != nil || n != 3 {
		t.Fatalf("drain: applied %d, err %v; want 3 rows and no error", n, err)
	}
	if !env.can(t, otherOwner, authz.OrgManage, authz.Organization(other.String())) {
		t.Error("the other org's row was not applied")
	}
	if !env.can(t, owner, authz.ProjectDelete, authz.Project(org.String(), proj.String())) {
		t.Error("the project's row was not applied")
	}
	if env.can(t, user, authz.OrgView, authz.Organization(org.String())) {
		t.Error("a row overtook the one set aside before it")
	}
	if got := pending(t, env.pool); got != 3 {
		t.Errorf("pending = %d, want the bad row and the two behind it", got)
	}
	if s := state(t, env.pool, bad); s.Processed || !s.SetAside || s.Attempts != 1 || !strings.Contains(s.LastError, "superuser") {
		t.Errorf("bad row = %+v, want set aside with its error", s)
	}
	if repairs != 1 {
		t.Errorf("asked for %d reconcile runs, want 1", repairs)
	}

	// The held rows are visible apart from the lag, which stays that of the
	// rows the relay can still get to.
	exec(t, env.pool, `UPDATE outbox SET created_at = now() - interval '1 hour' WHERE processed_at IS NULL`)
	if n, err := relay.Drain(ctx); err != nil || n != 0 {
		t.Fatalf("drain before the retry is due: applied %d, err %v", n, err)
	}
	if got := gauge(t, reg, "apilens_outbox_lag_seconds"); got != 0 {
		t.Errorf("lag = %v, want 0 while only held rows wait", got)
	}
	if got := gauge(t, reg, "apilens_outbox_held_rows"); got != 3 {
		t.Errorf("held rows = %v, want 3", got)
	}
	if got := gauge(t, reg, "apilens_outbox_held_lag_seconds"); got < 3600 {
		t.Errorf("held lag = %v, want at least an hour", got)
	}
	if s := state(t, env.pool, bad); s.Attempts != 1 {
		t.Errorf("the row was retried before its time: %+v", s)
	}

	// A retry that still fails holds the aggregate again.
	exec(t, env.pool, `UPDATE outbox SET retry_at = now() WHERE id = $1`, bad)
	if n, err := relay.Drain(ctx); err != nil || n != 0 {
		t.Fatalf("failing retry: applied %d, err %v", n, err)
	}
	if s := state(t, env.pool, bad); s.Attempts != 2 || pending(t, env.pool) != 3 {
		t.Errorf("after a failing retry: %+v, pending %d", s, pending(t, env.pool))
	}

	// Someone repairs the row by hand. While they have it locked its retry is
	// due but it cannot be claimed, and the rows behind it must not go first.
	exec(t, env.pool, `UPDATE outbox SET retry_at = now() WHERE id = $1`, bad)
	edit, err := env.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = edit.Rollback(ctx) }()
	if _, err := edit.Exec(ctx, `UPDATE outbox SET payload = jsonb_set(payload, '{role}', '"owner"') WHERE id = $1`, bad); err != nil {
		t.Fatal(err)
	}
	if n, err := relay.Drain(ctx); err != nil || n != 0 || pending(t, env.pool) != 3 {
		t.Fatalf("while the row is locked: applied %d, err %v, pending %d; want nothing applied", n, err, pending(t, env.pool))
	}
	if err := edit.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	// Once the row can be applied, it and the rows behind it go in order: the
	// removal comes last and stands.
	if n, err := relay.Drain(ctx); err != nil || n != 3 {
		t.Fatalf("retry: applied %d, err %v; want 3", n, err)
	}
	if env.can(t, user, authz.OrgView, authz.Organization(org.String())) {
		t.Error("the removed user has access: the held rows were applied out of order")
	}
	if got := gauge(t, reg, "apilens_outbox_held_rows"); got != 0 {
		t.Errorf("held rows = %v, want 0", got)
	}
}

// failing answers every call with err while it is set.
type failing struct {
	outbox.SpiceDB
	err error
}

func (f *failing) WriteRelationships(ctx context.Context, in *v1.WriteRelationshipsRequest, opts ...grpc.CallOption) (*v1.WriteRelationshipsResponse, error) {
	if f.err != nil {
		return nil, f.err
	}
	return f.SpiceDB.WriteRelationships(ctx, in, opts...)
}

func (f *failing) DeleteRelationships(ctx context.Context, in *v1.DeleteRelationshipsRequest, opts ...grpc.CallOption) (*v1.DeleteRelationshipsResponse, error) {
	if f.err != nil {
		return nil, f.err
	}
	return f.SpiceDB.DeleteRelationships(ctx, in, opts...)
}

func (f *failing) ReadRelationships(ctx context.Context, in *v1.ReadRelationshipsRequest, opts ...grpc.CallOption) (grpc.ServerStreamingClient[v1.ReadRelationshipsResponse], error) {
	if f.err != nil {
		return nil, f.err
	}
	return f.SpiceDB.ReadRelationships(ctx, in, opts...)
}

func TestRelayOutageSetsNothingAside(t *testing.T) {
	ctx := context.Background()
	pool := tu.MigratedPostgres(t)
	sdb, err := spicedb.Connect(tu.SpiceDB(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sdb.Close() })
	flaky := &failing{SpiceDB: sdb}
	relay := outbox.NewRelay(pool, flaky, nil, outbox.RelayOptions{
		Repair: func(context.Context) error { t.Error("an outage asked for a reconcile run"); return nil },
	}, tu.Logger(t), nil)

	org, proj := uuid.New(), uuid.New()
	emit(t, pool, outbox.OrgCreated, org, outbox.OrgCreatedPayload{OrgID: org, OwnerUserID: uuid.New()})
	emit(t, pool, outbox.ProjectCreated, proj, outbox.ProjectCreatedPayload{ProjectID: proj, OrgID: org})
	emit(t, pool, outbox.ProjectDeleted, proj, outbox.ProjectDeletedPayload{ProjectID: proj})

	untouched := func(what string) {
		t.Helper()
		for range 20 {
			if n, err := relay.Drain(ctx); err == nil || n != 0 {
				t.Fatalf("%s: applied %d, err %v; want an error", what, n, err)
			}
		}
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM outbox
			WHERE processed_at IS NULL AND attempts = 0 AND retry_at IS NULL AND last_error = ''`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 3 {
			t.Fatalf("%s: %d rows untouched, want 3", what, n)
		}
	}
	for _, c := range []codes.Code{codes.Unavailable, codes.DeadlineExceeded, codes.Unauthenticated, codes.Internal} {
		flaky.err = status.Error(c, "down")
		untouched(c.String())
	}
	// SpiceDB answers but lost its schema: it refuses every write, which says
	// nothing about the rows.
	flaky.err = nil
	untouched("no schema")

	if err := spicedb.ApplySchema(ctx, sdb, schema.Schema, tu.Logger(t)); err != nil {
		t.Fatal(err)
	}
	if n, err := relay.Drain(ctx); err != nil || n != 3 {
		t.Fatalf("after the outage: applied %d, err %v; want 3", n, err)
	}
}

func TestReconcileReleasesHeldRows(t *testing.T) {
	env := newRelayEnv(t)
	ctx := context.Background()
	org, owner, guest, proj, unknownOrg := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	exec(t, env.pool, `INSERT INTO users (id, email) VALUES ($1, 'owner@example.com'), ($2, 'guest@example.com')`, owner, guest)
	exec(t, env.pool, `INSERT INTO organizations (id, slug, name) VALUES ($1, 'acme', 'Acme')`, org)
	exec(t, env.pool, `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')`, org, owner)
	exec(t, env.pool, `INSERT INTO projects (id, org_id, slug, name, default_access) VALUES ($1, $2, 'checkout', 'Checkout', 'none')`, proj, org)

	relay := outbox.NewRelay(env.pool, env.sdb, env.authz, outbox.RelayOptions{}, tu.Logger(t), nil)
	rec := outbox.NewReconciler(env.pool, env.sdb, env.authz, outbox.ReconcileOptions{}, tu.Logger(t), nil)
	emit(t, env.pool, outbox.OrgCreated, org, outbox.OrgCreatedPayload{OrgID: org, OwnerUserID: owner})
	emit(t, env.pool, outbox.ProjectCreated, proj, outbox.ProjectCreatedPayload{ProjectID: proj, OrgID: org})
	emit(t, env.pool, outbox.ProjectMemberUpserted, proj, outbox.ProjectMemberUpsertedPayload{ProjectID: proj, OrgID: org, UserID: guest, Role: "admin"})
	if n, err := relay.Drain(ctx); err != nil || n != 3 {
		t.Fatalf("setup: applied %d, err %v", n, err)
	}

	// SpiceDB itself refuses this row: more updates than one write may carry.
	members := make([]outbox.ProjectMemberGrant, 1100)
	for i := range members {
		members[i] = outbox.ProjectMemberGrant{UserID: uuid.New(), Role: "viewer"}
	}
	big, err := json.Marshal(outbox.ProjectRestoredPayload{ProjectID: proj, OrgID: org, DefaultAccess: "none", Members: members})
	if err != nil {
		t.Fatal(err)
	}
	refused := insertRow(t, env, string(outbox.ProjectRestored), proj, string(big))
	// The guest's removal waits behind it (Postgres holds no grant for them).
	emit(t, env.pool, outbox.ProjectMemberDeleted, proj, outbox.ProjectMemberDeletedPayload{ProjectID: proj, OrgID: org, UserID: guest})
	// A topic of a newer version, for another org.
	newer := insertRow(t, env, "membership.teleported", unknownOrg, `{}`)
	if n, err := relay.Drain(ctx); err != nil || n != 0 {
		t.Fatalf("drain: applied %d, err %v; want every row held", n, err)
	}
	if s := state(t, env.pool, refused); s.Processed || !s.SetAside || s.LastError == "" {
		t.Fatalf("refused row = %+v, want set aside with its error", s)
	}
	project := authz.Project(org.String(), proj.String())
	if !env.can(t, guest, authz.ProjectManageAccess, project) {
		t.Fatal("setup: the removal should still be waiting")
	}

	// A dry run releases nothing.
	if _, err := rec.Reconcile(ctx, true); err != nil {
		t.Fatal(err)
	}
	if got := pending(t, env.pool); got != 3 {
		t.Fatalf("pending after a dry run = %d, want 3", got)
	}

	// The real run applies the removal and releases the project's rows; the
	// row this version does not know stays for one that does.
	if _, err := rec.Reconcile(ctx, false); err != nil {
		t.Fatal(err)
	}
	if env.can(t, guest, authz.ProjectView, project) {
		t.Error("the removal held behind a refused row was lost")
	}
	if s := state(t, env.pool, refused); !s.Processed || s.Attempts != 1 || s.LastError == "" {
		t.Errorf("refused row after reconcile = %+v, want processed with its error kept", s)
	}
	if s := state(t, env.pool, newer); s.Processed || !s.SetAside {
		t.Errorf("row of an unknown topic after reconcile = %+v, want still set aside", s)
	}

	// The project is relayed row by row again.
	emit(t, env.pool, outbox.ProjectMemberUpserted, proj, outbox.ProjectMemberUpsertedPayload{ProjectID: proj, OrgID: org, UserID: guest, Role: "viewer"})
	if n, err := relay.Drain(ctx); err != nil || n != 1 {
		t.Fatalf("after release: applied %d, err %v; want 1", n, err)
	}
	if !env.can(t, guest, authz.ProjectView, project) {
		t.Error("a later grant was not applied")
	}
}

// refuseTouch refuses every write that adds a relationship.
type refuseTouch struct{ outbox.SpiceDB }

func (f refuseTouch) WriteRelationships(ctx context.Context, in *v1.WriteRelationshipsRequest, opts ...grpc.CallOption) (*v1.WriteRelationshipsResponse, error) {
	for _, u := range in.GetUpdates() {
		if u.GetOperation() == v1.RelationshipUpdate_OPERATION_TOUCH {
			return nil, errRefused
		}
	}
	return f.SpiceDB.WriteRelationships(ctx, in, opts...)
}

var errRefused = status.Error(codes.FailedPrecondition, "relation not found")

func TestReconcileRemovesAccessEvenWhenAddingFails(t *testing.T) {
	env := newRelayEnv(t)
	ctx := context.Background()
	org, owner, stranger := uuid.New(), uuid.New(), uuid.New()
	exec(t, env.pool, `INSERT INTO users (id, email) VALUES ($1, 'owner@example.com')`, owner)
	exec(t, env.pool, `INSERT INTO organizations (id, slug, name) VALUES ($1, 'acme', 'Acme')`, org)
	exec(t, env.pool, `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')`, org, owner)
	writeRels(t, env, org.String(), v1.RelationshipUpdate_OPERATION_TOUCH,
		rel(authz.TypeOrganization, org.String(), "admin", authz.TypeUser, stranger.String()))
	held := insertRow(t, env, string(outbox.MembershipUpserted), org, `{"org_id":"`+org.String()+`","role":"superuser"}`)
	if _, err := outbox.NewRelay(env.pool, env.sdb, env.authz, outbox.RelayOptions{}, tu.Logger(t), nil).Drain(ctx); err != nil {
		t.Fatal(err)
	}

	rec := outbox.NewReconciler(env.pool, refuseTouch{env.sdb}, env.authz, outbox.ReconcileOptions{}, tu.Logger(t), nil)
	if _, err := rec.Reconcile(ctx, false); !errors.Is(err, errRefused) {
		t.Fatalf("reconcile: %v, want the refused write", err)
	}
	if env.can(t, stranger, authz.OrgView, authz.Organization(org.String())) {
		t.Error("a refused addition kept access alive that Postgres does not grant")
	}
	if s := state(t, env.pool, held); s.Processed {
		t.Error("a failed run released a held row")
	}
}
