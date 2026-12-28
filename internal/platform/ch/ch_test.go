package ch_test

import (
	"context"
	"crypto/tls"
	"net"
	"testing"
	"time"

	"github.com/apilens/apilens/internal/platform/ch"
	"github.com/apilens/apilens/internal/platform/config"
)

func TestOptionsDatabase(t *testing.T) {
	cfg := config.ClickHouseConfig{Database: "apilens", Username: "u", Password: "p"}
	for _, c := range []struct{ override, want string }{{"", "apilens"}, {"default", "default"}} {
		if auth := ch.Options(cfg, c.override).Auth; auth.Database != c.want || auth.Username != "u" || auth.Password != "p" {
			t.Errorf("Options(%q).Auth = %+v, want database %q", c.override, auth, c.want)
		}
	}
}

func TestOptionsTLS(t *testing.T) {
	if o := ch.Options(config.ClickHouseConfig{}, ""); o.TLS != nil {
		t.Error("TLS is on without secure")
	}
	o := ch.Options(config.ClickHouseConfig{Secure: true}, "")
	if o.TLS == nil {
		t.Fatal("secure does not turn TLS on")
	}
	if o.TLS.InsecureSkipVerify || o.TLS.MinVersion < tls.VersionTLS12 {
		t.Errorf("TLS = skip verify %v, min version %x; want verified certificates and TLS 1.2 or later", o.TLS.InsecureSkipVerify, o.TLS.MinVersion)
	}
}

// With secure set, credentials are never sent to a server that does not
// speak TLS.
func TestSecureConnectRefusesPlaintext(t *testing.T) {
	l, err := (&net.ListenConfig{}).Listen(context.Background(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = l.Close() }()
	first := make(chan byte, 1)
	go func() {
		conn, err := l.Accept()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		b := make([]byte, 1)
		if _, err := conn.Read(b); err == nil {
			first <- b[0]
		}
		_, _ = conn.Write([]byte("plaintext, not a TLS server hello\n"))
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	conn, err := ch.Connect(ctx, config.ClickHouseConfig{Addr: []string{l.Addr().String()}, Database: "apilens", Username: "u", Password: "p",
		Secure: true, MaxOpenConns: 1, DialTimeout: 2 * time.Second})
	if err == nil {
		_ = conn.Close()
		t.Fatal("connected without TLS")
	}
	select {
	case b := <-first:
		if b != 0x16 { // TLS handshake record
			t.Errorf("the first byte sent was %#x, want a TLS handshake", b)
		}
	case <-ctx.Done():
		t.Error("nothing was sent")
	}
}
