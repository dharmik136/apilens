//go:build integration

// Package testutil starts real datastores for integration tests
// (`go test -tags=integration`). Images are pinned to the same digests as
// deploy/compose so tests exercise what ships.
package testutil

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/testcontainers/testcontainers-go"
	tcclickhouse "github.com/testcontainers/testcontainers-go/modules/clickhouse"
	tcpostgres "github.com/testcontainers/testcontainers-go/modules/postgres"
	tcvalkey "github.com/testcontainers/testcontainers-go/modules/valkey"
	tcnetwork "github.com/testcontainers/testcontainers-go/network"
	"github.com/testcontainers/testcontainers-go/wait"

	"github.com/apilens/apilens/internal/migrations"
	"github.com/apilens/apilens/internal/platform/ch"
	"github.com/apilens/apilens/internal/platform/config"
	"github.com/apilens/apilens/internal/platform/pg"
)

const (
	PostgresImage   = "postgres:17.11-bookworm@sha256:858bb5e98eed02eb8cafbcdc007f9a65d1b613972028944a8ec2133ccaf80d27"
	ClickHouseImage = "clickhouse/clickhouse-server:26.8.33.10@sha256:1c0b76ac42e16b4eeb0be84013c67269b660701971d29bab9ad0d01b0ba6c10d"
	ValkeyImage     = "valkey/valkey:9.1.2@sha256:418652cfb58ef879d4978c33553735d7147016032d5aefaa14c828e611eb9dfd"
	SpiceDBImage    = "ghcr.io/authzed/spicedb:v1.57.0@sha256:a170d372c9f6b921bb6849064df6ca3566dd5b174882c1a2c4300c2ae1d60efd"
	MailpitImage    = "axllent/mailpit:v1.27.10@sha256:b1f1be18af530d939a11ee8820b379e0c88eeec204d904bfad68862adced3a5a"
	// ObjectStoreImage is an S3 gateway over a local directory. It checks
	// request signatures, so a test over it exercises the real S3 client.
	ObjectStoreImage = "versity/versitygw:v1.12.0@sha256:6c597c8e9f7aa4ea25ebc1c414349949d1b385a08eac84705e1ec2a876bb8158"
)

// Logger discards output unless the test runs with -v.
func Logger(t *testing.T) *slog.Logger {
	t.Helper()
	if testing.Verbose() {
		return slog.New(slog.NewTextHandler(testWriter{t}, &slog.HandlerOptions{Level: slog.LevelDebug}))
	}
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

type testWriter struct{ t *testing.T }

func (w testWriter) Write(p []byte) (int, error) {
	w.t.Log(strings.TrimRight(string(p), "\n"))
	return len(p), nil
}

// The Postgres and ClickHouse servers are shared by every test of a package
// (one test binary) and started by the first test that needs them. Isolation
// is per database: each test gets its own, dropped when it ends. No test can
// see another's rows, LISTEN channels or advisory locks, all of which are per
// database. The testcontainers reaper removes the servers once the test
// binary exits.
var (
	sharedPostgres   = sync.OnceValues(startPostgres)
	sharedClickHouse = sync.OnceValues(func() (config.ClickHouseConfig, error) {
		cfg, _, err := ClickHouseShared(context.Background())
		return cfg, err
	})
	// migratedTemplate names a database with every Postgres migration
	// applied. Copying it takes a fraction of replaying the migrations.
	migratedTemplate = sync.OnceValues(createMigratedTemplate)

	databaseSeq atomic.Int64
)

func newDatabaseName() string { return fmt.Sprintf("test_%d", databaseSeq.Add(1)) }

func startPostgres() (string, error) {
	ctx := context.Background()
	c, err := tcpostgres.Run(ctx, PostgresImage,
		tcpostgres.WithDatabase("apilens"), tcpostgres.WithUsername("apilens"), tcpostgres.WithPassword("apilens"),
		tcpostgres.BasicWaitStrategies(),
		// Tests that run in parallel each open their own pools.
		testcontainers.WithCmdArgs("-c", "max_connections=300"))
	if err != nil {
		return "", errors.Join(fmt.Errorf("start postgres: %w", err), testcontainers.TerminateContainer(c))
	}
	return c.ConnectionString(ctx, "sslmode=disable")
}

func createMigratedTemplate() (string, error) {
	const name = "migrated_template"
	ctx := context.Background()
	server, err := sharedPostgres()
	if err != nil {
		return "", err
	}
	if err := execPostgres(ctx, server, "CREATE DATABASE "+name); err != nil {
		return "", err
	}
	dbURL, err := withDatabase(server, name)
	if err != nil {
		return "", err
	}
	pool, err := pg.Connect(ctx, config.PostgresConfig{URL: dbURL, MaxConns: 4}, "apilens-test")
	if err != nil {
		return "", err
	}
	// Postgres copies a template only while nobody is connected to it.
	defer pool.Close()
	logger := slog.New(slog.DiscardHandler)
	if err := migrations.UpPostgres(ctx, pool, logger); err != nil {
		return "", err
	}
	return name, migrations.UpRiver(ctx, pool, logger)
}

func withDatabase(server, name string) (string, error) {
	u, err := url.Parse(server)
	if err != nil {
		return "", err
	}
	u.Path = "/" + name
	return u.String(), nil
}

func execPostgres(ctx context.Context, server, sql string) error {
	conn, err := pgx.Connect(ctx, server)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close(ctx) }()
	if _, err := conn.Exec(ctx, sql); err != nil {
		return fmt.Errorf("%s: %w", sql, err)
	}
	return nil
}

