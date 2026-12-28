package query

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/humatest"
)

// Every operation that reads a body has a size limit. Huma defaults one only
// for inputs with a Body field.
func TestOperationsLimitBody(t *testing.T) {
	_, api := humatest.New(t)
	Register(api, nil, nil)
	checked := 0
	for path, item := range api.OpenAPI().Paths {
		for _, op := range []*huma.Operation{item.Get, item.Post, item.Put, item.Patch, item.Delete} {
			if op == nil || op.RequestBody == nil {
				continue
			}
			checked++
			if op.MaxBodyBytes <= 0 {
				t.Errorf("%s %s (%s) reads a body without a limit", op.Method, path, op.OperationID)
			}
		}
	}
	if checked == 0 {
		t.Fatal("no operation with a request body")
	}
}

func TestMCPRefusesLargeBody(t *testing.T) {
	const limit = 1 << 20
	_, api := humatest.New(t)
	registerMCP(api, nil)
	// Without a principal a body within the limit reaches the handler's 401.
	for size, want := range map[int]int{limit / 2: http.StatusUnauthorized, limit + 1: http.StatusRequestEntityTooLarge} {
		body := `"` + strings.Repeat("x", size-2) + `"`
		// Not api.Post: it logs the whole body.
		rec := httptest.NewRecorder()
		api.Adapter().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, MCPPath, strings.NewReader(body)))
		if rec.Code != want {
			t.Errorf("%d byte body = %d, want %d", size, rec.Code, want)
		}
	}
}
