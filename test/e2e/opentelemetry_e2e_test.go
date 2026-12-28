//go:build e2e

package e2e

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// TestOpenTelemetryApps does what a person does who picks Go or .NET in "Connect an app": it starts
// an API that has only the OpenTelemetry packages (testdata/opentelemetry) with the variables the
// wizard prints, calls it, waits for the first request the way the wizard does, and checks the
// request rows the edge makes of the API's server spans.
func TestOpenTelemetryApps(t *testing.T) {
	e := loadEnv(t)
	readKey := os.Getenv("APILENS_E2E_READ_KEY")
	if readKey == "" {
		t.Skip("APILENS_E2E_READ_KEY not set")
	}
	type call struct {
		method, path, route string
		status              int
		overMs              float64
	}
	// The handler takes 50 ms.
	ship := call{http.MethodPost, "/orders/blue-mug/ship", "/orders/{id}/ship", http.StatusAccepted, 40}
	for _, app := range []struct {
		name, addr string
		build      func(t *testing.T) []string
		calls      []call
	}{
		{"go", "127.0.0.1:8000", buildGoApp, []call{ship}},
		// ASP.NET Core reports the route of a controller without its leading slash.
		{"dotnet", "127.0.0.1:5000", buildDotnetApp, []call{ship, {http.MethodGet, "/customers/ada", "/customers/{id}", http.StatusNotFound, 0}}},
	} {
		t.Run(app.name, func(t *testing.T) {
			name := fmt.Sprintf("otel-%s-%d", app.name, time.Now().UnixNano())
			startApp(t, wizardVariables(t, e, name, "staging"), app.addr, app.build(t))

			took := make([]float64, len(app.calls))
			for i, c := range app.calls {
				sent := time.Now()
				if status := send(t, c.method, "http://"+app.addr+c.path); status != c.status {
					t.Fatalf("%s %s = %d, want %d", c.method, c.path, status, c.status)
				}
				took[i] = float64(time.Since(sent).Microseconds()) / 1000
			}

			id := e.firstRequest(t, readKey, name, len(app.calls))
			for i, c := range app.calls {
				row := e.requestRow(t, id, c.path)
				if want := (requestRow{"staging", c.method, c.route, c.status, row.Ms}); row != want {
					t.Errorf("%s %s is stored as %+v, want %+v", c.method, c.path, row, want)
				}
				// ASP.NET Core ends its span shortly after the caller has the response.
				if row.Ms <= c.overMs || row.Ms > took[i]+250 {
					t.Errorf("%s %s took %.3f ms in the row, want over %.0f and near the %.3f ms the caller saw", c.method, c.path, row.Ms, c.overMs, took[i])
				}
			}
		})
	}
}

// needs skips the test on a computer without tool. CI has every tool, so there it goes on and fails.
func needs(t *testing.T, tool string) {
	t.Helper()
	if _, err := exec.LookPath(tool); err != nil && os.Getenv("CI") == "" {
		t.Skipf("%s is not installed", tool)
	}
}

// wizardVariables is the text "Connect an app" prints, made by the dashboard's own code.
func wizardVariables(t *testing.T, e env, app, environment string) string {
	t.Helper()
	needs(t, "node")
	settings, _ := json.Marshal(map[string]string{"apiKey": e.key, "appName": app, "environment": environment, "ingestUrl": e.base})
	cmd := exec.Command("node", "--experimental-strip-types", "--no-warnings", "--input-type=module", "-e",
		`const { otelVariables } = await import("../../apps/ui/src/lib/opentelemetry.ts"); process.stdout.write(otelVariables(JSON.parse(process.argv[1])));`,
		string(settings))
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("print the wizard's variables: %v\n%s", err, stderr.String())
	}
	return string(out)
}

func buildGoApp(t *testing.T) []string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "orders")
	mustRun(t, ".", "go", "build", "-o", bin, "./testdata/opentelemetry/go")
	return []string{bin}
}