// postgresDatabase creates a database for t as a copy of template.
func postgresDatabase(t *testing.T, template string) config.PostgresConfig {
	t.Helper()
	ctx := context.Background()
	server, err := sharedPostgres()
	if err != nil {
		t.Fatal(err)
	}
	name := newDatabaseName()
	if err := execPostgres(ctx, server, "CREATE DATABASE "+name+" TEMPLATE "+template); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		// FORCE closes connections the test left open.
		if err := execPostgres(ctx, server, "DROP DATABASE "+name+" WITH (FORCE)"); err != nil {
			t.Errorf("drop test database: %v", err)
		}
	})
	dbURL, err := withDatabase(server, name)
	if err != nil {
		t.Fatal(err)
	}
	return config.PostgresConfig{URL: dbURL, MaxConns: 10}
}

// Postgres returns the config of an empty database of the test's own.
func Postgres(t *testing.T) config.PostgresConfig {
	t.Helper()
	return postgresDatabase(t, "template1")
}

// MigratedPostgres returns a pool on a database of the test's own with all
// migrations (ours and River's) applied.
func MigratedPostgres(t *testing.T) *pgxpool.Pool {
	t.Helper()
	template, err := migratedTemplate()
	if err != nil {
		t.Fatal(err)
	}
	pool, err := pg.Connect(context.Background(), postgresDatabase(t, template), "apilens-test")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

// ClickHouse returns the config (native protocol) of an empty database of the
// test's own.
func ClickHouse(t *testing.T) config.ClickHouseConfig {
	t.Helper()
	cfg, err := sharedClickHouse()
	if err != nil {
		t.Fatalf("start clickhouse: %v", err)
	}
	server := cfg
	cfg.Database, cfg.MaxOpenConns = newDatabaseName(), 4
	if err := execClickHouse(server, "CREATE DATABASE "+cfg.Database); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := execClickHouse(server, "DROP DATABASE IF EXISTS "+cfg.Database+" SYNC"); err != nil {
			t.Errorf("drop test database: %v", err)
		}
	})
	return cfg
}

func execClickHouse(cfg config.ClickHouseConfig, sql string) error {
	ctx := context.Background()
	conn, err := ch.Connect(ctx, cfg)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close() }()
	if err := conn.Exec(ctx, sql); err != nil {
		return fmt.Errorf("%s: %w", sql, err)
	}
	return nil
}

// ClickHouseShared starts ClickHouse for a whole package (from TestMain or
// a sync.Once); stop terminates it.
func ClickHouseShared(ctx context.Context) (config.ClickHouseConfig, func(), error) {
	c, err := tcclickhouse.Run(ctx, ClickHouseImage,
		tcclickhouse.WithUsername("apilens"), tcclickhouse.WithPassword("apilens"), tcclickhouse.WithDatabase("apilens"))
	stop := func() {
		if c != nil {
			_ = c.Terminate(context.Background())
		}
	}
	if err != nil {
		stop()
		return config.ClickHouseConfig{}, nil, err
	}
	host, err := c.ConnectionHost(ctx)
	if err != nil {
		stop()
		return config.ClickHouseConfig{}, nil, err
	}
	return config.ClickHouseConfig{
		Addr: []string{host}, Database: "apilens", Username: "apilens", Password: "apilens",
		MaxOpenConns: 8, DialTimeout: 10 * time.Second,
	}, stop, nil
}

// Valkey starts Valkey and returns its config.
func Valkey(t *testing.T) config.ValkeyConfig {
	t.Helper()
	ctx := context.Background()
	c, err := tcvalkey.Run(ctx, ValkeyImage)
	testcontainers.CleanupContainer(t, c)
	if err != nil {
		t.Fatalf("start valkey: %v", err)
	}
	conn, err := c.ConnectionString(ctx) // redis://host:port
	if err != nil {
		t.Fatal(err)
	}
	addr := strings.TrimPrefix(strings.TrimPrefix(conn, "redis://"), "valkey://")
	return config.ValkeyConfig{Addr: []string{strings.TrimSuffix(addr, "/")}}
}

