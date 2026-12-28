import { afterEach, describe, expect, it, vi } from "vitest";
import { agreementLinks, authLinks, extLink } from "./links";

describe("links an install sets itself", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("are not shown while none is set", () => {
    expect(authLinks()).toEqual([]);
    expect(agreementLinks()).toEqual([]);
  });

  it("are shown one by one", () => {
    const links = { terms: "https://example.com/terms", contact: "mailto:help@example.com", docs: "https://docs.example.com" };
    expect(authLinks(links)).toEqual([
      { label: "Terms", href: "https://example.com/terms" },
      { label: "Contact", href: "mailto:help@example.com" },
    ]);
    expect(agreementLinks(links)).toEqual([{ label: "Terms", href: "https://example.com/terms" }]);
  });

  it("come from the build's variables", async () => {
    vi.stubEnv("APILENS_LINKS_TERMS", " https://example.com/terms ");
    vi.stubEnv("APILENS_LINKS_PRIVACY", "https://example.com/privacy");
    vi.stubEnv("APILENS_LINKS_HELP", " ");
    vi.resetModules();
    const fresh = await import("./links");
    expect(fresh.authLinks().map((l) => l.label)).toEqual(["Terms", "Privacy"]);
    expect(fresh.agreementLinks().map((l) => l.href)).toEqual(["https://example.com/terms", "https://example.com/privacy"]);
  });
});

describe("extLink", () => {
  it("opens web pages in a new tab and leaves a mail address alone", () => {
    expect(extLink("https://example.com")).toEqual({ href: "https://example.com", target: "_blank", rel: "noreferrer" });
    expect(extLink("mailto:help@example.com")).toEqual({ href: "mailto:help@example.com" });
  });
});
