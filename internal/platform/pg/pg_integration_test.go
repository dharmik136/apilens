//go:build integration

package pg_test

import (
	"context"
	"errors"
	"net/url"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/apilens/apilens/internal/platform/config"
	"github.com/apilens/apilens/internal/platform/pg"
	"github.com/apilens/apilens/internal/testutil"
)

func TestConnectNamesTheApplication(t *testing.T) {
	ctx := context.Background()
	cfg := testutil.Postgres(t)
	named := cfg
	named.URL += "&application_name=from-url"
	for _, c := range []struct {
		cfg  config.PostgresConfig
		want string
	}{{cfg, "apilens-query"}, {named, "from-url"}} {
		pool, err := pg.Connect(ctx, c.cfg, "apilens-query")
		if err != nil {
			t.Fatal(err)
		}
		var got string
		err = pool.QueryRow(ctx, "SELECT application_name FROM pg_stat_activity WHERE pid = pg_backend_pid()").Scan(&got)
		pool.Close()
		if err != nil || got != c.want {
			t.Errorf("application_name = %q, %v; want %q", got, err, c.want)
		}
	}
}

// Postgres refuses clients past max_connections, so a pool must stay within
// its share and make callers wait instead.
func TestConnectLimitsThePool(t *testing.T) {
	ctx := context.Background()
	cfg := testutil.Postgres(t)
	cfg.MaxConns = 2
	cfg.URL += "&pool_max_conns=50" // the setting wins over the URL
	pool, err := pg.Connect(ctx, cfg, "apilens-test")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	for range 2 {
		conn, err := pool.Acquire(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Release()
	}
	wait, cancel := context.WithTimeout(ctx, 200*time.Millisecond)
	defer cancel()
	if conn, err := pool.Acquire(wait); !errors.Is(err, context.DeadlineExceeded) {
		if err == nil {
			conn.Release()
		}
		t.Errorf("a third connection of two: %v, want a wait until the deadline", err)
	}
}

func TestConnectRejectsWrongPassword(t *testing.T) {
	cfg := testutil.Postgres(t)
	u, err := url.Parse(cfg.URL)
	if err != nil {
		t.Fatal(err)
	}
	u.User = url.UserPassword(u.User.Username(), "wrong")
	cfg.URL = u.String()
	pool, err := pg.Connect(context.Background(), cfg, "apilens-test")
	if err == nil {
		pool.Close()
		t.Fatal("connected with a wrong password")
	}
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "28P01" {
		t.Errorf("err = %v, want invalid_password (28P01)", err)
	}
}
