import { describe, expect, it } from "vitest";
import { accessMenu, accountMenu, activeHref, incidentsMenu, orgSettingsMenu, projectSettingsMenu } from "./section-menus";

const shown = (spec: { groups: { title?: string; items: { label: string; hidden?: boolean }[] }[] }) =>
  spec.groups.map((g) => ({ title: g.title, items: g.items.filter((i) => !i.hidden).map((i) => i.label) }));

describe("activeHref", () => {
  const items = [{ href: "/project/shop/settings" }, { href: "/project/shop/settings/privacy" }, { href: "/project/shop/settings/sdk" }];

  it("picks the longest href the path is at or under", () => {
    expect(activeHref("/project/shop/settings", items)).toBe("/project/shop/settings");
    expect(activeHref("/project/shop/settings/privacy", items)).toBe("/project/shop/settings/privacy");
    expect(activeHref("/project/shop/settings/privacy/extra", items)).toBe("/project/shop/settings/privacy");
  });

  it("matches whole segments only, and nothing outside the section", () => {
    expect(activeHref("/project/shop/settings/sdkx", items)).toBe("/project/shop/settings");
    expect(activeHref("/project/shop/traffic", items)).toBeNull();
  });

  it("keeps a rule on Alert rules", () => {
    const menu = incidentsMenu("shop", 0).groups[1].items;
    expect(activeHref("/project/shop/incidents/rules/r-1", menu)).toBe("/project/shop/incidents/rules");
    expect(activeHref("/project/shop/incidents/rules/new", menu)).toBe("/project/shop/incidents/rules");
  });
});

describe("section menus", () => {
  it("groups Project settings", () => {
    const menu = projectSettingsMenu("shop");
    expect(menu.title).toBe("Project settings");
    expect(shown(menu)).toEqual([
      { title: "Project", items: ["General", "Apps", "Environments", "SDK setup", "Stats", "Integrations"] },
      { title: "Processing", items: ["Capture", "Inbound filters", "Security & Privacy"] },
      { title: "Alerting", items: ["Notification channels", "Detectors", "Health checks"] },
    ]);
    expect(menu.groups[0].items[0].href).toBe("/project/shop/settings");
  });

  it("lists Access with Activity only for audit.read", () => {
    expect(shown(accessMenu("shop", { shop: ["audit.read"] }))[0].items).toEqual(["Members", "API keys", "Activity"]);
    expect(shown(accessMenu("shop", { shop: [] }))[0].items).toEqual(["Members", "API keys"]);
  });

  it("lists the incident views, Unresolved badged with the open count, then Alert rules", () => {
    const menu = incidentsMenu("shop", 3);
    expect(menu.groups.map((g) => g.items.map((i) => i.label))).toEqual([["Unresolved", "Acknowledged", "Resolved", "All"], ["Alert rules"]]);
    expect(menu.groups[0].items.map((i) => i.href)).toEqual(["/project/shop/incidents", "/project/shop/incidents?view=acknowledged", "/project/shop/incidents?view=resolved", "/project/shop/incidents?view=all"]);
    expect(menu.groups[0].items[0].badge).toBe("3");
    expect(incidentsMenu("shop", 0).groups[0].items[0].badge).toBe("");
  });

  it("turns on the view in the URL, and Unresolved on an incident's page", () => {
    const on = (path: string, view: string) => incidentsMenu("shop", 0, { path, view }).groups[0].items.filter((i) => i.active).map((i) => i.label);
    expect(on("/project/shop/incidents", "")).toEqual(["Unresolved"]);
    expect(on("/project/shop/incidents", "resolved")).toEqual(["Resolved"]);
    expect(on("/project/shop/incidents/3", "")).toEqual(["Unresolved"]);
    expect(on("/project/shop/incidents/rules", "")).toEqual([]);
  });

  it("shows Audit log to owners and admins only", () => {
    expect(shown(orgSettingsMenu("acme", "owner"))[0].items).toEqual(["General", "SSO", "Audit log"]);
    expect(shown(orgSettingsMenu("acme", "member"))[0].items).toEqual(["General", "SSO"]);
    expect(orgSettingsMenu("acme", "owner").groups[0].items[0].href).toBe("/org/acme/general");
  });

  it("lists every account section, Danger zone in the danger tone", () => {
    const menu = accountMenu();
    expect(menu.title).toBe("Account settings");
    expect(menu.groups[0].items[0]).toMatchObject({ label: "Profile", href: "/settings" });
    expect(menu.groups[0].items.at(-1)).toMatchObject({ label: "Danger zone", tone: "danger" });
  });
});
