//go:build integration

package cache_test

import (
	"context"
	"testing"
	"time"

	"github.com/valkey-io/valkey-go"

	"github.com/apilens/apilens/internal/platform/cache"
	"github.com/apilens/apilens/internal/platform/config"
	"github.com/apilens/apilens/internal/testutil"
)

func connect(t *testing.T, cfg config.ValkeyConfig) valkey.Client {
	t.Helper()
	client, err := cache.Connect(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	return client
}

// publishUntil publishes message on channel until got yields it: a message
// published while nobody is subscribed is lost.
func publishUntil(t *testing.T, client valkey.Client, channel, message string, got <-chan string) {
	t.Helper()
	deadline := time.After(20 * time.Second)
	for {
		if err := cache.Publish(context.Background(), client, channel, message); err != nil {
			t.Fatal(err)
		}
		select {
		case m := <-got:
			if m == message {
				return
			}
		case <-time.After(50 * time.Millisecond):
		case <-deadline:
			t.Fatalf("%q was never received", message)
		}
	}
}

// Revoked API keys are dropped from every process's cache over this
// subscription, so it has to survive a dropped connection.
func TestSubscribeRecoversFromADroppedConnection(t *testing.T) {
	cfg := testutil.Valkey(t)
	publisher, subscriber := connect(t, cfg), connect(t, cfg)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	got, done := make(chan string, 1024), make(chan struct{})
	go func() {
		defer close(done)
		cache.Subscribe(ctx, subscriber, testutil.Logger(t), "invalidate", func(m string) { got <- m })
	}()
	publishUntil(t, publisher, "invalidate", "before", got)

	killed, err := publisher.Do(ctx, publisher.B().Arbitrary("CLIENT", "KILL", "TYPE", "pubsub").Build()).AsInt64()
	if err != nil || killed != 1 {
		t.Fatalf("killed %d subscriptions, %v; want 1", killed, err)
	}
	publishUntil(t, publisher, "invalidate", "after", got)

	cancel()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("Subscribe did not return when its context was cancelled")
	}
}

func TestSubscribeHearsItsChannelOnly(t *testing.T) {
	cfg := testutil.Valkey(t)
	publisher, subscriber := connect(t, cfg), connect(t, cfg)
	ctx, cancel := context.WithCancel(context.Background())
	got, done := make(chan string, 1024), make(chan struct{})
	go func() {
		defer close(done)
		cache.Subscribe(ctx, subscriber, testutil.Logger(t), "mine", func(m string) { got <- m })
	}()
	publishUntil(t, publisher, "mine", "ready", got)
	if err := cache.Publish(ctx, publisher, "theirs", "other"); err != nil {
		t.Fatal(err)
	}
	if err := cache.Publish(ctx, publisher, "mine", "last"); err != nil {
		t.Fatal(err)
	}
	for m := range got {
		if m == "other" {
			t.Fatal("received a message of another channel")
		}
		if m == "last" {
			break
		}
	}
	cancel()
	<-done
}

func TestConnectAndPingReportFailures(t *testing.T) {
	cfg := testutil.Valkey(t)
	bad := cfg
	bad.Username, bad.Password = "nobody", "wrong"
	if client, err := cache.Connect(context.Background(), bad); err == nil {
		client.Close()
		t.Error("connected with credentials the server does not know")
	}

	client, err := cache.Connect(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	client.Close()
	if err := cache.Ping(context.Background(), client); err == nil {
		t.Error("a closed client answered the health check")
	}
}
