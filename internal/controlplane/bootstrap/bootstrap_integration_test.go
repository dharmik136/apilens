//go:build integration

package bootstrap_test

import (
	"context"
	"errors"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/apilens/apilens/internal/controlplane/apikeys"
	"github.com/apilens/apilens/internal/controlplane/bootstrap"
	"github.com/apilens/apilens/internal/controlplane/identity/emailauth"
	"github.com/apilens/apilens/internal/controlplane/orgs"
	"github.com/apilens/apilens/internal/testutil"
)

// The commands' happy path is covered through the CLI in internal/app
// (TestSeedAndUserCommands, TestSeedWithTeam). These tests cover what must
// not happen: partial writes, secrets at rest, and lost owners.

var acme = bootstrap.Options{OrgSlug: "acme", ProjectSlug: "shop", AppSlug: "storefront", Environment: "production"}

// state counts the rows EnsureMember writes.
const state = `SELECT (SELECT count(*) FROM users) + (SELECT count(*) FROM memberships) + (SELECT count(*) FROM outbox) + (SELECT count(*) FROM audit_events)`

func count(t *testing.T, pool *pgxpool.Pool, query string, args ...any) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), query, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func exec(t *testing.T, pool *pgxpool.Pool, query string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), query, args...); err != nil {
		t.Fatal(err)
	}
}

