// `fleetrc doctor --mcp`: connects to each remote MCP server sync wrote into an agent's config and
// checks its `tools/list` with is-mcp-ok. doctor.ts imports this only for that flag, so no other
// command loads it.
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { checkMcpToolList, fetchMcpToolList, McpFetchError } from "is-mcp-ok";
import { isRecord, readConfigFile, valueAt } from "skillrc/io";
import { parse as parseToml } from "smol-toml";
import type { Check } from "./doctor.ts";
import { skillList } from "./list.ts";
import { messageOf } from "./error-message.ts";

/** One server and the agents whose config carries it. */
interface Remote {
  server: string;
  url: string;
  agents: string[];
}

/** The `url` (or Gemini's `httpUrl`) of the server `key` names in `file`, or undefined. */
function urlIn(file: string, key: string): string | undefined {
  let root: Record<string, unknown> | undefined;
  if (extname(file) === ".toml") {
    try {
      root = parseToml(readFileSync(file, "utf8"));
    } catch {
      return undefined;
    }
  } else root = readConfigFile(file).root;
  const entry = valueAt(root, key.split("."));
  if (!isRecord(entry)) return undefined;
  const url = entry.httpUrl ?? entry.url;
  return typeof url === "string" ? url : undefined;
}

/** The remote servers in `mcp/*` entries, one per server and URL. A local server has no url. */
function remotes(): Remote[] {
  const found = new Map<string, Remote>();
  for (const { id, file, key } of skillList().entries) {
    const [kind, agent, ...name] = id.split("/");
    if (kind !== "mcp") continue;
    const server = name.join("/");
    // The key is `<table>.<server>`, and the table name has no dot.
    const url = urlIn(file, `${key.slice(0, key.length - server.length - 1)}.${server}`);
    if (!url) continue;
    const seen = found.get(`${server} ${url}`);
    if (seen) seen.agents.push(agent!);
    else found.set(`${server} ${url}`, { server, url, agents: [agent!] });
  }
  return [...found.values()];
}

async function checkRemote({ server, url, agents }: Remote): Promise<Check> {
  const name = `mcp ${server}`;
  // A reference such as ${VAR} is resolved by the agent, which this does not know.
  if (/\$|\{env:/.test(url))
    return { name, ok: true, skipped: true, detail: `${url} has a variable; not checked` };
  let list;
  try {
    list = await fetchMcpToolList(url, { timeout: 15_000, deadline: 30_000 });
  } catch (error) {
    // The config's headers are references this does not resolve, so a sign-in wall is not a fault.
    if (error instanceof McpFetchError && (error.status === 401 || error.status === 403))
      return {
        name,
        ok: true,
        warn: true,
        detail: `${url} asks for sign-in (HTTP ${error.status}), so its tools were not checked`,
      };
    return { name, ok: false, detail: `${url}: ${messageOf(error)}` };
  }
  const found = checkMcpToolList(list, { url, serverName: server });
  const errors = found.filter((item) => item.severity === "error");
  const warns = found.filter((item) => item.severity === "warn");
  const shown = [...errors, ...warns].map((item) => item.brief);
  const tools = `${list.tools.length} tool${list.tools.length === 1 ? "" : "s"}`;
  const where = `${url} (${agents.join(", ")})`;
  if (shown.length === 0) return { name, ok: true, detail: `${where}: ${tools}, no findings` };
  return {
    name,
    ok: errors.length === 0,
    ...(errors.length === 0 ? { warn: true } : {}),
    detail: `${where}: ${tools}; ${shown.join("; ")}`,
  };
}

/** One check per remote MCP server sync wrote. Empty when it wrote none. */
export const mcpChecks = (): Promise<Check[]> => Promise.all(remotes().map(checkRemote));
