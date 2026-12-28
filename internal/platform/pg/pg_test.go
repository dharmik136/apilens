package pg_test

import (
	"context"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/apilens/apilens/internal/platform/config"
	"github.com/apilens/apilens/internal/platform/pg"
)

// The connection URL holds the password, and a startup error is logged.
func TestConnectErrorsDoNotLeakThePassword(t *testing.T) {
	const password = "s3cret-hunter2"
	for name, url := range map[string]string{
		"invalid port":    "postgres://apilens:" + password + "@localhost:notaport/apilens",
		"invalid setting": "postgres://apilens:" + password + "@localhost/apilens?sslmode=sometimes",
		"unreachable":     "postgres://apilens:" + password + "@" + closedAddr(t) + "/apilens?sslmode=disable",
	} {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			pool, err := pg.Connect(ctx, config.PostgresConfig{URL: url, MaxConns: 2}, "apilens-test")
			if err == nil {
				pool.Close()
				t.Fatal("connected")
			}
			if strings.Contains(err.Error(), password) {
				t.Errorf("the error shows the password: %v", err)
			}
		})
	}
}

// closedAddr is a local address nothing listens on.
func closedAddr(t *testing.T) string {
	t.Helper()
	l, err := (&net.ListenConfig{}).Listen(context.Background(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = l.Close() }()
	return l.Addr().String()
}
