//go:build integration

package ch_test

import (
	"context"
	"errors"
	"testing"

	"github.com/ClickHouse/clickhouse-go/v2"

	"github.com/apilens/apilens/internal/platform/ch"
	"github.com/apilens/apilens/internal/platform/config"
	"github.com/apilens/apilens/internal/testutil"
)

func TestConnectUsesTheConfiguredDatabase(t *testing.T) {
	ctx := context.Background()
	cfg := testutil.ClickHouse(t)
	conn, err := ch.Connect(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	var got string
	if err := conn.QueryRow(ctx, "SELECT currentDatabase()").Scan(&got); err != nil || got != cfg.Database {
		t.Errorf("Connect: database %q, %v; want %q", got, err, cfg.Database)
	}

	// Migrations open "default" to create the configured database.
	db := ch.OpenDB(cfg, "default")
	defer func() { _ = db.Close() }()
	if err := db.QueryRowContext(ctx, "SELECT currentDatabase()").Scan(&got); err != nil || got != "default" {
		t.Errorf("OpenDB: database %q, %v; want default", got, err)
	}
}

// Connect fails at startup, not at the first query.
func TestConnectVerifiesAccess(t *testing.T) {
	cfg := testutil.ClickHouse(t)
	wrongPassword, noDatabase := cfg, cfg
	wrongPassword.Password = "wrong"
	noDatabase.Database = "does_not_exist"
	for name, c := range map[string]struct {
		cfg  config.ClickHouseConfig
		code int32
	}{
		"wrong password":   {wrongPassword, 516}, // AUTHENTICATION_FAILED
		"missing database": {noDatabase, 81},     // UNKNOWN_DATABASE
	} {
		conn, err := ch.Connect(context.Background(), c.cfg)
		if err == nil {
			_ = conn.Close()
			t.Errorf("%s: connected", name)
			continue
		}
		var ex *clickhouse.Exception
		if !errors.As(err, &ex) || ex.Code != c.code {
			t.Errorf("%s: %v, want ClickHouse error %d", name, err, c.code)
		}
	}
}
