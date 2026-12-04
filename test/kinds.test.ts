// Where each agent reads an instruction file, subagents and commands, and the manifest keys that
// send files there.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, normalize, resolve, win32 } from "node:path";
import { xdgDir } from "@loadsheet/fleet/io";
import { agentLocations } from "@loadsheet/harnesses/locations";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { agentFolders, agentRows, agentTargets, formerTargets } from "../src/agents.ts";
import {
  AGENT_KINDS,
  AGENT_XDG_CONFIG_HOME,
  agentKindPaths,
  agentsWith,
  currentPlace,
  defaultAgents,
  kindPath,
} from "../src/kinds.ts";
import { parseManifest } from "../src/manifest/parse.ts";
import { timerEnv } from "../src/selfinstall.ts";

const OVERRIDES = [
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "GROK_HOME",
  "GEMINI_CLI_HOME",
  "COPILOT_HOME",
  "XDG_CONFIG_HOME",
  AGENT_XDG_CONFIG_HOME,
];
const saved = Object.fromEntries(OVERRIDES.map((name) => [name, process.env[name]]));
afterEach(() => {
  for (const name of OVERRIDES)
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
});
const clear = () => {
  for (const name of OVERRIDES) delete process.env[name];
};

describe("kindPath", () => {
  it("names each agent's documented user-level paths", () => {
    clear();
    const home = homedir();
    expect(kindPath("claude-code", "instructions")).toBe(join(home, ".claude", "CLAUDE.md"));
    expect(kindPath("claude-code", "subagents")).toBe(join(home, ".claude", "agents"));
    expect(kindPath("claude-code", "commands")).toBe(join(home, ".claude", "commands"));
    expect(kindPath("codex", "instructions")).toBe(join(home, ".codex", "AGENTS.md"));
    expect(kindPath("grok", "instructions")).toBe(join(home, ".grok", "AGENTS.md"));
    expect(kindPath("gemini-cli", "instructions")).toBe(join(home, ".gemini", "GEMINI.md"));
    expect(kindPath("gemini-cli", "commands")).toBe(join(home, ".gemini", "commands"));
    expect(kindPath("opencode", "instructions")).toBe(
      join(home, ".config", "opencode", "AGENTS.md"),
    );
    expect(kindPath("github-copilot", "instructions")).toBe(
      join(home, ".copilot", "copilot-instructions.md"),
    );
    expect(kindPath("cursor", "subagents")).toBe(join(home, ".cursor", "agents"));
    expect(kindPath("github-copilot", "subagents")).toBe(join(home, ".copilot", "agents"));
  });

  it("follows each agent's home override", () => {
    process.env.CLAUDE_CONFIG_DIR = "/x/claude";
    process.env.CODEX_HOME = "/x/codex";
    process.env.GROK_HOME = "/x/grok";
    process.env.GEMINI_CLI_HOME = "relative/gemini";
    process.env.COPILOT_HOME = "/x/copilot";
    process.env.XDG_CONFIG_HOME = "/x/config";
    expect(kindPath("claude-code", "instructions")).toBe(join(resolve("/x/claude"), "CLAUDE.md"));
    expect(kindPath("codex", "subagents")).toBe(join(resolve("/x/codex"), "agents"));
    expect(kindPath("grok", "subagents")).toBe(join(resolve("/x/grok"), "agents"));
    const gemini = resolve("relative/gemini/.gemini");
    expect(kindPath("gemini-cli", "instructions")).toBe(join(gemini, "GEMINI.md"));
    expect(AGENT_KINDS["gemini-cli"]!.mcp?.file()).toBe(join(gemini, "settings.json"));
    expect(kindPath("github-copilot", "instructions")).toBe(
      join(resolve("/x/copilot"), "copilot-instructions.md"),
    );
    expect(kindPath("opencode", "commands")).toBe(
      join(resolve("/x/config"), "opencode", "commands"),
    );
  });

  it("keeps agents with relocated skills separate from Codex's shared target", async () => {
    clear();
    process.env.GEMINI_CLI_HOME = "relative/gemini";
    process.env.COPILOT_HOME = "~/custom-copilot";
    expect(await agentTargets(["codex", "gemini-cli", "github-copilot"])).toEqual(
      expect.arrayContaining([
        { dir: join(homedir(), ".agents", "skills"), agents: ["codex"] },
        { dir: resolve("relative/gemini/.gemini/skills"), agents: ["gemini-cli"] },
        { dir: join(homedir(), "custom-copilot", "skills"), agents: ["github-copilot"] },
      ]),
    );
  });

  it.each([String.raw`\\nas\profiles\copilot`, "//nas/profiles/copilot"])(
    "keeps the Windows share in the Copilot writer path for %s",
    (home) => {
      const expected = String.raw`\\nas\profiles\copilot\copilot-instructions.md`;
      const row = agentLocations("github-copilot", {
        home: "C:/Users/jo",
        env: { COPILOT_HOME: home },
      });
      expect(win32.normalize(row.instructions!.file)).toBe(expected);
      if (process.platform === "win32") {
        process.env.COPILOT_HOME = home;
        expect(kindPath("github-copilot", "instructions")).toBe(expected);
      }
    },
  );

  it("has no path for a kind an agent does not read, or for an unknown agent", () => {
    expect(kindPath("cursor", "commands")).toBeUndefined();
    expect(kindPath("codex", "commands")).toBeUndefined();
    expect(kindPath("toString", "instructions")).toBeUndefined();
    clear();
    expect(agentKindPaths("cursor")).toEqual({ subagents: join(homedir(), ".cursor", "agents") });
  });
});

