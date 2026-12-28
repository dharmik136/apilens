//go:build integration

package app

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/prometheus/client_golang/prometheus"

	schema "github.com/apilens/apilens/authz"
	"github.com/apilens/apilens/internal/controlplane/authz"
	"github.com/apilens/apilens/internal/controlplane/outbox"
	"github.com/apilens/apilens/internal/platform/config"
	"github.com/apilens/apilens/internal/platform/jobs"
	"github.com/apilens/apilens/internal/platform/modules"
	"github.com/apilens/apilens/internal/platform/spicedb"
	"github.com/apilens/apilens/internal/testutil"
)

// TestRelayRepairsABadRow runs the relay and the reconciler as initRelay
// wires them. A row that can never be applied holds a member's removal behind
// it; the relay asks for a reconcile run, which applies the removal well
// before the row's first retry (a minute) or the next hourly run.
func TestRelayRepairsABadRow(t *testing.T) {
	ctx := context.Background()
	logger := testutil.Logger(t)
	pool := testutil.MigratedPostgres(t)
	sdb, err := spicedb.Connect(testutil.SpiceDB(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sdb.Close() })
	if err := spicedb.ApplySchema(ctx, sdb, schema.Schema, logger); err != nil {
		t.Fatal(err)
	}
	a := &App{
		cfg: &config.Config{
			Server: config.ServerConfig{ShutdownTimeout: 10 * time.Second},
			Jobs:   config.JobsConfig{Enabled: true, MaxWorkers: 4, MetricsInterval: time.Second},
		},
		logger: logger, registry: prometheus.NewRegistry(), workers: jobs.NewRegistry(),
		pool: pool, spicedb: sdb, authz: authz.New(sdb, nil, authz.Options{}, logger, nil),
	}
	worker, err := a.initJobs(ctx)
	if err != nil {
		t.Fatal(err)
	}
	listener, err := a.initRelay(ctx)
	if err != nil {
		t.Fatal(err)
	}
	runCtx, stop := context.WithCancel(ctx)
	var running sync.WaitGroup
	for _, s := range []modules.Service{listener, worker} {
		running.Go(func() {
			if err := s.Run(runCtx); err != nil {
				t.Errorf("service: %v", err)
			}
		})
	}
	t.Cleanup(func() { stop(); running.Wait() })

	eventually := func(what string, cond func() bool) {
		t.Helper()
		for start := time.Now(); !cond(); time.Sleep(50 * time.Millisecond) {
			if time.Since(start) > 30*time.Second {
				t.Fatalf("%s: not within 30s", what)
			}
		}
	}
	count := func(sql string, args ...any) (n int) {
		t.Helper()
		if err := pool.QueryRow(ctx, sql, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	const reconciled = `SELECT count(*) FROM river_job WHERE kind = 'authz.reconcile' AND state = 'completed'`
	eventually("reconcile run at start", func() bool { return count(reconciled) >= 1 })

	org, owner, member := uuid.New(), uuid.New(), uuid.New()
	inTx := func(fn func(tx pgx.Tx) error) {
		t.Helper()
		if err := pgx.BeginFunc(ctx, pool, fn); err != nil {
			t.Fatal(err)
		}
	}
	inTx(func(tx pgx.Tx) error {
		for _, q := range []struct {
			sql  string
			args []any
		}{
			{`INSERT INTO users (id, email) VALUES ($1, 'owner@example.com'), ($2, 'member@example.com')`, []any{owner, member}},
			{`INSERT INTO organizations (id, slug, name) VALUES ($1, 'acme', 'Acme')`, []any{org}},
			{`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'member')`, []any{org, owner, member}},
		} {
			if _, err := tx.Exec(ctx, q.sql, q.args...); err != nil {
				return err
			}
		}
		if err := outbox.Emit(ctx, tx, outbox.OrgCreated, org, outbox.OrgCreatedPayload{OrgID: org, OwnerUserID: owner}); err != nil {
			return err
		}
		return outbox.Emit(ctx, tx, outbox.MembershipUpserted, org, outbox.MembershipUpsertedPayload{OrgID: org, UserID: member, Role: "member"})
	})
	canView := func() bool {
		t.Helper()
		ok, err := a.authz.Check(ctx, authz.User(member.String()), authz.OrgView, authz.Organization(org.String()))
		if err != nil {
			t.Fatal(err)
		}
		return ok
	}
	eventually("member has access", canView)

	var bad int64
	inTx(func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO outbox (topic, aggregate_id, payload) VALUES ('membership.upserted', $1, '{"role":"superuser"}') RETURNING id`,
			org.String()).Scan(&bad); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM memberships WHERE org_id = $1 AND user_id = $2`, org, member); err != nil {
			return err
		}
		return outbox.Emit(ctx, tx, outbox.MembershipDeleted, org, outbox.MembershipDeletedPayload{OrgID: org, UserID: member})
	})
	eventually("removed member has no access", func() bool { return !canView() })
	eventually("held rows released", func() bool { return count(`SELECT count(*) FROM outbox WHERE processed_at IS NULL`) == 0 })

	// It was the run the relay asked for, on the row's first failure.
	if n := count(`SELECT count(*) FROM outbox WHERE id = $1 AND attempts = 1 AND last_error <> ''`, bad); n != 1 {
		t.Error("the bad row does not record its one failure")
	}
	eventually("reconcile run the relay asked for", func() bool { return count(reconciled) >= 2 })
}
