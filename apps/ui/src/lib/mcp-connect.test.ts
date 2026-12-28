import { describe, expect, it } from "vitest";
import { API_URL_MISSING, API_URL_PLACEHOLDER, agentAccessText, agentSnippets } from "./mcp-connect";

describe("agentSnippets", () => {
  const [command, file] = agentSnippets("https://api.example.com", "apl_live_x");

  it("adds the server to Claude Code with the install's address and the key", () => {
    expect(command.code).toBe('claude mcp add --transport http apilens https://api.example.com/api/v1/mcp \\\n  --header "Authorization: Bearer apl_live_x"');
  });

  it("gives other clients the same connection as JSON", () => {
    expect(JSON.parse(file.code)).toEqual({
      mcpServers: { apilens: { type: "http", url: "https://api.example.com/api/v1/mcp", headers: { Authorization: "Bearer apl_live_x" } } },
    });
  });

  it("shows a host that never resolves when the public address is not set, and says what to do", () => {
    for (const { code } of agentSnippets("", "apl_live_x")) expect(code).toContain("https://your-api-host.invalid/api/v1/mcp");
    expect(API_URL_MISSING).toContain(API_URL_PLACEHOLDER);
    expect(API_URL_MISSING).toContain("APILENS_PUBLIC_API_URL");
  });
});

describe("agentAccessText", () => {
  it("says a key that only reads can do nothing else", () => {
    expect(agentAccessText({ scopes: ["read"] })).toBe("An agent with this key can read this project’s data and nothing else.");
  });

  it("warns when the key can also send data", () => {
    expect(agentAccessText({ scopes: ["ingest", "read"] })).toContain("this key can also send data");
  });

  it("is null for a key that can't read", () => {
    expect(agentAccessText({ scopes: ["ingest"] })).toBeNull();
    expect(agentAccessText({ scopes: null })).toBeNull();
  });
});
