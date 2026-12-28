//go:build integration

package query_test

import (
	"io"
	"log/slog"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/apilens/apilens/internal/analytics/query"
	"github.com/apilens/apilens/internal/controlplane/apikeys"
	"github.com/apilens/apilens/internal/controlplane/authz"
	"github.com/apilens/apilens/internal/controlplane/store/db"
	"github.com/apilens/apilens/internal/platform/authn"
	"github.com/apilens/apilens/internal/platform/config"
	"github.com/apilens/apilens/internal/platform/server"
	"github.com/apilens/apilens/internal/testutil"
)

// signedInServer serves svc's API behind the project guard. A request that
// carries testUserHeader is that user, signed in, who may view the projects
// of checker.
func signedInServer(t *testing.T, pool *pgxpool.Pool, svc *query.Service, checker projectChecker) *httptest.Server {
	t.Helper()
	logger := testutil.Logger(t)
	srv := server.New(config.ServerConfig{}, slog.New(slog.NewTextHandler(io.Discard, nil)), prometheus.NewRegistry())
	api := srv.API()
	authn.AddSecurityScheme(api)
	api.UseMiddleware(func(hc huma.Context, next func(huma.Context)) {
		if id, err := uuid.Parse(hc.Header(testUserHeader)); err == nil {
			hc = huma.WithContext(hc, authn.WithPrincipal(hc.Context(), authn.Principal{Kind: authn.KindUser, UserID: id, SessionID: uuid.New(), AMR: []string{"otp"}}))
		}
		next(hc)
	})
	verifier := apikeys.NewVerifier(db.New(pool), apikeys.Options{Size: 100, TTL: time.Minute, NegativeTTL: time.Minute}, logger, nil)
	guard := authz.NewGuard(checker, authz.NewPGResolver(pool), authz.GuardOptions{}, logger)
	api.UseMiddleware(query.AuthMiddleware(api, verifier, guard))
	query.Register(api, svc, guard)
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return ts
}
