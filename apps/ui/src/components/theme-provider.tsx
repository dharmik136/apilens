"use client";

import { useState } from "react";
import { ThemeProvider as NextThemes } from "next-themes";

/**
 * The app's theme (dark, light or the system's). next-themes sets the theme before paint with an
 * inline script; React warns about a script it renders in the browser, where the script has already
 * run from the server's HTML, so there it is given a type that is not run.
 *
 * `nonce` lets the script, and the style that holds transitions still while the theme changes, past
 * the page's security policy. A refresh brings the nonce of a later request, which this page's
 * policy does not know, so the first one is kept.
 */
export function ThemeProvider({ nonce, children }: { nonce?: string; children: React.ReactNode }) {
  const [pageNonce] = useState(nonce);
  return (
    <NextThemes nonce={pageNonce} attribute="data-theme" themes={["dark", "light"]} defaultTheme="system" enableSystem disableTransitionOnChange scriptProps={typeof window === "undefined" ? undefined : { type: "application/json" }}>
      {children}
    </NextThemes>
  );
}
