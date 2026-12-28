// The Traffic endpoints table's Columns menu: which columns can hide, and the choice this browser
// remembers. Pure but for localStorage; see traffic-columns.test.ts.
import { TRAFFIC_HIDDEN_COLUMNS } from "./traffic";

/** The endpoints table's columns that can hide (Endpoint always shows), in table order. */
export const TRAFFIC_COLUMNS = [
  { id: "app", label: "App" },
  { id: "requests", label: "Requests" },
  { id: "client_errors", label: "4xx" },
  { id: "server_errors", label: "5xx" },
  { id: "p50", label: "p50" },
  { id: "p95", label: "p95" },
  { id: "p99", label: "p99" },
  { id: "apdex", label: "Apdex" },
  { id: "spent", label: "Time spent" },
] as const;
export type TrafficColumnId = (typeof TRAFFIC_COLUMNS)[number]["id"];

export const DEFAULT_HIDDEN: readonly TrafficColumnId[] = TRAFFIC_HIDDEN_COLUMNS;
// v3: p99 joined the table, hidden at first. A v2 choice was made without it, so it still applies
// with p99 hidden.
export const COLUMNS_KEY = "apilens.traffic.columns.hidden.v3";
export const COLUMNS_KEY_V2 = "apilens.traffic.columns.hidden.v2";

function parseHidden(raw: string): TrafficColumnId[] {
  const v: unknown = JSON.parse(raw);
  return Array.isArray(v) ? v.filter((x): x is TrafficColumnId => TRAFFIC_COLUMNS.some((c) => c.id === x)) : [];
}

/** The hidden columns this browser remembers, else the defaults. */
export function readHiddenColumns(): TrafficColumnId[] {
  try {
    const raw = window.localStorage.getItem(COLUMNS_KEY);
    if (raw !== null) return parseHidden(raw);
    const v2 = window.localStorage.getItem(COLUMNS_KEY_V2);
    if (v2 !== null) return [...parseHidden(v2).filter((c) => c !== "p99"), "p99"];
  } catch {}
  return [...DEFAULT_HIDDEN];
}

/** Remembers the hidden columns in this browser; without storage the choice lasts for the page. */
export function saveHiddenColumns(hidden: readonly TrafficColumnId[]): void {
  try {
    window.localStorage.setItem(COLUMNS_KEY, JSON.stringify(hidden));
  } catch {}
}
