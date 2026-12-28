// How an AI agent connects to a project's MCP endpoint (`POST /api/v1/mcp`) with a key that can
// read: the "Connect an AI agent" part of the new-key dialog. The command and the JSON follow
// Claude Code's documentation (https://code.claude.com/docs/en/mcp); other clients read the same
// `mcpServers` object.
import type { ApiKey } from "./identity";
import type { Snippet } from "./install";

/** Where the API serves MCP (`MCPPath` in internal/analytics/query/mcp_tools.go). */
const MCP_PATH = "/api/v1/mcp";

/**
 * What the instructions show when `APILENS_PUBLIC_API_URL` is not set. `.invalid` is reserved
 * (RFC 2606) and never resolves, so instructions pasted unchanged send the key nowhere.
 */
export const API_URL_PLACEHOLDER = "https://your-api-host.invalid";

export const API_URL_MISSING = `This install’s API address isn’t set. Replace ${API_URL_PLACEHOLDER} with the address your agent can reach it at. To fill it in for everyone, set APILENS_PUBLIC_API_URL on the web service.`;

/**
 * The Claude Code command and the `mcp.json` for other clients. `apiUrl` is the public API address
 * without a trailing slash, "" when it is not set. `type` stays in the JSON because Claude Code
 * skips an entry that has a `url` and no `type`.
 */
export function agentSnippets(apiUrl: string, key: string): Snippet[] {
  const url = `${apiUrl || API_URL_PLACEHOLDER}${MCP_PATH}`;
  const authorization = `Bearer ${key}`;
  return [
    {
      id: "claude-code",
      title: "Claude Code command",
      code: `claude mcp add --transport http apilens ${url} \\\n  --header "Authorization: ${authorization}"`,
    },
    {
      id: "mcp-json",
      title: "mcp.json for other clients",
      code: JSON.stringify({ mcpServers: { apilens: { type: "http", url, headers: { Authorization: authorization } } } }, null, 2),
    },
  ];
}

/** What an agent can do with this key; null when the key can't read, because the endpoint refuses it. */
export function agentAccessText(key: Pick<ApiKey, "scopes">): string | null {
  const scopes = key.scopes ?? [];
  if (!scopes.includes("read")) return null;
  if (scopes.length === 1) return "An agent with this key can read this project’s data and nothing else.";
  return "The agent’s tools only read this project’s data, but this key can also send data. For an agent, create a key with only the Read scope.";
}
