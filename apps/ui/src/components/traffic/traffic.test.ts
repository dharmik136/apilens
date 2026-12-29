// The Traffic page's endpoints table as the server renders it: the p99 column, the rows it sorts
// and filters, and the columns hidden until picked from the Columns menu.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { EndpointTraffic, TrafficSummary } from "@/lib/identity";
import { parseTrafficQuery } from "@/lib/traffic";
import { TRAFFIC_COLUMNS } from "@/lib/traffic-columns";
import { TrafficView } from "./traffic";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const summary: TrafficSummary = { range: "24h", from: "", to: "", requests: 200, client_errors: 0, server_errors: 0, error_rate: 0, p50_ms: 10, p95_ms: 90, p99_ms: 3000, requests_per_minute: 1, apdex: 1 };
const ep = (path: string, p99_ms: number): EndpointTraffic => ({ app_id: "", method: "GET", path, requests: 100, client_errors: 0, server_errors: 0, error_rate: 0, p50_ms: 10, p95_ms: 90, p99_ms, apdex: 1 });

function render(params: Record<string, string> = {}) {
  const html = renderToStaticMarkup(
    createElement(TrafficView, { project: "shop", projectName: "Shop", environments: [], query: parseTrafficQuery(params), params, summary, points: [], endpoints: [ep("/steady", 120), ep("/spiky", 4000)] }),
  );
  const table = html.slice(html.indexOf("<table"), html.indexOf("</table>"));
  return { html, table, paths: [...table.matchAll(/<code>([^<]+)<\/code>/g)].map((m) => m[1]) };
}

describe("the totals line", () => {
  const line = (s: TrafficSummary) => {
    const html = renderToStaticMarkup(createElement(TrafficView, { project: "shop", projectName: "Shop", environments: [], query: parseTrafficQuery({}), summary: s, points: [], endpoints: [] }));
    return html.match(/<p class="tr-totals__line[^>]*>(.*?)<\/p>/)?.[1] ?? "";
  };
  const previous = { ...summary, requests: 100, server_errors: 1, p95_ms: 100, apdex: null };

  it("shows each change and says it in words for a screen reader", () => {
    const html = line({ ...summary, previous });
    expect(html).toContain('<span class="tr-change tr-change--better" aria-hidden="true">▼ 10.0% better</span><span class="tr-vh">down 10.0%, better</span>');
    expect(html.replace(/<span class="tr-vh">.*?<\/span>/g, "").replace(/<[^>]+>/g, "")).toBe("200 requests ▲ 100.0% · 0% errors ▼ 1 pt better · 90 ms p95 ▼ 10.0% better · vs previous 24 hours");
  });

  it("is the totals alone without a previous period", () => {
    expect(line(summary).replace(/<[^>]+>/g, "").trim()).toBe("200 requests · 0% errors · 90 ms p95");
  });
});

describe("the endpoints table's p99 column", () => {
  it("shows each endpoint's p99, linked to its requests at p99 or slower", () => {
    const { table } = render();
    const cells = [...table.matchAll(/<td[^>]*data-col="p99"[^>]*>(.*?)<\/td>/g)].map((m) => m[1]);
    expect(cells.map((c) => c.replace(/<[^>]+>/g, ""))).toEqual(["120 ms", "4.00 s"]);
    expect(cells[1]).toContain("latency_min=4000");
  });

  it("sorts from its header and keeps the rows a p99 condition meets", () => {
    expect(render().table).toMatch(/<th[^>]*data-col="p99"[^>]*><a[^>]*href="[^"]*sort=p99&amp;dir=desc"/);
    expect(render().paths).toEqual(["/steady", "/spiky"]);
    expect(render({ sort: "p99" }).paths).toEqual(["/spiky", "/steady"]);
    expect(render({ m: "p99:gt:1000" }).paths).toEqual(["/spiky"]);
  });

  it("is hidden at first, with a rule that hides each column the menu lists", () => {
    expect(render().html).toContain('data-hide="p50 p99 spent"');
    const css = readFileSync("src/components/traffic/traffic.css", "utf8");
    for (const { id } of TRAFFIC_COLUMNS) expect(css).toContain(`.tr[data-hide~="${id}"] [data-col="${id}"]`);
  });
});
