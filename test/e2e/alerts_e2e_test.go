//go:build e2e

package e2e

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

// webhookDelivery is one POST the receiver got from APILens.
type webhookDelivery struct {
	event, timestamp, signature string
	body                        []byte
}

// webhookReceiver serves HTTPS with the given certificate on a free port of
// every interface, so the compose stack reaches it as host.docker.internal.
// It returns its URL and the deliveries in order of arrival.
func webhookReceiver(t *testing.T, certFile, keyFile string) (string, <-chan webhookDelivery) {
	t.Helper()
	cert, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		t.Fatalf("webhook certificate: %v", err)
	}
	lis, err := net.Listen("tcp", ":0")
	if err != nil {
		t.Fatal(err)
	}
	got := make(chan webhookDelivery, 64)
	srv := &http.Server{
		ReadHeaderTimeout: 5 * time.Second,
		TLSConfig:         &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12},
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			b, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
			got <- webhookDelivery{
				event: r.Header.Get("X-APILens-Event"), timestamp: r.Header.Get("X-APILens-Timestamp"),
				signature: r.Header.Get("X-APILens-Signature"), body: b,
			}
			w.WriteHeader(http.StatusNoContent)
		}),
	}
	go func() { _ = srv.ServeTLS(lis, "", "") }()
	t.Cleanup(func() { _ = srv.Close() })
	return fmt.Sprintf("https://host.docker.internal:%d/hook", lis.Addr().(*net.TCPAddr).Port), got
}

