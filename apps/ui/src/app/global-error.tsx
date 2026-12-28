"use client";

// Shown when a page fails to render. It replaces the root layout, so it brings its own <html> and
// stylesheet. Next's built-in page has an inline <style>, which the security policy blocks.
import "./globals.css";

export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  return (
    <html lang="en">
      <body>
        <title>Error · APILens</title>
        <div className="ah" style={{ minHeight: "100dvh", display: "grid", placeItems: "center", textAlign: "center", padding: "var(--space-6)" }}>
          <div>
            <p className="cp-h">Error</p>
            <h1 className="cp-lede" style={{ margin: "0 auto" }}>This page couldn’t load.</h1>
            <p className="cp-sub">Reload it to try again.</p>
            {error.digest ? <p className="cp-sub">If it keeps happening, look for error {error.digest} in the web server’s log.</p> : null}
            <p style={{ marginTop: "var(--space-6)" }}>
              <button type="button" className="ah-btn ah-btn--primary" onClick={() => window.location.reload()}>
                Reload
              </button>
            </p>
          </div>
        </div>
      </body>
    </html>
  );
}