// SpiceDBKey is the preshared key of the SpiceDB test container.
const SpiceDBKey = "apilens-test-key"

// SpiceDB starts SpiceDB on the in-memory datastore and returns its config.
func SpiceDB(t *testing.T) config.AuthzConfig {
	t.Helper()
	ctx := context.Background()
	c, err := testcontainers.Run(ctx, SpiceDBImage,
		// Without quantization a check made without a ZedToken may read a
		// revision from before the test's own last write, up to 5 seconds old.
		testcontainers.WithCmd("serve", "--grpc-preshared-key="+SpiceDBKey, "--datastore-engine=memory", "--datastore-revision-quantization-interval=0s"),
		testcontainers.WithExposedPorts("50051/tcp"),
		testcontainers.WithWaitStrategy(wait.ForListeningPort("50051/tcp").WithStartupTimeout(time.Minute)))
	testcontainers.CleanupContainer(t, c)
	if err != nil {
		t.Fatalf("start spicedb: %v", err)
	}
	endpoint, err := c.PortEndpoint(ctx, "50051/tcp", "")
	if err != nil {
		t.Fatal(err)
	}
	return config.AuthzConfig{Endpoint: endpoint, PresharedKey: SpiceDBKey, Insecure: true}
}

// SpiceDBServer is a SpiceDB that a test can stop and start again, to prove
// that callers fail closed while it is down and recover once it is back.
// Unlike SpiceDB it keeps its relationships in its own Postgres (the
// production datastore, ADR 0006), so they and the ZedTokens issued for them
// survive a restart.
type SpiceDBServer struct {
	// Config points at a stable local address that forwards to the
	// container's current port, the way a compose service name or a
	// Kubernetes Service survives a restart of the container behind it.
	Config config.AuthzConfig
	c      testcontainers.Container
}

// RestartableSpiceDB starts SpiceDB on a Postgres datastore and returns it.
func RestartableSpiceDB(t *testing.T) *SpiceDBServer {
	t.Helper()
	ctx := context.Background()
	nw, err := tcnetwork.New(ctx)
	testcontainers.CleanupNetwork(t, nw)
	if err != nil {
		t.Fatalf("create network: %v", err)
	}
	// SpiceDB's Watch API needs commit timestamps (as in deploy/compose).
	pg, err := tcpostgres.Run(ctx, PostgresImage,
		tcpostgres.WithDatabase("spicedb"), tcpostgres.WithUsername("spicedb"), tcpostgres.WithPassword("spicedb"),
		tcpostgres.BasicWaitStrategies(),
		testcontainers.WithCmdArgs("-c", "track_commit_timestamp=on"),
		tcnetwork.WithNetwork([]string{"spicedb-postgres"}, nw))
	testcontainers.CleanupContainer(t, pg)
	if err != nil {
		t.Fatalf("start spicedb postgres: %v", err)
	}
	datastore := []string{
		"--datastore-engine=postgres",
		"--datastore-conn-uri=postgres://spicedb:spicedb@spicedb-postgres:5432/spicedb?sslmode=disable",
	}

	migrate, err := testcontainers.Run(ctx, SpiceDBImage,
		testcontainers.WithCmd(append([]string{"datastore", "migrate", "head"}, datastore...)...),
		tcnetwork.WithNetwork(nil, nw),
		testcontainers.WithWaitStrategy(wait.ForExit().WithExitTimeout(2*time.Minute)))
	testcontainers.CleanupContainer(t, migrate)
	if err != nil {
		t.Fatalf("migrate spicedb: %v", err)
	}
	if state, err := migrate.State(ctx); err != nil || state.ExitCode != 0 {
		t.Fatalf("migrate spicedb: state %+v, %v", state, err)
	}

	c, err := testcontainers.Run(ctx, SpiceDBImage,
		testcontainers.WithCmd(append([]string{"serve", "--grpc-preshared-key=" + SpiceDBKey}, datastore...)...),
		testcontainers.WithEnv(map[string]string{"SPICEDB_TELEMETRY_ENDPOINT": ""}),
		testcontainers.WithExposedPorts("50051/tcp"),
		tcnetwork.WithNetwork(nil, nw),
		testcontainers.WithWaitStrategy(wait.ForListeningPort("50051/tcp").WithStartupTimeout(time.Minute)))
	testcontainers.CleanupContainer(t, c)
	if err != nil {
		t.Fatalf("start spicedb: %v", err)
	}
	return &SpiceDBServer{
		Config: config.AuthzConfig{Endpoint: forward(t, c, "50051/tcp"), PresharedKey: SpiceDBKey, Insecure: true},
		c:      c,
	}
}

