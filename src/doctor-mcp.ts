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
  parseMcpEndpoint,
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

function configRoot(
  file: string,
  cache: Map<string, Record<string, unknown> | undefined>,
): Record<string, unknown> | undefined {
  if (cache.has(file)) return cache.get(file);
  let root: Record<string, unknown> | undefined;
  if (extname(file) === ".toml") {
    try {
      root = parseToml(readFileSync(file, "utf8"));
    } catch {
      // An unreadable or invalid agent config has no endpoint we can probe.
      root = undefined;
    }
  } else root = readConfigFile(file).root;
  cache.set(file, root);
  return root;
}

function endpointIn(
  file: string,
  path: string[],
  agent: string,
  cache: Map<string, Record<string, unknown> | undefined>,
) {
  const root = configRoot(file, cache);
  const entry = valueAt(root, path);
  if (!isRecord(entry)) return undefined;
  const url = entry.httpUrl ?? entry.url;
  if (typeof url !== "string" || !url) return undefined;
  return { url, sse: entry.type === "sse" || (agent === "gemini-cli" && entry.httpUrl == null) };
}

/** The remote servers in `mcp/*` entries, one per server and URL. A local server has no url. */
function remotes(): Remote[] {
  const found = new Map<string, Remote>();
  const configs = new Map<string, Record<string, unknown> | undefined>();
  for (const { id, file, key } of skillList().entries) {
    const [kind, agent, ...name] = id.split("/");
    if (kind !== "mcp" || !agent || name.length === 0) continue;
    const server = name.join("/");
    // Split the table path without splitting dots in the server name itself.
    const table = key.slice(0, key.length - server.length - 1).split(".");
    const endpoint = endpointIn(file, [...table, server], agent, configs);
    if (!endpoint) continue;
    const { url, sse } = endpoint;
    const endpointKey = JSON.stringify([server, url]);
    const remote = found.get(endpointKey) ?? { server, url, agents: [], sseAgents: [] };
    (sse ? remote.sseAgents : remote.agents).push(agent);
    found.set(endpointKey, remote);
  }
  return [...found.values()];
}

async function startsWithSseEndpoint(body: ReadableStream<Uint8Array>): Promise<boolean> {
  const decoder = new TextDecoder();
  let remaining = 8_192;
  let line = "";
  let event = "";
  let hasData = false;
  let skipLf = false;
  for await (const chunk of body) {
    const text = decoder.decode(chunk.subarray(0, remaining), { stream: true });
    for (const char of text) {
      const ignore = skipLf && char === "\n";
      skipLf = char === "\r";
      if (ignore) continue;
      if (char !== "\r" && char !== "\n") {
        line += char;
        continue;
      }
      if (!line) {
        if (hasData) return event === "endpoint";
        event = "";
      } else if (line === "event" || line.startsWith("event:")) {
        event = line.slice(6).replace(/^ /, "");
      } else if (line.startsWith("data:") && line.slice(5).trim()) {
        hasData = true;
      }
      line = "";
    }
    remaining -= chunk.byteLength;
    if (remaining <= 0) break;
  }
  return false;
}

/** Recognize the legacy handshake without sending anything to the advertised session URL. */
async function probeLegacySse(url: string): Promise<"legacy" | 401 | 403 | undefined> {
  const endpoint = parseMcpEndpoint(url);
  if (!endpoint) return;
  try {
    const response = await fetch(endpoint, {
      headers: { accept: "text/event-stream" },
      redirect: "manual",
      signal: AbortSignal.timeout(3_000),
    });
    const mime = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (response.ok && mime === "text/event-stream" && response.body) {
      return (await startsWithSseEndpoint(response.body)) ? "legacy" : undefined;
    }
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) return response.status;
  } catch {
    // An inconclusive handshake must not hide the original Streamable HTTP failure.
  }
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
  // Only Cursor leaves the transport ambiguous. A failure after initialize is not a fallback cue.
  let initialStatus: number | undefined;
  const cursorOnly = agents.every((agent) => agent === "cursor");
  let list;
  try {
    list = await fetchMcpToolList(url, {
      timeout: 15_000,
      deadline: 30_000,
      ...(cursorOnly && {
        fetch: async (input, init) => {
          const response = await fetch(input, init);
          initialStatus ??= response.status;
          return response;
        },
      }),
    });
  } catch (error) {
    let status = error instanceof McpFetchError ? error.status : undefined;
    if (
      error instanceof McpFetchError &&
      (initialStatus === 400 || initialStatus === 404 || initialStatus === 405)
    ) {
      const fallback = await probeLegacySse(url);
      if (fallback === "legacy")
        return report({ ok: true, skipped: true, detail: "legacy SSE (cursor) not checked" });
      status = fallback ?? status;
    }
    // The config's headers are references this does not resolve, so a sign-in wall is not a fault.
    if (status === 401 || status === 403)
      return report({
        ok: true,
        warn: true,
        detail: `asks for sign-in (HTTP ${status}), so its tools were not checked`,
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
