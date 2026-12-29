/**
 * How Traffic's totals changed against the window of the same length just before the range, which
 * the summary read returns as `previous` under the page's own filters. Without requests in that
 * window there is nothing to compare with, and the totals line shows no change.
 */
import { RANGE_LABEL, formatCount } from "./consumers";
import { errorShare } from "./explore-timeline";
import { formatPercent } from "./format";
import type { TrafficSummary, TrafficSummaryTotals } from "./identity";
import { type TrafficState, formatLatency } from "./traffic";

/** worse and better are for numbers with a good direction; more requests is neither. */
export type Tone = "worse" | "better" | "neutral" | "flat";

export interface Change {
  /** As shown: `▲ 0.4 pts worse`, `▼ 12.0% better`, `▲ 20.0%`, `no change`. */
  text: string;
  /** As a screen reader says it: `up 0.4 percentage points, worse`. */
  spoken: string;
  tone: Tone;
}

export interface TrafficChanges {
  requests: Change | null;
  errors: Change | null;
  p95: Change | null;
  /** What it is all compared with: `vs previous 24 hours`. */
  vs: string;
}

type Totals = Pick<TrafficSummaryTotals, "requests" | "server_errors" | "p95_ms">;

/** A relative change: `20.0%`, and `>999%` from ten times up, where the exact figure says nothing. */
const relative = (now: number, before: number) => {
  const by = Math.abs(now - before) / before;
  return by >= 10 ? ">999%" : formatPercent(by);
};

/** Two numbers that read the same on the page are no change, so rounding never shows as one. */
function change(now: number, before: number, show: (n: number) => string, amount: { text: string; spoken: string }, lowerIsBetter: boolean): Change {
  if (show(now) === show(before)) return { text: "no change", spoken: "no change", tone: "flat" };
  const up = now > before;
  const tone = !lowerIsBetter ? "neutral" : up ? "worse" : "better";
  const verdict = tone === "neutral" ? "" : tone;
  return {
    text: `${up ? "▲" : "▼"} ${amount.text}${verdict && ` ${verdict}`}`,
    spoken: `${up ? "up" : "down"} ${amount.spoken}${verdict && `, ${verdict}`}`,
    tone,
  };
}

/** The change of each total, or null when the window before the range had no requests. */
export function trafficChanges(s: Totals & Pick<TrafficSummary, "previous">, q: Pick<TrafficState, "range" | "from" | "to">): TrafficChanges | null {
  const p = s.previous;
  if (!p || !(p.requests > 0) || !(s.requests > 0)) return null;
  const requests = relative(s.requests, p.requests);
  // The 5xx share, as the totals line counts errors. A share changes in points: from 0% to 0.5% is
  // 0.5 points, where a relative change would have no base.
  const now = s.server_errors / s.requests;
  const before = p.server_errors / p.requests;
  const points = errorShare(Math.abs(now - before)).replace("%", "");
  const unit = points === "1" ? "pt" : "pts";
  // A p95 of 0 is a window without response times, not a fast one.
  const timed = s.p95_ms > 0 && p.p95_ms > 0;
  const p95 = timed ? relative(s.p95_ms, p.p95_ms) : "";
  return {
    requests: change(s.requests, p.requests, formatCount, { text: requests, spoken: requests }, false),
    errors: change(now, before, errorShare, { text: `${points} ${unit}`, spoken: `${points} percentage ${unit === "pt" ? "point" : "points"}` }, true),
    p95: timed ? change(s.p95_ms, p.p95_ms, formatLatency, { text: p95, spoken: p95 }, true) : null,
    vs: `vs previous ${q.from && q.to ? "window" : RANGE_LABEL[q.range]}`,
  };
}
