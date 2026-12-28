//go:build integration

package outbox_test

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"github.com/apilens/apilens/internal/controlplane/authz"
	"github.com/apilens/apilens/internal/controlplane/outbox"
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
