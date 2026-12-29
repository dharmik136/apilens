import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/identity";

const api = { setIssueStatus: vi.fn(), setServerCaused: vi.fn() };

vi.mock("@/lib/identity", async (orig) => ({
  ...(await orig<typeof import("@/lib/identity")>()),
  identity: () => api,
}));
vi.mock("@/lib/server-session", async (orig) => {
  const real = await orig<typeof import("@/lib/server-session")>();
  const session = { call: async <T,>(fn: (o: { accessToken: string }) => Promise<T>) => fn({ accessToken: "a" }) };
  return { ...real, withActionSession: async <T,>(fn: (s: typeof session) => Promise<T>) => fn(session) };
});

const { resolveIssue, setIssueStatus, setServerCaused } = await import("./actions");

const A = { accessToken: "a" };
const APP = "11111111-1111-4111-8111-111111111111";
const FINGERPRINT = "0123456789abcdef";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("issue triage actions", () => {
  it("sets a status, a resolution and a server-caused state as the signed-in user", async () => {
    await expect(setIssueStatus("shop", "i1", "ignored")).resolves.toEqual({ ok: true });
    expect(api.setIssueStatus).toHaveBeenCalledWith("shop", "i1", "ignored", A);
    await expect(resolveIssue("shop", "i1", { resolution: "in_commit", commit: " A41C9E2 " })).resolves.toEqual({ ok: true });
    expect(api.setIssueStatus).toHaveBeenLastCalledWith("shop", "i1", "resolved", A, { resolution: "in_commit", commit: "a41c9e2" });
    await expect(setServerCaused("shop", APP, FINGERPRINT, "confirmed")).resolves.toEqual({ ok: true });
    expect(api.setServerCaused).toHaveBeenCalledWith("shop", { app_id: APP, fingerprint: FINGERPRINT, state: "confirmed" }, A);
  });

  it("refuses bad input without calling the API", async () => {
    const bad = [
      setIssueStatus("Not A Slug", "i1", "resolved"),
      setIssueStatus("shop", 7, "resolved"),
      setIssueStatus("shop", "i1", "deleted"),
      resolveIssue("shop", "i1", null),
      resolveIssue("shop", "i1", { resolution: "in_commit", commit: "nope" }),
      setServerCaused("shop", "storefront", FINGERPRINT, "confirmed"),
      setServerCaused("shop", APP, FINGERPRINT, "suggested"),
    ];
    for (const r of await Promise.all(bad)) expect(r).toMatchObject({ ok: false, error: expect.any(String) });
    expect(Object.values(api).every((f) => f.mock.calls.length === 0)).toBe(true);
  });

  it("answers a sentence when the API refuses", async () => {
    api.setIssueStatus.mockRejectedValue(new ApiError({ status: 403, code: "forbidden" }));
    await expect(setIssueStatus("shop", "i1", "resolved")).resolves.toEqual({ ok: false, error: "Only editors and admins can resolve or archive issues." });
  });
});