func mustSeed(t *testing.T, pool *pgxpool.Pool) bootstrap.Result {
	t.Helper()
	res, err := bootstrap.Seed(context.Background(), pool, acme)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func mustMember(t *testing.T, pool *pgxpool.Pool, email, role string) bootstrap.MemberResult {
	t.Helper()
	res, err := bootstrap.EnsureMember(context.Background(), pool, bootstrap.MemberOptions{Email: email, OrgSlug: acme.OrgSlug, Role: role, Create: true})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func roleOf(t *testing.T, pool *pgxpool.Pool, org, user uuid.UUID) string {
	t.Helper()
	var role string
	if err := pool.QueryRow(context.Background(), `SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2`, org, user).Scan(&role); err != nil {
		t.Fatal(err)
	}
	return role
}

func TestSeedReusesResourcesAndIssuesNewKeys(t *testing.T) {
	pool := testutil.MigratedPostgres(t)
	first, second := mustSeed(t, pool), mustSeed(t, pool)

	if first.OrgID != second.OrgID || first.ProjectID != second.ProjectID || first.AppID != second.AppID {
		t.Fatalf("a second seed made new resources: %+v, then %+v", first, second)
	}
	if n := count(t, pool, `SELECT count(*) FROM environments`); n != 1 {
		t.Errorf("%d environments, want 1", n)
	}
	if first.APIKey == second.APIKey || first.ReadKey == second.ReadKey {
		t.Error("a second seed returned the same key: it can only be shown once")
	}

	// Each key is stored as its hash only, with no scope beyond its purpose.
	for _, k := range []struct {
		raw    string
		scopes []string
	}{
		{first.APIKey, []string{apikeys.ScopeIngest, apikeys.ScopeAppsCreate}},
		{second.APIKey, []string{apikeys.ScopeIngest, apikeys.ScopeAppsCreate}},
		{first.ReadKey, []string{apikeys.ScopeRead}},
		{second.ReadKey, []string{apikeys.ScopeRead}},
	} {
		var scopes []string
		var row string
		if err := pool.QueryRow(context.Background(), `SELECT scopes, row_to_json(k)::text FROM api_keys k
			WHERE key_hash = $1 AND project_id = $2 AND revoked_at IS NULL`, apikeys.Hash(k.raw), first.ProjectID).Scan(&scopes, &row); err != nil {
			t.Fatalf("look up an issued key by its hash: %v", err)
		}
		if !slices.Equal(scopes, k.scopes) {
			t.Errorf("scopes = %v, want %v", scopes, k.scopes)
		}
		if strings.Contains(row, k.raw) {
			t.Error("the raw key is stored")
		}
	}
}

func TestSeedWritesAllOrNothing(t *testing.T) {
	pool := testutil.MigratedPostgres(t)
	// The environment is written after the organization, project and app.
	bad := acme
	bad.Environment = ""
	if res, err := bootstrap.Seed(context.Background(), pool, bad); err == nil {
		t.Fatalf("seed with no environment name = %+v, want an error", res)
	}
	for _, table := range []string{"organizations", "projects", "apps", "environments", "api_keys"} {
		if n := count(t, pool, `SELECT count(*) FROM `+table); n != 0 {
			t.Errorf("a failed seed left %d rows in %s", n, table)
		}
	}
}

// Project slugs are unique across organizations, so a seed of another
// organization that names an existing project must not get keys to it.
func TestSeedRefusesAnotherOrganizationsProject(t *testing.T) {
	pool := testutil.MigratedPostgres(t)
	mustSeed(t, pool)
	keys := count(t, pool, `SELECT count(*) FROM api_keys`)

	other := acme
	other.OrgSlug = "other"
	res, err := bootstrap.Seed(context.Background(), pool, other)
	if err == nil || !strings.Contains(err.Error(), "belongs to another organization") {
		t.Fatalf("err = %v, want a refusal", err)
	}
	if res.APIKey != "" || res.ReadKey != "" {
		t.Error("a refused seed returned keys")
	}
	if n := count(t, pool, `SELECT count(*) FROM api_keys`); n != keys {
		t.Errorf("a refused seed stored %d keys", n-keys)
	}
	if n := count(t, pool, `SELECT count(*) FROM organizations WHERE slug = 'other'`); n != 0 {
		t.Error("a refused seed left its organization behind")
	}
}

func TestEnsureMemberRefusals(t *testing.T) {
	pool := testutil.MigratedPostgres(t)
	mustSeed(t, pool)
	gone := mustMember(t, pool, "gone@example.com", orgs.RoleAdmin)
	exec(t, pool, `UPDATE users SET deleted_at = now() WHERE id = $1`, gone.UserID)
	mustMember(t, pool, "member@example.com", orgs.RoleMember)
	exec(t, pool, `INSERT INTO organizations (id, slug, name, deleted_at) VALUES ($1, 'closed', 'Closed', now())`, uuid.New())
	before := count(t, pool, state)

	for name, c := range map[string]struct {
		o    bootstrap.MemberOptions
		want error
	}{
		"no email":             {bootstrap.MemberOptions{Email: "  ", OrgSlug: "acme", Role: orgs.RoleOwner, Create: true}, bootstrap.ErrInvalidMember},
		"not an email":         {bootstrap.MemberOptions{Email: "admin", OrgSlug: "acme", Role: orgs.RoleOwner, Create: true}, bootstrap.ErrInvalidMember},
		"unknown role":         {bootstrap.MemberOptions{Email: "member@example.com", OrgSlug: "acme", Role: "root"}, bootstrap.ErrInvalidMember},
		"no role":              {bootstrap.MemberOptions{Email: "member@example.com", OrgSlug: "acme"}, bootstrap.ErrInvalidMember},
		"unknown user":         {bootstrap.MemberOptions{Email: "nobody@example.com", OrgSlug: "acme", Role: orgs.RoleOwner}, bootstrap.ErrUserNotFound},
		"deleted user":         {bootstrap.MemberOptions{Email: "gone@example.com", OrgSlug: "acme", Role: orgs.RoleOwner}, bootstrap.ErrUserNotFound},
		"unknown organization": {bootstrap.MemberOptions{Email: "member@example.com", OrgSlug: "nope", Role: orgs.RoleOwner}, bootstrap.ErrOrgNotFound},
		"deleted organization": {bootstrap.MemberOptions{Email: "member@example.com", OrgSlug: "closed", Role: orgs.RoleOwner}, bootstrap.ErrOrgNotFound},
	} {
		t.Run(name, func(t *testing.T) {
			res, err := bootstrap.EnsureMember(context.Background(), pool, c.o)
			if !errors.Is(err, c.want) || res != (bootstrap.MemberResult{}) {
				t.Errorf("= %+v, %v; want %v", res, err, c.want)
			}
			if after := count(t, pool, state); after != before {
				t.Errorf("a refused change wrote %d rows", after-before)
			}
		})
	}
}

// The operator is told that the command failed, so a mistyped organization
// must not leave the account behind, and the next try has to start afresh.
func TestEnsureMemberMistypedOrganizationLeavesNothing(t *testing.T) {
	pool := testutil.MigratedPostgres(t)
	mustSeed(t, pool)
	// Creating a member counts its address as verified, but only when it works.
	exec(t, pool, `INSERT INTO users (id, email) VALUES ($1, 'unverified@example.com')`, uuid.New())
	before := count(t, pool, state)

	for _, email := range []string{"new@example.com", "unverified@example.com"} {
		res, err := bootstrap.EnsureMember(context.Background(), pool, bootstrap.MemberOptions{Email: email, OrgSlug: "amce", Role: orgs.RoleOwner, Create: true})
		if !errors.Is(err, bootstrap.ErrOrgNotFound) || res != (bootstrap.MemberResult{}) {
			t.Errorf("EnsureMember(%s) = %+v, %v; want ErrOrgNotFound", email, res, err)
		}
	}
	if after := count(t, pool, state); after != before {
		t.Errorf("the failed commands left %d rows behind", after-before)
	}
	if n := count(t, pool, `SELECT count(*) FROM users WHERE email_verified_at IS NOT NULL`); n != 0 {
		t.Errorf("the failed commands left %d addresses verified", n)
	}

	res := mustMember(t, pool, "new@example.com", orgs.RoleOwner)
	if !res.UserCreated || res.PreviousRole != "" {
		t.Errorf("the same email in the right organization = %+v, want a new user and member", res)
	}
	// The user, the membership, membership.upserted, user.created and member.added.
	if after := count(t, pool, state); after != before+5 {
		t.Errorf("%d rows written in all, want 5", after-before)
	}
}

// refuseAudit makes the database refuse new audit events of kind, the last
// write of a command. Events already there stay.
func refuseAudit(t *testing.T, pool *pgxpool.Pool, kind string) {
	t.Helper()
	exec(t, pool, `ALTER TABLE audit_events ADD CONSTRAINT refused CHECK (event <> '`+kind+`') NOT VALID`)
}

func TestEnsureMemberFailedAuditLeavesNothing(t *testing.T) {
	pool := testutil.MigratedPostgres(t)
	mustSeed(t, pool)
	refuseAudit(t, pool, "member.added")
	before := count(t, pool, state)

	res, err := bootstrap.EnsureMember(context.Background(), pool, bootstrap.MemberOptions{Email: "new@example.com", OrgSlug: "acme", Role: orgs.RoleOwner, Create: true})
	if err == nil || res != (bootstrap.MemberResult{}) {
		t.Errorf("= %+v, %v; want the audit error", res, err)
	}
	if after := count(t, pool, state); after != before {
		t.Errorf("the failed command left %d rows behind", after-before)
	}
}

// Someone signs up with the address while the command creates it. The command
// loses on the unique address and must still find the account, inside the
// transaction in which its insert has just failed.
func TestEnsureMemberFindsAnAccountCreatedMeanwhile(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	pool := testutil.MigratedPostgres(t)
	mustSeed(t, pool)
	signUp, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = signUp.Rollback(ctx) }()
	id := uuid.New()
	if _, err := signUp.Exec(ctx, `INSERT INTO users (id, email) VALUES ($1, 'new@example.com')`, id); err != nil {
		t.Fatal(err)
	}

	var res bootstrap.MemberResult
	done := make(chan error, 1)
	go func() {
		var err error
		res, err = bootstrap.EnsureMember(ctx, pool, bootstrap.MemberOptions{Email: "new@example.com", OrgSlug: "acme", Role: orgs.RoleMember, Create: true})
		done <- err
	}()
	// Wait until the command's insert waits for the sign-up to finish.
	for count(t, pool, `SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'transactionid'`) == 0 {
		select {
		case err := <-done:
			t.Fatalf("the command did not wait for the sign-up: %v", err)
		case <-time.After(10 * time.Millisecond):
		}
	}
	if err := signUp.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil || res.UserCreated || res.UserID != id {
		t.Errorf("= %+v, %v; want the account that signed up", res, err)
	}
}

func TestEnsureMemberSameRoleWritesNothing(t *testing.T) {
	pool := testutil.MigratedPostgres(t)
	mustSeed(t, pool)
	first := mustMember(t, pool, "owner@example.com", orgs.RoleOwner)
	const events = `SELECT (SELECT count(*) FROM outbox) + (SELECT count(*) FROM audit_events)`
	before := count(t, pool, events)

	// The address is matched trimmed and without case, so an operator's
	// spelling cannot create a second account.
	again := mustMember(t, pool, "  Owner@Example.com ", orgs.RoleOwner)
	if again.UserCreated || again.UserID != first.UserID || again.PreviousRole != orgs.RoleOwner {
		t.Fatalf("second call = %+v, first %+v", again, first)
	}
	if after := count(t, pool, events); after != before {
		t.Errorf("an unchanged role wrote %d outbox and audit rows", after-before)
	}
}

// Without the event nobody could open the seeded project until the hourly
// reconcile. A second seed must not send it again: it would put back the
// default access of a project that was restricted since.
func TestSeedSendsANewProjectToTheAuthorizationStoreOnce(t *testing.T) {
	pool := testutil.MigratedPostgres(t)
	const events = `SELECT count(*) FROM outbox WHERE topic = 'project.created' AND aggregate_id = $1 AND payload->>'org_id' = $2`
	first := mustSeed(t, pool)
	if n := count(t, pool, events, first.ProjectID, first.OrgID.String()); n != 1 {
		t.Fatalf("a new project wrote %d project.created events, want 1", n)
	}
	if again := mustSeed(t, pool); again.ProjectID != first.ProjectID {
		t.Fatalf("the second seed made project %s, want %s", again.ProjectID, first.ProjectID)
	}
	if n := count(t, pool, `SELECT count(*) FROM outbox WHERE topic = 'project.created'`); n != 1 {
		t.Errorf("%d project.created events after a second seed, want 1", n)
	}
}

// A deleted account cannot act for the organization, so it does not count as
// the other owner when the last active one is demoted.
func TestEnsureMemberDeletedOwnerDoesNotCount(t *testing.T) {
	pool := testutil.MigratedPostgres(t)
	mustSeed(t, pool)
	active := mustMember(t, pool, "active@example.com", orgs.RoleOwner)
	deleted := mustMember(t, pool, "deleted@example.com", orgs.RoleOwner)
	exec(t, pool, `UPDATE users SET deleted_at = now() WHERE id = $1`, deleted.UserID)
	before := count(t, pool, `SELECT count(*) FROM outbox`)

	_, err := bootstrap.EnsureMember(context.Background(), pool, bootstrap.MemberOptions{Email: "active@example.com", OrgSlug: "acme", Role: orgs.RoleAdmin})
	if !errors.Is(err, bootstrap.ErrLastOwner) {
		t.Fatalf("err = %v, want ErrLastOwner", err)
	}
	if role := roleOf(t, pool, active.OrgID, active.UserID); role != orgs.RoleOwner {
		t.Errorf("role = %q, want owner", role)
	}
	if after := count(t, pool, `SELECT count(*) FROM outbox`); after != before {
		t.Error("a refused demotion was sent to the authorization store")
	}
}

// Two owners demoted at the same moment: each sees the other as the owner
// that remains, unless the organization lock makes them take turns.
func TestEnsureMemberConcurrentDemotionsKeepAnOwner(t *testing.T) {
	pool := testutil.MigratedPostgres(t)
	mustSeed(t, pool)
	emails := []string{"one@example.com", "two@example.com"}
	for range 10 {
		for _, email := range emails {
			mustMember(t, pool, email, orgs.RoleOwner)
		}
		start, errs := make(chan struct{}), make(chan error, len(emails))
		for _, email := range emails {
			go func() {
				<-start
				_, err := bootstrap.EnsureMember(context.Background(), pool, bootstrap.MemberOptions{Email: email, OrgSlug: "acme", Role: orgs.RoleViewer})
				errs <- err
			}()
		}
		close(start)
		refused := 0
		for range emails {
			switch err := <-errs; {
			case errors.Is(err, bootstrap.ErrLastOwner):
				refused++
			case err != nil:
				t.Fatal(err)
			}
		}
		if owners := count(t, pool, `SELECT count(*) FROM memberships WHERE role = 'owner'`); refused != 1 || owners != 1 {
			t.Fatalf("%d demotions refused and %d owners left, want 1 and 1", refused, owners)
		}
	}
}

func TestMagicLinkIsSingleUseAndSupersedesTheLast(t *testing.T) {
	ctx := context.Background()
	pool := testutil.MigratedPostgres(t)
	mustSeed(t, pool)
	owner := mustMember(t, pool, "owner@example.com", orgs.RoleOwner)
	issue := func() string {
		t.Helper()
		res, err := bootstrap.MagicLink(ctx, pool, "https://ui.example.com/", " OWNER@example.com ")
		if err != nil {
			t.Fatal(err)
		}
		u, err := url.Parse(res.MagicLink)
		if err != nil {
			t.Fatal(err)
		}
		if u.Host != "ui.example.com" || u.Path != "/verify" || u.Query().Get("email") != "owner@example.com" || res.UserID != owner.UserID {
			t.Fatalf("magic link = %+v", res)
		}
		return u.Query().Get("token")
	}
	first, second := issue(), issue()

	// The link signs its holder in as the owner: it is never stored.
	for _, table := range []string{"auth_email_tokens", "audit_events"} {
		for _, token := range []string{first, second} {
			if n := count(t, pool, `SELECT count(*) FROM `+table+` r WHERE position($1 in row_to_json(r)::text) > 0`, token); n != 0 {
				t.Errorf("%s holds the raw link token", table)
			}
		}
	}

	tokens := emailauth.New(emailauth.NewStore(pool), emailauth.Options{})
	if _, err := tokens.VerifyLink(ctx, first); !errors.Is(err, emailauth.ErrInvalidLink) {
		t.Errorf("the superseded link: %v, want ErrInvalidLink", err)
	}
	if row, err := tokens.VerifyLink(ctx, second); err != nil || row.UserID == nil || *row.UserID != owner.UserID {
		t.Fatalf("the newest link: %+v, %v", row, err)
	}
	if _, err := tokens.VerifyLink(ctx, second); !errors.Is(err, emailauth.ErrInvalidLink) {
		t.Errorf("a used link: %v, want ErrInvalidLink", err)
	}
}

// A failed command prints no link, so it must not retire the last one.
func TestMagicLinkFailedAuditKeepsTheLast(t *testing.T) {
	ctx := context.Background()
	pool := testutil.MigratedPostgres(t)
	mustSeed(t, pool)
	mustMember(t, pool, "owner@example.com", orgs.RoleOwner)
	last, err := bootstrap.MagicLink(ctx, pool, "https://ui.example.com", "owner@example.com")
	if err != nil {
		t.Fatal(err)
	}
	refuseAudit(t, pool, "login.requested")

	if res, err := bootstrap.MagicLink(ctx, pool, "https://ui.example.com", "owner@example.com"); err == nil || res.MagicLink != "" {
		t.Errorf("= %+v, %v; want the audit error", res, err)
	}
	if n := count(t, pool, `SELECT count(*) FROM auth_email_tokens`); n != 1 {
		t.Errorf("%d tokens stored, want the last one only", n)
	}
	u, err := url.Parse(last.MagicLink)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := emailauth.New(emailauth.NewStore(pool), emailauth.Options{}).VerifyLink(ctx, u.Query().Get("token")); err != nil {
		t.Errorf("the last link no longer works: %v", err)
	}
}

func TestMagicLinkNeedsAnActiveUser(t *testing.T) {
	pool := testutil.MigratedPostgres(t)
	mustSeed(t, pool)
	gone := mustMember(t, pool, "gone@example.com", orgs.RoleOwner)
	exec(t, pool, `UPDATE users SET deleted_at = now() WHERE id = $1`, gone.UserID)

	for _, email := range []string{"gone@example.com", "nobody@example.com", ""} {
		if res, err := bootstrap.MagicLink(context.Background(), pool, "https://ui.example.com", email); !errors.Is(err, bootstrap.ErrUserNotFound) || res.MagicLink != "" {
			t.Errorf("MagicLink(%q) = %+v, %v; want ErrUserNotFound", email, res, err)
		}
	}
	if n := count(t, pool, `SELECT count(*) FROM auth_email_tokens`); n != 0 {
		t.Errorf("%d tokens issued without an active user", n)
	}
}

func TestSeedTeamNeedsTheOwner(t *testing.T) {
	pool := testutil.MigratedPostgres(t)
	seed := mustSeed(t, pool)
	_, err := bootstrap.SeedTeam(context.Background(), pool, bootstrap.TeamOptions{OrgSlug: "acme", ProjectID: seed.ProjectID, OwnerEmail: "nobody@example.com"})
	if !errors.Is(err, bootstrap.ErrUserNotFound) {
		t.Fatalf("err = %v, want ErrUserNotFound", err)
	}
	if n := count(t, pool, `SELECT count(*) FROM users`); n != 0 {
		t.Errorf("%d demo users created without an owner", n)
	}
}
