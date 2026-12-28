package server

import (
	"net/http"
	"strings"
)

// apiContentPolicy allows nothing: answers under APIPrefix are data, and a
// browser that is made to open one as a page must not run or load anything.
const apiContentPolicy = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

// browserHeaders sets the headers that tell browsers how to treat an answer:
//
//   - every answer: X-Content-Type-Options: nosniff;
//   - answers under APIPrefix: a Content-Security-Policy that allows nothing,
//     and Cache-Control: no-store, because they belong to a signed-in user or
//     an API key.
//
// They are set before next runs, so a handler that needs another value sets it.
// The other paths keep their own caching (the key set) and pages (the OpenID
// provider's form_post answer runs an inline script).
func browserHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		if r.URL.Path == APIPrefix || strings.HasPrefix(r.URL.Path, APIPrefix+"/") {
			h.Set("Content-Security-Policy", apiContentPolicy)
			h.Set("Cache-Control", "no-store")
		}
		next.ServeHTTP(w, r)
	})
}