// buildDotnetApp builds a copy, so bin and obj stay out of the checkout.
func buildDotnetApp(t *testing.T) []string {
	t.Helper()
	needs(t, "dotnet")
	src, out := t.TempDir(), t.TempDir()
	if err := os.CopyFS(src, os.DirFS("testdata/opentelemetry/dotnet")); err != nil {
		t.Fatal(err)
	}
	mustRun(t, src, "dotnet", "build", "--configuration", "Release", "--output", out)
	return []string{"dotnet", filepath.Join(out, "orders.dll")}
}

func mustRun(t *testing.T, dir, name string, args ...string) {
	t.Helper()
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%s: %v\n%s", name, err, out)
	}
}

// startApp pastes variables into a shell and starts command from it, with nothing else set, and
// waits until it listens on addr.
func startApp(t *testing.T, variables, addr string, command []string) {
	t.Helper()
	if conn, err := net.DialTimeout("tcp", addr, time.Second); err == nil {
		_ = conn.Close()
		t.Fatalf("%s is already in use", addr)
	}
	cmd := exec.Command("sh", append([]string{"-c", variables + "\nexec \"$@\"", "sh"}, command...)...)
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + t.TempDir()}
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		if t.Failed() {
			t.Logf("the app wrote:\n%s", out.String())
		}
	})
	for deadline := time.Now().Add(30 * time.Second); ; time.Sleep(100 * time.Millisecond) {
		conn, err := net.DialTimeout("tcp", addr, time.Second)
		if err == nil {
			_ = conn.Close()
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("the app does not listen on %s: %v", addr, err)
		}
	}
}

func send(t *testing.T, method, target string) int {
	t.Helper()
	req, _ := http.NewRequestWithContext(context.Background(), method, target, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	return resp.StatusCode
}

// firstRequest waits until the app called slug exists and has n requests in the last hour, the two
// questions the wizard's last step asks, and returns the app's id.
func (e env) firstRequest(t *testing.T, readKey, slug string, n int) string {
	t.Helper()
	id, requests := "", 0
	for deadline := time.Now().Add(30 * time.Second); time.Now().Before(deadline); time.Sleep(500 * time.Millisecond) {
		if id == "" {
			var project struct {
				Apps []struct {
					ID   string `json:"id"`
					Slug string `json:"slug"`
				} `json:"apps"`
			}
			e.getJSON(t, readKey, "/api/v1/project", &project)
			for _, a := range project.Apps {
				if a.Slug == slug {
					id = a.ID
				}
			}
			continue
		}
		var summary struct {
			Requests int `json:"requests"`
		}
		e.getJSON(t, readKey, "/api/v1/traffic/summary?range=1h&app="+id, &summary)
		if requests = summary.Requests; requests >= n {
			return id
		}
	}
	t.Fatalf("app %s: id %q, %d requests after 30 s, want %d", slug, id, requests, n)
	return ""
}

// requestRow is what Traffic shows of a request.
type requestRow struct {
	Environment string  `json:"environment"`
	Method      string  `json:"method"`
	Path        string  `json:"path"`
	Status      int     `json:"status_code"`
	Ms          float64 `json:"response_time_ms"`
}

// requestRow returns the one row of the app appID with the URL path rawPath.
func (e env) requestRow(t *testing.T, appID, rawPath string) requestRow {
	t.Helper()
	query := fmt.Sprintf(`SELECT environment, method, path, status_code, response_time_ms FROM api_requests
		WHERE app_id = '%s' AND raw_path = '%s' FORMAT JSONEachRow`, appID, rawPath)
	req, _ := http.NewRequestWithContext(context.Background(), http.MethodGet, e.chURL+"/?database=apilens&query="+url.QueryEscape(query), nil)
	req.SetBasicAuth(e.chUser, e.chPass)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("clickhouse: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, _ := io.ReadAll(resp.Body)
	var row requestRow
	if err := json.Unmarshal(body, &row); err != nil {
		t.Fatalf("clickhouse has not one row for %s: %v\n%s", rawPath, err, body)
	}
	return row
}