// TestAlertRuleWebhookEndToEnd breaches an alert rule with real traffic: the
// signed webhook arrives, the Incident opens, the Alert clears on its own once
// the traffic recovers, and resolving the Incident sends the second webhook.
//
// The Incident is resolved over the API because it resolves by itself only
// after ten quiet minutes (incidents.AutoResolveAfter), which the integration
// tests cover with a fake clock.
//
// The receiver's certificate must be one the stack trusts: see
// APILENS_E2E_CERT_DIR in compose.ci.yaml.
func TestAlertRuleWebhookEndToEnd(t *testing.T) {
	base, mailpit := strings.TrimRight(os.Getenv("APILENS_E2E_BASE_URL"), "/"), strings.TrimRight(os.Getenv("APILENS_E2E_MAILPIT_URL"), "/")
	certFile, keyFile := os.Getenv("APILENS_E2E_WEBHOOK_CERT"), os.Getenv("APILENS_E2E_WEBHOOK_KEY")
	if base == "" || mailpit == "" || certFile == "" || keyFile == "" {
		t.Skip("APILENS_E2E_BASE_URL / _MAILPIT_URL / _WEBHOOK_CERT / _WEBHOOK_KEY not set; see compose.ci.yaml")
	}
	c := authClient{t: t, base: base}
	run := fmt.Sprintf("e2e-run-%d", time.Now().UnixNano())
	secret := "e2e-only-" + run
	hook, deliveries := webhookReceiver(t, certFile, keyFile)

	// next waits for the next delivery, checks its signature and event, and
	// decodes its body into out.
	next := func(want string, timeout time.Duration, keepAlive func(), out any) {
		t.Helper()
		deadline := time.After(timeout)
		tick := time.NewTicker(5 * time.Second)
		defer tick.Stop()
		for {
			select {
			case d := <-deliveries:
				mac := hmac.New(sha256.New, []byte(secret))
				mac.Write([]byte(d.timestamp + "."))
				mac.Write(d.body)
				if sig := "v1=" + hex.EncodeToString(mac.Sum(nil)); !hmac.Equal([]byte(sig), []byte(d.signature)) {
					t.Fatalf("webhook %s: signature does not match its body", d.event)
				}
				// A severity that rises while the Incident is open is announced too.
				if d.event == "incident.updated" && want != d.event {
					continue
				}
				if d.event != want {
					t.Fatalf("webhook event = %q, want %q: %s", d.event, want, d.body)
				}
				if out != nil {
					if err := json.Unmarshal(d.body, out); err != nil {
						t.Fatalf("webhook %s: decode %s: %v", want, d.body, err)
					}
				}
				return
			case <-tick.C:
				if keepAlive != nil {
					keepAlive()
				}
			case <-deadline:
				t.Fatalf("no %s webhook within %s", want, timeout)
			}
		}
	}

	owner, _ := signUp(t, c, mailpit, run+"-owner@example.com")
	c.mustJSON(http.MethodPost, "/api/v1/orgs", owner, map[string]any{"name": "E2E " + run, "slug": run}, http.StatusCreated, nil)
	createWhenGranted(t, c, "/api/v1/orgs/"+run+"/projects", owner,
		map[string]any{"name": "E2E " + run, "slug": run, "environments": []string{"production"}}, nil)
	projectPath := "/api/v1/projects/" + run
	var key struct {
		Key string `json:"key"`
	}
	createWhenGranted(t, c, projectPath+"/api-keys", owner, map[string]any{"name": "e2e-ingest", "scopes": []string{"ingest"}}, &key)

	// send reports one request; the first one creates the app.
	send := func(status int) {
		t.Helper()
		code, b := env{base: base}.post(t, "/v1/requests", key.Key, map[string]any{"requests": []map[string]any{{
			"app_id": "checkout", "timestamp": time.Now().UTC().Format(time.RFC3339Nano), "environment": "production",
			"method": "GET", "path": "/pay", "status_code": status, "response_time_ms": 10,
		}}})
		if code != http.StatusOK || !strings.Contains(b, `"accepted":1`) {
			t.Fatalf("/v1/requests = %d %s", code, b)
		}
	}
	send(http.StatusOK)
	appID := ""
	within(t, "app created", func() (bool, string) {
		var out struct {
			Apps []struct {
				ID   string `json:"id"`
				Slug string `json:"slug"`
			} `json:"apps"`
		}
		code, b := c.do(http.MethodGet, "/api/v1/project?project="+run, owner, nil)
		if code == http.StatusOK && json.Unmarshal(b, &out) == nil {
			for _, a := range out.Apps {
				if a.Slug == "checkout" {
					appID = a.ID
				}
			}
		}
		return appID != "", fmt.Sprintf("GET /project = %d %s", code, b)
	})

	// The channel, and its Send test button: a sample of the notification for an opened Incident.
	var channel struct {
		ID string `json:"id"`
	}
	c.mustJSON(http.MethodPost, projectPath+"/alerts/channels", owner, map[string]any{
		"type": "webhook", "name": "E2E hook", "config": map[string]any{"url": hook, "secret": secret},
	}, http.StatusCreated, &channel)
	c.mustJSON(http.MethodPost, projectPath+"/alerts/channels/"+channel.ID+"/test", owner, nil, http.StatusOK, nil)
	next("incident.opened", 15*time.Second, nil, nil)

	var rule struct {
		ID string `json:"id"`
	}
	c.mustJSON(http.MethodPost, projectPath+"/alerts/rules", owner, map[string]any{
		"app_id": appID, "environment": "production", "name": "Checkout 5xx", "metric": "server_errors", "condition": "gt",
		"threshold": 0, "window_s": 60, "every_s": 60, "channel_ids": []string{channel.ID},
	}, http.StatusCreated, &rule)

	// Breach: failures keep coming until the rule's next evaluations see them.
	fail := func() { send(http.StatusInternalServerError) }
	fail()
	type incidentHook struct {
		Project  string `json:"project"`
		Incident struct {
			Reference string `json:"reference"`
			State     string `json:"state"`
			URL       string `json:"url"`
		} `json:"incident"`
		Alerts []struct {
			Source struct {
				ID string `json:"id"`
			} `json:"source"`
		} `json:"alerts"`
	}
	var opened incidentHook
	next("incident.opened", 4*time.Minute, fail, &opened)
	if opened.Project != run || opened.Incident.Reference != "INC-1" || opened.Incident.State != "open" ||
		len(opened.Alerts) != 1 || opened.Alerts[0].Source.ID != rule.ID {
		t.Fatalf("opened webhook = %+v, want INC-1 of %s opened by rule %s", opened, run, rule.ID)
	}
	if !strings.HasSuffix(opened.Incident.URL, "/project/"+run+"/incidents/1") {
		t.Fatalf("incident url = %q, want the incident's page", opened.Incident.URL)
	}

	// The traffic recovers: the Alert resolves by itself.
	incidentPath := projectPath + "/incidents/1"
	var incident struct {
		State  string `json:"state"`
		Alerts []struct {
			State string `json:"state"`
		} `json:"alerts"`
	}
	deadline := time.Now().Add(4 * time.Minute)
	for {
		c.mustJSON(http.MethodGet, incidentPath, owner, nil, http.StatusOK, &incident)
		if len(incident.Alerts) == 1 && incident.Alerts[0].State == "resolved" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the alert did not resolve: %+v", incident)
		}
		time.Sleep(2 * time.Second)
	}
	if incident.State != "open" {
		t.Fatalf("incident state = %q right after its alert cleared, want open", incident.State)
	}

	c.mustJSON(http.MethodPost, incidentPath+"/resolve", owner, nil, http.StatusOK, nil)
	var resolved incidentHook
	next("incident.resolved", 30*time.Second, nil, &resolved)
	if resolved.Incident.Reference != "INC-1" || resolved.Incident.State != "resolved" {
		t.Fatalf("resolved webhook = %+v, want INC-1 resolved", resolved.Incident)
	}
	var count struct {
		Open int `json:"open"`
	}
	c.mustJSON(http.MethodGet, projectPath+"/incidents/open-count", owner, nil, http.StatusOK, &count)
	if count.Open != 0 {
		t.Fatalf("open incidents = %d, want 0", count.Open)
	}
}
