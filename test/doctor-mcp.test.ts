// `doctor --mcp` connects to each remote MCP server sync wrote into an agent's config: a healthy
// one passes, one behind a sign-in wall warns, a dead one fails, and a local server, or a url with
// a ${VAR}, is not checked. Without the flag, doctor opens no connection.
import { createServer } from "node:http";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { machine, skills, writeFiles } from "./fixture.ts";

interface Check {
  name: string;
  ok: boolean;
  warn?: boolean;
  skipped?: boolean;
  detail: string;
}

const hits: string[] = [];
const server = createServer((req, res) => {
  hits.push(`${req.method} ${req.url}`);
  if (req.url === "/locked") {
    res.writeHead(401, { "www-authenticate": 'Bearer realm="mcp"' }).end();
    return;
  }
  if (req.url === "/down") {
    res.writeHead(500).end("boom");
    return;
  }
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    if (req.method === "DELETE" || !body) return void res.writeHead(204).end();
    const message = JSON.parse(body) as { id?: number; method: string };
    if (message.id === undefined) return void res.writeHead(202).end();
    const result =
      message.method === "initialize"
        ? {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "fixture", version: "1.0.0" },
          }
        : {
            tools: [
              {
                name: "search",
                description: "Search the fixture docs. Use when the user asks about them.",
                inputSchema: { type: "object", properties: { q: { type: "string" } } },
                annotations: { readOnlyHint: true },
              },
            ],
          };
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const address = server.address();
const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
afterAll(() => new Promise<void>((done) => server.close(() => done())));

async function setup() {
  const m = machine({ scheduler: "empty" });
  const defs = join(m.root, "defs");
  const servers = {
    good: { url: `${base}/mcp` },
    locked: { url: `${base}/locked` },
    down: { url: `${base}/down` },
    vars: { url: "${MCP_HOST}/mcp" },
    local: { command: "npx", args: ["-y", "local-mcp"] },
  };
  writeFiles(defs, {
    ...skills("skills/", "tool"),
    "mcp.json": `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`,
  });
  const manifest = m.manifest({
    agents: ["claude-code"],
    sources: [{ id: "defs", local: defs, skills: "skills/*", mcp: "mcp.json" }],
  });
  await m.json("init", manifest, "--no-hooks");
  return m;
}

const checks = async (m: Awaited<ReturnType<typeof setup>>, ...flags: string[]) =>
  JSON.parse((await m.run("doctor", "--json", ...flags)).stdout) as Check[];

describe("doctor --mcp", () => {
  it("checks each remote server, and says why it did not check the others", async () => {
    const m = await setup();
    hits.length = 0;
    const mcp = (await checks(m, "--mcp")).filter((check) => check.name.startsWith("mcp "));
    expect(mcp.map((check) => check.name).sort()).toEqual([
      "mcp down",
      "mcp good",
      "mcp locked",
      "mcp vars",
    ]);
    const by = (name: string) => mcp.find((check) => check.name === `mcp ${name}`)!;
    expect(by("good")).toMatchObject({ ok: true });
    expect(by("good").detail).toContain("1 tool");
    expect(by("locked")).toMatchObject({ ok: true, warn: true });
    expect(by("locked").detail).toContain("HTTP 401");
    expect(by("down")).toMatchObject({ ok: false });
    expect(by("vars")).toMatchObject({ ok: true, skipped: true });
    expect(hits.some((hit) => hit.startsWith("POST /mcp"))).toBe(true);
  });

  it("opens no connection without the flag", async () => {
    const m = await setup();
    hits.length = 0;
    const all = await checks(m);
    expect(all.some((check) => check.name.startsWith("mcp "))).toBe(false);
    expect(hits).toEqual([]);
  });
});
