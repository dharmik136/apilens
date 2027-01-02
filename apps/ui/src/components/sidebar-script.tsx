"use client";

import { SIDEBAR_SCRIPT } from "@/lib/sidebar";

/**
 * Applies the remembered sidebar width before first paint. As in ThemeProvider: React warns about a
 * script it renders in the browser, where it has already run from the server's HTML, so there it is
 * given a type that is not run. `nonce` is the page load's own: no other inline script runs
 * (lib/security-headers.ts).
 */
export function SidebarScript({ nonce }: { nonce?: string }) {
  return <script nonce={nonce} suppressHydrationWarning type={typeof window === "undefined" ? undefined : "application/json"} dangerouslySetInnerHTML={{ __html: SIDEBAR_SCRIPT }} />;
}
