import { afterEach, describe, expect, it, vi } from "vitest";
import { COLUMNS_KEY, COLUMNS_KEY_V2, readHiddenColumns, saveHiddenColumns } from "./traffic-columns";

function withStorage(seed: Record<string, string> = {}) {
  const m = new Map(Object.entries(seed));
  vi.stubGlobal("window", { localStorage: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } });
}

afterEach(() => vi.unstubAllGlobals());

describe("the endpoints table's saved columns", () => {
  it("hides p50, p99 and Time spent until a choice is saved", () => {
    withStorage();
    expect(readHiddenColumns()).toEqual(["p50", "p99", "spent"]);
  });

  it("remembers p99 shown, and hidden again", () => {
    withStorage();
    saveHiddenColumns(["p50", "spent"]);
    expect(readHiddenColumns()).toEqual(["p50", "spent"]);
    saveHiddenColumns(["p50", "spent", "p99"]);
    expect(readHiddenColumns()).toEqual(["p50", "spent", "p99"]);
    // Every column shown is a choice too, not the defaults.
    saveHiddenColumns([]);
    expect(readHiddenColumns()).toEqual([]);
  });

  it("keeps a choice saved before p99 existed, with p99 hidden", () => {
    withStorage({ [COLUMNS_KEY_V2]: '["apdex"]' });
    expect(readHiddenColumns()).toEqual(["apdex", "p99"]);
    withStorage({ [COLUMNS_KEY_V2]: "[]" });
    expect(readHiddenColumns()).toEqual(["p99"]);
    // Once saved again, the new choice is the one read.
    saveHiddenColumns([]);
    expect(readHiddenColumns()).toEqual([]);
  });

  it("drops unknown columns, and falls back to the defaults when unreadable", () => {
    withStorage({ [COLUMNS_KEY]: '["p95","nope"]' });
    expect(readHiddenColumns()).toEqual(["p95"]);
    withStorage({ [COLUMNS_KEY]: "{" });
    expect(readHiddenColumns()).toEqual(["p50", "p99", "spent"]);
  });
});
