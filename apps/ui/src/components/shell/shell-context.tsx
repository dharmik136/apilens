"use client";

import { createContext, useContext, useEffect, useState } from "react";

/** The project's open incident count the app shell already fetched (#610), for menus under it. */
export const OpenIncidentsContext = createContext(0);

/** The open incident count of the project in scope; 0 outside a project shell. */
export function useShellOpenIncidents(): number {
  return useContext(OpenIncidentsContext);
}

/**
 * How many of the project's incidents are open (#610), read from `GET /api/projects/{slug}/incidents`
 * when the project or the page changes; 0 until it answers and whenever it can't. Read once by the
 * shell for both the sidebar badge and the mobile bar.
 */
export function useOpenIncidents(project: string | undefined, view: string): number {
  const [open, setOpen] = useState(0);
  useEffect(() => {
    if (!project) return setOpen(0);
    const ctrl = new AbortController();
    fetch(`/api/projects/${encodeURIComponent(project)}/incidents`, { signal: ctrl.signal, cache: "no-store" })
      .then((r) => r.json())
      .then((b: { ok?: boolean; open?: number }) => setOpen(b?.ok === true && typeof b.open === "number" ? b.open : 0))
      .catch(() => {
        if (!ctrl.signal.aborted) setOpen(0);
      });
    return () => ctrl.abort();
  }, [project, view]);
  return open;
}
