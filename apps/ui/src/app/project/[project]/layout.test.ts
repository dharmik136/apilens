import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type UserContext } from "@/lib/identity";
import { PATH_HEADER } from "@/lib/project-redirect";

const getContext = vi.fn();
const getProject = vi.fn();
let path = "";

vi.mock("next/headers", () => ({ headers: async () => new Headers(path ? { [PATH_HEADER]: path } : {}) }));
vi.mock("@/lib/auth/server", () => ({
  getContext: (next: string) => getContext(next),
  getSession: async () => ({ call: <T,>(fn: (o: { accessToken: string }) => Promise<T>) => fn({ accessToken: "a" }) }),
}));
vi.mock("@/lib/identity", async (orig) => ({
  ...(await orig<typeof import("@/lib/identity")>()),
  identity: () => ({ getProject }),
}));
vi.mock("@/components/paused-banner", () => ({ ProjectStatusProvider: () => null }));

// `next/navigation` is the real one: what it throws carries the status the response gets.
const { default: ProjectLayout } = await import("./layout");

const NOT_FOUND = { digest: "NEXT_HTTP_ERROR_FALLBACK;404" };
const movedTo = (url: string) => ({ digest: `NEXT_REDIRECT;replace;${url};308;` });

/** What `GET /users/me/context` answers for someone whose projects are `slugs`. */
const contextWith = (...slugs: string[]) =>
  ({
    orgs: [{ slug: "acme", projects: slugs.map((slug) => ({ slug })) }],
  }) as unknown as UserContext;
const PAGE = "the page";
const render = (project: string) => ProjectLayout({ children: PAGE, params: Promise.resolve({ project }) }) as Promise<ReactElement<{ status: unknown; children: unknown }>>;
const fails = (status: number, code: string) => async () => {
  throw new ApiError({ status, code });
};

beforeEach(() => {
  vi.clearAllMocks();
  path = "/project/shop/settings/danger?tab=1";
});

describe("ProjectLayout", () => {
  it("renders the page of a project the user has, with its ingest status", async () => {
    getContext.mockResolvedValue(contextWith("shop"));
    getProject.mockResolvedValue({ slug: "shop", canonical_slug: "shop", paused_at: "2026-12-28T10:00:00Z" });
    expect((await render("shop")).props).toEqual({ status: { slug: "shop", paused: true }, children: PAGE });
    // The page's own path, without its query: the call the page makes too.
    expect(getContext).toHaveBeenCalledWith("/project/shop/settings/danger");
  });

  it("still renders the page when only the project's own read fails", async () => {
    getContext.mockResolvedValue(contextWith("shop"));
    for (const failure of [fails(503, "unavailable"), fails(404, "not_found")]) {
      getProject.mockImplementation(failure);
      expect((await render("shop")).props).toEqual({ status: null, children: PAGE });
    }
  });

  it("moves a renamed project's old address to the new one for good, with the page and query", async () => {
    getContext.mockResolvedValue(contextWith("shop-api"));
    getProject.mockResolvedValue({ slug: "shop-api", canonical_slug: "shop-api", paused_at: null });
    await expect(render("shop")).rejects.toMatchObject(movedTo("/project/shop-api/settings/danger?tab=1"));
  });

  it("answers 404 itself for a project the user cannot see, before a page below can start a 200", async () => {
    getContext.mockResolvedValue(contextWith("billing"));
    getProject.mockImplementation(fails(404, "not_found"));
    await expect(render("shop")).rejects.toMatchObject(NOT_FOUND);
    // Whatever the project's read says: only the user's own list of projects counts.
    getProject.mockResolvedValue({ slug: "shop", canonical_slug: "shop", paused_at: null });
    await expect(render("shop")).rejects.toMatchObject(NOT_FOUND);
    getProject.mockResolvedValue({ slug: "shop-api", canonical_slug: "shop-api", paused_at: null });
    await expect(render("shop")).rejects.toMatchObject(NOT_FOUND);
  });

  it("keeps the error when the user's projects cannot be read, instead of a 404", async () => {
    getContext.mockImplementation(fails(503, "unavailable"));
    getProject.mockResolvedValue({ slug: "shop", canonical_slug: "shop", paused_at: null });
    await expect(render("shop")).rejects.toMatchObject({ status: 503, code: "unavailable" });
  });
});
