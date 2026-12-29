import { describe, expect, it } from "vitest";
import type { TrafficSummaryTotals } from "./identity";
import { trafficChanges } from "./traffic-compare";

const DAY = { range: "24h" as const };
const totals = (requests: number, server_errors: number, p95_ms: number): TrafficSummaryTotals => ({
  from: "", to: "", requests, client_errors: 0, server_errors, error_rate: 0, p50_ms: 0, p95_ms, p99_ms: 0, apdex: null,
});
const changes = (now: TrafficSummaryTotals, previous?: TrafficSummaryTotals) => trafficChanges({ ...now, previous }, DAY);

describe("trafficChanges", () => {
  it("says worse when errors and p95 rise, and neither for more requests", () => {
    expect(changes(totals(1200, 24, 240), totals(1000, 5, 200))).toEqual({
      requests: { text: "▲ 20.0%", spoken: "up 20.0%", tone: "neutral" },
      errors: { text: "▲ 1.5 pts worse", spoken: "up 1.5 percentage points, worse", tone: "worse" },
      p95: { text: "▲ 20.0% worse", spoken: "up 20.0%, worse", tone: "worse" },
      vs: "vs previous 24 hours",
    });
  });

  it("says better when errors and p95 fall, and neither for fewer requests", () => {
    expect(changes(totals(750, 0, 150), totals(1000, 20, 200))).toMatchObject({
      requests: { text: "▼ 25.0%", spoken: "down 25.0%", tone: "neutral" },
      errors: { text: "▼ 2 pts better", spoken: "down 2 percentage points, better", tone: "better" },
      p95: { text: "▼ 25.0% better", spoken: "down 25.0%, better", tone: "better" },
    });
  });

  it("is null without earlier requests, or without requests now", () => {
    expect(changes(totals(100, 1, 50))).toBeNull();
    expect(changes(totals(100, 1, 50), totals(0, 0, 0))).toBeNull();
    expect(changes(totals(0, 0, 0), totals(100, 1, 50))).toBeNull();
  });

  it("measures errors from a zero baseline in points", () => {
    expect(changes(totals(1000, 5, 50), totals(1000, 0, 50))?.errors?.text).toBe("▲ 0.5 pts worse");
    expect(changes(totals(100_000, 1, 50), totals(1000, 0, 50))?.errors?.text).toBe("▲ <0.01 pts worse");
    expect(changes(totals(1000, 0, 50), totals(1000, 0, 50))?.errors).toEqual({ text: "no change", spoken: "no change", tone: "flat" });
  });

  it("leaves p95 out when either window has none", () => {
    expect(changes(totals(10, 0, 50), totals(10, 0, 0))?.p95).toBeNull();
    expect(changes(totals(10, 0, 0), totals(10, 0, 50))?.p95).toBeNull();
    expect(changes(totals(10, 0, 50), totals(10, 0, Number.NaN))?.p95).toBeNull();
  });

  it("calls numbers that read the same no change", () => {
    expect(changes(totals(1000, 5, 412.6), totals(1000, 5, 413.4))).toMatchObject({ requests: { tone: "flat" }, errors: { tone: "flat" }, p95: { tone: "flat" } });
  });

  it("caps a jump from almost nothing", () => {
    expect(changes(totals(12_400, 0, 50), totals(1, 0, 50))?.requests?.text).toBe("▲ >999%");
  });

  it("names a picked window", () => {
    expect(trafficChanges({ ...totals(1, 0, 1), previous: totals(1, 0, 1) }, { range: "24h", from: "a", to: "b" })?.vs).toBe("vs previous window");
  });
});