// Stop stops the SpiceDB container; its datastore keeps running.
func (s *SpiceDBServer) Stop(t *testing.T) {
	t.Helper()
	timeout := 5 * time.Second
	if err := s.c.Stop(context.Background(), &timeout); err != nil {
		t.Fatalf("stop spicedb: %v", err)
	}
}

// Start starts the stopped SpiceDB container again and waits until it
// listens.
func (s *SpiceDBServer) Start(t *testing.T) {
	t.Helper()
	if err := s.c.Start(context.Background()); err != nil {
		t.Fatalf("start spicedb: %v", err)
	}
}

// forward listens on a local port and forwards every connection to the
// container's port as currently mapped, which may change across a restart.
// While the container is down, connections are accepted and closed at once,
// which clients see as the service being unavailable.
func forward(t *testing.T, c testcontainers.Container, port string) string {
	t.Helper()
	l, err := (&net.ListenConfig{}).Listen(context.Background(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	t.Cleanup(func() {
		_ = l.Close()
		wg.Wait()
	})
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			in, err := l.Accept()
			if err != nil {
				return
			}
			go pipe(c, port, in)
		}
	}()
	return l.Addr().String()
}

// pipe copies between in and the container's port until either side closes.
func pipe(c testcontainers.Container, port string, in net.Conn) {
	defer func() { _ = in.Close() }()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	target, err := c.PortEndpoint(ctx, port, "")
	if err != nil {
		return
	}
	out, err := (&net.Dialer{}).DialContext(ctx, "tcp", target)
	if err != nil {
		return
	}
	defer func() { _ = out.Close() }()
	done := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(out, in); done <- struct{}{} }()
	go func() { _, _ = io.Copy(in, out); done <- struct{}{} }()
	<-done
}

// Mailpit is a running Mailpit SMTP sink.
type Mailpit struct {
	SMTPHost string
	SMTPPort int
	// APIURL is the base of Mailpit's HTTP API, e.g. http://host:port/api/v1.
	APIURL string
}

// StartMailpit starts Mailpit, an SMTP sink with an HTTP API for reading what
// it received. SMTP is plain and unauthenticated.
func StartMailpit(t *testing.T) Mailpit {
	t.Helper()
	ctx := context.Background()
	c, err := testcontainers.Run(ctx, MailpitImage,
		testcontainers.WithExposedPorts("1025/tcp", "8025/tcp"),
		testcontainers.WithWaitStrategy(wait.ForHTTP("/livez").WithPort("8025/tcp").WithStartupTimeout(time.Minute)))
	testcontainers.CleanupContainer(t, c)
	if err != nil {
		t.Fatalf("start mailpit: %v", err)
	}
	host, err := c.Host(ctx)
	if err != nil {
		t.Fatal(err)
	}
	smtpPort, err := c.MappedPort(ctx, "1025/tcp")
	if err != nil {
		t.Fatal(err)
	}
	api, err := c.PortEndpoint(ctx, "8025/tcp", "http")
	if err != nil {
		t.Fatal(err)
	}
	return Mailpit{SMTPHost: host, SMTPPort: int(smtpPort.Num()), APIURL: api + "/api/v1"}
}

// ObjectStore starts an S3-compatible object store and returns the settings
// that reach it. The bucket is not created.
func ObjectStore(t *testing.T) config.ReplayS3Config {
	t.Helper()
	ctx := context.Background()
	const access, secret = "apilens-test", "apilens-test-secret"
	c, err := testcontainers.Run(ctx, ObjectStoreImage,
		testcontainers.WithCmd("--access", access, "--secret", secret, "--port", ":7070", "posix", "--sidecar", "/var/meta", "/var/data"),
		// Object metadata (the content type) is kept in a directory beside
		// the data: the container's filesystem has no extended attributes.
		testcontainers.WithTmpfs(map[string]string{"/var/data": "", "/var/meta": ""}),
		testcontainers.WithExposedPorts("7070/tcp"),
		testcontainers.WithWaitStrategy(wait.ForListeningPort("7070/tcp").WithStartupTimeout(time.Minute)))
	testcontainers.CleanupContainer(t, c)
	if err != nil {
		t.Fatalf("start object store: %v", err)
	}
	endpoint, err := c.PortEndpoint(ctx, "7070/tcp", "")
	if err != nil {
		t.Fatal(err)
	}
	return config.ReplayS3Config{Endpoint: endpoint, Region: "us-east-1", Bucket: "apilens-test", Prefix: "replays",
		AccessKeyID: access, SecretAccessKey: secret, Insecure: true, PathStyle: true}
}