describe("which agents get a kind", () => {
  it("sends instructions to every agent with an instruction file, subagents and commands to Claude Code", () => {
    expect(agentsWith("instructions")).toEqual([
      "claude-code",
      "codex",
      "grok",
      "gemini-cli",
      "opencode",
      "github-copilot",
    ]);
    expect(agentsWith("subagents")).toEqual([
      "claude-code",
      "codex",
      "grok",
      "gemini-cli",
      "opencode",
      "cursor",
      "github-copilot",
    ]);
    expect(agentsWith("commands")).toEqual(["claude-code", "gemini-cli", "opencode"]);
    expect(defaultAgents("instructions")).toEqual(agentsWith("instructions"));
    expect(defaultAgents("subagents")).toEqual(["claude-code"]);
    expect(defaultAgents("commands")).toEqual(["claude-code"]);
  });
});

describe("manifest keys", () => {
  const source = (extra: object) =>
    parseManifest("m.json", { sources: [{ id: "mine", local: "/tmp/mine", ...extra }] })
      .sources[0]!;

  it("maps a string to the kind's default agents", () => {
    const parsed = source({
      instructions: "AGENTS.md",
      subagents: "agents/*.md",
      commands: "commands/**/*.md",
    });
    expect(parsed.files).toEqual({
      instructions: Object.fromEntries(agentsWith("instructions").map((a) => [a, "AGENTS.md"])),
      subagents: { "claude-code": "agents/*.md" },
      commands: { "claude-code": "commands/**/*.md" },
    });
  });

  it("takes an object of globs by agent", () => {
    const parsed = source({
      subagents: { "claude-code": "claude/*.md", opencode: "opencode/*.md" },
    });
    expect(parsed.files).toEqual({
      subagents: { "claude-code": "claude/*.md", opencode: "opencode/*.md" },
    });
    expect(source({}).files).toBeUndefined();
  });

  it("refuses an agent that does not read the kind, an unknown id and an empty object", () => {
    expect(() => source({ commands: { codex: "x.md" } })).toThrow(
      /sources\[0\]\.commands\.codex.*names an agent fleetrc links no commands into; commands go to claude-code, gemini-cli, opencode/,
    );
    expect(() => source({ instructions: { "claude-cod": "x.md" } })).toThrow(
      /is not an agent id \(did you mean "claude-code"\?\)/,
    );
    expect(() => source({ subagents: {} })).toThrow(/must be a glob or an object of globs/);
    expect(() => source({ instructions: 3 })).toThrow(/must be a glob or an object of globs/);
  });

  it("is only for git, npm and local sources", () => {
    expect(() =>
      parseManifest("m.json", {
        sources: [{ id: "site", index: "https://example.com", instructions: "AGENTS.md" }],
      }),
    ).toThrow(/instructions.*git, npm and local/);
  });
});
describe("rulings of the agent locations table", () => {
  it("moves Gemini CLI's home with GEMINI_CLI_HOME, as Gemini CLI does", () => {
    clear();
    process.env.GEMINI_CLI_HOME = "/x/gemini";
    expect(kindPath("gemini-cli", "instructions")).toBe(
      join(resolve("/x/gemini"), ".gemini", "GEMINI.md"),
    );
    expect(kindPath("gemini-cli", "commands")).toBe(
      join(resolve("/x/gemini"), ".gemini", "commands"),
    );
    expect(AGENT_KINDS["gemini-cli"]!.mcp!.file()).toBe(
      join(resolve("/x/gemini"), ".gemini", "settings.json"),
    );
    const hooks = AGENT_KINDS["gemini-cli"]!.agentHooks;
    expect(hooks?.style === "entries" && hooks.file()).toBe(
      join(resolve("/x/gemini"), ".gemini", "settings.json"),
    );
  });

  it("resolves Claude and Grok overrides from home and OpenCode's from cwd", () => {
    clear();
    process.env.CLAUDE_CONFIG_DIR = "~/claude-here";
    process.env.GROK_HOME = "rel/grok";
    process.env.XDG_CONFIG_HOME = "cfg";
    const home = homedir();
    const cwd = process.cwd();
    expect(kindPath("claude-code", "instructions")).toBe(join(home, "claude-here", "CLAUDE.md"));
    expect(AGENT_KINDS["claude-code"]!.mcp!.file()).toBe(join(home, "claude-here", ".claude.json"));
    expect(kindPath("grok", "subagents")).toBe(join(home, "rel", "grok", "agents"));
    expect(kindPath("opencode", "commands")).toBe(join(cwd, "cfg", "opencode", "commands"));
  });

  it("links skills for the Copilot CLI into $COPILOT_HOME/skills, and not ~/.agents/skills, when it is set", async () => {
    clear();
    const home = homedir();
    const shared = join(home, ".agents", "skills");
    expect(await agentTargets(["github-copilot", "codex"])).toEqual([
      { dir: shared, agents: ["codex", "github-copilot"] },
    ]);
    const copilotHome = resolve("/x/copilot");
    process.env.COPILOT_HOME = copilotHome;
    const targets = await agentTargets(["github-copilot", "codex"]);
    const custom = join(copilotHome, "skills");
    expect(targets.find((t) => t.agents.includes("github-copilot"))?.dir).toBe(custom);
    expect(targets.find((t) => t.agents.includes("codex"))?.dir).toBe(shared);
    expect(formerTargets(targets)).not.toContain(custom);
    expect(formerTargets(await agentTargets(["codex"]))).toContain(custom);
  });

  it("keeps Gemini's custom skills separate even when Codex is selected", async () => {
    clear();
    process.env.GEMINI_CLI_HOME = "gemini-profile";
    const dir = join(process.cwd(), "gemini-profile", ".gemini", "skills");
    expect(await agentTargets(["gemini-cli"])).toEqual([{ dir, agents: ["gemini-cli"] }]);
    const targets = await agentTargets(["codex", "gemini-cli"]);
    expect(targets).toContainEqual({ dir, agents: ["gemini-cli"] });
    expect(formerTargets(targets)).not.toContain(dir);
    expect(formerTargets(await agentTargets(["codex"]))).toContain(dir);
  });

  it("uses the same resolved skills and config homes for Claude and Grok", async () => {
    clear();
    process.env.CLAUDE_CONFIG_DIR = "~/claude-profile";
    process.env.GROK_HOME = "grok-profile";
    const targets = await agentTargets(["claude-code", "grok"]);
    expect(targets).toContainEqual({
      dir: join(homedir(), "claude-profile", "skills"),
      agents: ["claude-code"],
    });
    expect(targets).toContainEqual({
      dir: join(homedir(), "grok-profile", "skills"),
      agents: ["grok"],
    });
  });

  it("detects custom-only Gemini and Copilot homes and discovers their skill aliases", async () => {
    clear();
    const root = mkdtempSync(join(tmpdir(), "fleetrc-agent-homes-"));
    try {
      process.env.GEMINI_CLI_HOME = join(root, "gemini");
      process.env.COPILOT_HOME = join(root, "copilot");
      const gemini = join(process.env.GEMINI_CLI_HOME, ".gemini", "skills");
      const copilot = join(process.env.COPILOT_HOME, "skills");
      mkdirSync(gemini, { recursive: true });
      mkdirSync(process.env.COPILOT_HOME);
      symlinkSync(gemini, copilot, process.platform === "win32" ? "junction" : "dir");
      expect(agentFolders().get(copilot)).toBe(gemini);
      expect(await agentTargets("all")).toContainEqual({
        dir: gemini,
        agents: expect.arrayContaining(["gemini-cli", "github-copilot"]),
        aliases: [copilot],
      });
      const rows = await agentRows("all");
      expect(rows.find(({ id }) => id === "gemini-cli")).toMatchObject({
        detected: true,
        dir: gemini,
        linkedInto: gemini,
      });
      expect(rows.find(({ id }) => id === "github-copilot")).toMatchObject({
        detected: true,
        dir: copilot,
        linkedInto: gemini,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("saves the same agent homes for background sync from a different directory", () => {
    clear();
    process.env.CODEX_HOME = "codex-profile";
    process.env.GEMINI_CLI_HOME = "gemini-profile";
    process.env.XDG_CONFIG_HOME = "relative-config";
    const foreground = currentPlace();
    const env = timerEnv(undefined, process.execPath);
    const background = currentPlace(env, join(foreground.cwd, "state"));
    for (const id of ["codex", "gemini-cli", "opencode"] as const) {
      expect(normalize(agentLocations(id, background).home)).toBe(
        normalize(agentLocations(id, foreground).home),
      );
    }
    expect(env).not.toHaveProperty("XDG_CONFIG_HOME");
    expect(env[AGENT_XDG_CONFIG_HOME]).toBe(join(foreground.cwd, "relative-config"));
    expect(xdgDir("XDG_CONFIG_HOME")).toBeUndefined();
  });

  it("only saves configured cwd-relative overrides", () => {
    clear();
    const env = timerEnv(undefined, process.execPath);
    expect(env).not.toHaveProperty("CODEX_HOME");
    expect(env).not.toHaveProperty("GEMINI_CLI_HOME");
    process.env.GEMINI_CLI_HOME = "gemini-profile";
    expect(timerEnv(undefined, process.execPath)).not.toHaveProperty("CODEX_HOME");
  });
});
