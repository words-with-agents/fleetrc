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
  if (req.url?.startsWith("/locked/")) {
    res.writeHead(401, { "www-authenticate": 'Bearer realm="mcp"' }).end();
    return;
  }
  if (req.url?.startsWith("/down/")) {
    res.writeHead(500).end("boom");
    return;
  }
  if (req.url === "/sse") {
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      res.write(": ready\r\n\r\nevent: endpoint\r\ndata: /messages?sessionId=fixture\r\n\r\n");
      return;
    }
    res.writeHead(405, { allow: "GET" }).end();
    return;
  }
  if (req.url === "/sse-401" || req.url === "/sse-403") {
    const status = req.url === "/sse-401" ? 401 : 403;
    res.writeHead(req.method === "GET" ? status : 405).end();
    return;
  }
  if (req.url === "/wrong-path") {
    res.writeHead(req.method === "GET" ? 200 : 405, { "content-type": "text/event-stream" });
    res.end("event: message\ndata: Not an MCP endpoint\n\n");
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
                inputSchema: {
                  type: "object",
                  properties: {
                    [req.url === "/client-rules" ? "full name" : "q"]: { type: "string" },
                  },
                },
                annotations: { readOnlyHint: true },
              },
            ],
          };
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
});
await new Promise<void>((done, fail) => {
  server.once("error", fail);
  server.listen(0, "127.0.0.1", done);
});
const address = server.address();
const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
afterAll(() => new Promise<void>((done) => server.close(() => done())));

const defaultServers = {
  good: { url: `${base}/mcp?token=good-secret` },
  locked: { url: `${base}/locked/auth-secret` },
  down: { url: `${base}/down/error-secret` },
  vars: { url: "${MCP_HOST}/variable-secret" },
  local: { command: "npx", args: ["-y", "local-mcp"] },
};

async function setup(agents = ["claude-code"], servers: Record<string, unknown> = defaultServers) {
  const m = machine({ scheduler: "empty" });
  const defs = join(m.root, "defs");
  writeFiles(defs, {
    ...skills("skills/", "tool"),
    "mcp.json": `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`,
  });
  const manifest = m.manifest({
    agents,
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
    expect(hits).toContain("POST /mcp?token=good-secret");
    expect(JSON.stringify(mcp)).not.toContain("-secret");
    expect((await m.run("doctor", "--mcp")).stdout).not.toContain("-secret");
  });

  it("skips legacy SSE configured in Claude Code and Gemini without connecting", async () => {
    const m = await setup(["claude-code", "gemini-cli"], {
      events: { type: "sse", url: `${base}/sse` },
    });
    hits.length = 0;
    const mcp = (await checks(m, "--mcp")).filter((check) => check.name.startsWith("mcp "));
    expect(mcp).toEqual([
      expect.objectContaining({
        name: "mcp events",
        ok: true,
        skipped: true,
        detail: expect.stringContaining("legacy SSE (claude-code, gemini-cli)"),
      }),
    ]);
    expect(hits).toEqual([]);
  });

  it("distinguishes Cursor legacy SSE from Streamable HTTP and a broken endpoint", async () => {
    const m = await setup(["cursor"], {
      events: { type: "sse", url: `${base}/sse` },
      good: { type: "http", url: `${base}/mcp` },
      wrong: { type: "http", url: `${base}/wrong-path` },
    });
    hits.length = 0;
    const all = await checks(m, "--mcp");
    expect(all.find((check) => check.name === "mcp events")).toMatchObject({
      ok: true,
      skipped: true,
      detail: expect.stringContaining("legacy SSE (cursor)"),
    });
    expect(all.find((check) => check.name === "mcp good")).toMatchObject({
      ok: true,
      detail: expect.stringContaining("1 tool"),
    });
    expect(all.find((check) => check.name === "mcp wrong")).toMatchObject({
      ok: false,
      detail: expect.stringContaining("HTTP 405"),
    });
    expect(hits.filter((hit) => hit.includes("/sse") || hit.includes("/messages"))).toEqual([
      "POST /sse",
      "GET /sse",
    ]);
    expect(hits).not.toContain("GET /mcp");
  });

  it.each([401, 403])("warns on HTTP %i from the Cursor SSE fallback", async (status) => {
    const path = `/sse-${status}`;
    const m = await setup(["cursor"], { locked: { type: "sse", url: `${base}${path}` } });
    hits.length = 0;
    const check = (await checks(m, "--mcp")).find((item) => item.name === "mcp locked");
    expect(check).toMatchObject({
      ok: true,
      warn: true,
      detail: expect.stringContaining(`asks for sign-in (HTTP ${status})`),
    });
    expect(hits).toEqual([`POST ${path}`, `GET ${path}`]);
  });

  it.each([
    ["codex", true],
    ["opencode", true],
    ["claude-code", false],
  ] as const)("checks only compatibility rules that apply to %s", async (agent, ok) => {
    const m = await setup([agent], { rules: { url: `${base}/client-rules` } });
    const check = (await checks(m, "--mcp")).find((item) => item.name === "mcp rules");
    expect(check).toMatchObject({ ok });
    expect(check?.detail).toContain(ok ? "1 tool, no findings" : "failing in Claude Code");
  });

  it("opens no connection without the flag", async () => {
    const m = await setup();
    hits.length = 0;
    const all = await checks(m);
    expect(all.some((check) => check.name.startsWith("mcp "))).toBe(false);
    expect(hits).toEqual([]);
  });
});
