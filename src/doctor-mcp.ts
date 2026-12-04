// `fleetrc doctor --mcp`: connects to each remote MCP server sync wrote into an agent's config and
// checks its `tools/list` with is-mcp-ok. doctor.ts imports this only for that flag, so no other
// command loads it.
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import {
  checkMcpToolList,
  fetchMcpToolList,
  mcpClientRules,
  mcpEndpointLabel,
  McpFetchError,
  type McpClient,
} from "is-mcp-ok";
import { isRecord, readConfigFile, valueAt } from "skillrc/io";
import { parse as parseToml } from "smol-toml";
import type { Check } from "./doctor.ts";
import { skillList } from "./list.ts";

const supportedClients = new Set<string>(mcpClientRules.map((rule) => rule.client));

/** One server and the agents whose config carries it. */
interface Remote {
  server: string;
  url: string;
  agents: string[];
  sseAgents: string[];
}

function endpointIn(file: string, path: string[], agent: string) {
  let root: Record<string, unknown> | undefined;
  if (extname(file) === ".toml") {
    try {
      root = parseToml(readFileSync(file, "utf8"));
    } catch {
      // An unreadable or invalid agent config has no endpoint we can probe.
      return undefined;
    }
  } else root = readConfigFile(file).root;
  const entry = valueAt(root, path);
  if (!isRecord(entry)) return undefined;
  const url = entry.httpUrl ?? entry.url;
  if (typeof url !== "string" || !url) return undefined;
  return { url, sse: entry.type === "sse" || (agent === "gemini-cli" && entry.httpUrl == null) };
}

/** The remote servers in `mcp/*` entries, one per server and URL. A local server has no url. */
function remotes(): Remote[] {
  const found = new Map<string, Remote>();
  for (const { id, file, key } of skillList().entries) {
    const [kind, agent, ...name] = id.split("/");
    if (kind !== "mcp" || !agent || name.length === 0) continue;
    const server = name.join("/");
    // Split the table path without splitting dots in the server name itself.
    const table = key.slice(0, key.length - server.length - 1).split(".");
    const endpoint = endpointIn(file, [...table, server], agent);
    if (!endpoint) continue;
    const { url, sse } = endpoint;
    const endpointKey = JSON.stringify([server, url]);
    const remote = found.get(endpointKey) ?? { server, url, agents: [], sseAgents: [] };
    (sse ? remote.sseAgents : remote.agents).push(agent);
    found.set(endpointKey, remote);
  }
  return [...found.values()];
}

async function checkRemote({ server, url, agents, sseAgents }: Remote): Promise<Check> {
  const name = `mcp ${server}`;
  const label = mcpEndpointLabel(url);
  const sse = sseAgents.length ? `legacy SSE (${sseAgents.join(", ")}) not checked` : "";
  if (agents.length === 0) return { name, ok: true, skipped: true, detail: `${label}: ${sse}` };
  const report = (check: Omit<Check, "name">): Check => ({
    ...check,
    name,
    detail: `${label} (${agents.join(", ")}): ${check.detail}${sse ? `; ${sse}` : ""}`,
  });
  // A reference such as ${VAR} is resolved by the agent, which this does not know.
  if (/\$|\{env:/.test(url))
    return report({ ok: true, skipped: true, detail: "URL has a variable; not checked" });
  let list;
  try {
    list = await fetchMcpToolList(url, { timeout: 15_000, deadline: 30_000 });
  } catch (error) {
    // The config's headers are references this does not resolve, so a sign-in wall is not a fault.
    if (error instanceof McpFetchError && (error.status === 401 || error.status === 403))
      return report({
        ok: true,
        warn: true,
        detail: `asks for sign-in (HTTP ${error.status}), so its tools were not checked`,
      });
    return report({
      ok: false,
      detail: error instanceof McpFetchError ? error.message : "MCP probe failed",
    });
  }
  const clients = agents.filter((agent): agent is McpClient => supportedClients.has(agent));
  const found = checkMcpToolList(list, { serverName: server, clients });
  const errors = found.filter((item) => item.severity === "error");
  const warns = found.filter((item) => item.severity === "warn");
  const shown = [...errors, ...warns].map((item) => item.brief);
  const tools = `${list.tools.length} tool${list.tools.length === 1 ? "" : "s"}`;
  if (shown.length === 0) return report({ ok: true, detail: `${tools}, no findings` });
  return report({
    ok: errors.length === 0,
    ...(errors.length === 0 ? { warn: true } : {}),
    detail: `${tools}; ${shown.join("; ")}`,
  });
}

/** One check per remote MCP server sync wrote. Empty when it wrote none. */
export const mcpChecks = (): Promise<Check[]> => Promise.all(remotes().map(checkRemote));
