// Where each agent reads the files fleetrc links besides skills (its user-level instruction file,
// its subagents and its commands), and where it keeps the MCP servers and hooks fleetrc merges in
// (entrysync.ts). Each cell is the agent's documented user-level location; a cell the vendor's
// docs do not confirm is left out.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type AgentId, agentLocations } from "@loadsheet/harnesses/locations";
import { native, place } from "./paths.ts";

/** Kinds of single files a source can provide, besides skills. */
export const FILE_KINDS = ["instructions", "subagents", "commands"] as const;
export type FileKind = (typeof FILE_KINDS)[number];

/**
 * Kinds of definition files a source can provide, vendored like files but never linked: their
 * entries are merged into each agent's own config (entrysync.ts). Only the root manifest's
 * sources may set them, since an MCP server or a hook runs a command.
 */
export const DEFINITION_KINDS = ["mcp", "agentHooks"] as const;
export type DefinitionKind = (typeof DEFINITION_KINDS)[number];

/** Every kind of item a source keeps besides skills. */
export const ITEM_KINDS = [...FILE_KINDS, ...DEFINITION_KINDS] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export const isFileKind = (kind: string): kind is FileKind => FILE_KINDS.includes(kind as FileKind);

/** Where an agent keeps its MCP servers: a file and the key that holds them. */
export interface McpCell {
  file: () => string;
  /** `json` also covers a `.jsonc` file the cell picks, which is edited as JSONC. */
  format: "json" | "jsonc" | "toml";
  /** The key path of the servers object, such as `["mcpServers"]`. */
  key: readonly string[];
}

/**
 * How fleetrc gives an agent its hooks:
 * - `plugin`: a plugin folder fleetrc owns (Claude Code);
 * - `file`: a hooks.json whose groups keep their slots, since the agent keys approval by position
 *   (Codex);
 * - `entries`: marked entries under `hooks` in a JSON file the agent shares with the user, each
 *   added, changed or removed alone (Gemini CLI, Cursor);
 * - `files`: one owned file per definition (Grok).
 */
export type AgentHooksCell =
  | { style: "plugin" }
  | { style: "file"; file: () => string }
  | {
      style: "entries";
      file: () => string;
      format: "json" | "jsonc";
      /** Top-level keys a file fleetrc creates starts with. */
      seed?: Record<string, unknown>;
    }
  | { style: "files"; dir: () => string; prefix: string };

export interface AgentKinds {
  /** The agent's config folder, with the overrides the agent and `skills` honor. */
  home: () => string;
  /** The instruction file, relative to `home`. */
  instructions?: string;
  /** The subagents folder, relative to `home`. */
  subagents?: string;
  /** The commands folder, relative to `home`. */
  commands?: string;
  mcp?: McpCell;
  agentHooks?: AgentHooksCell;
}

/** The kinds of file fleetrc links into each agent, by `skills` agent id: the table holds more than fleetrc writes. */
const LINKED: Readonly<Record<string, readonly FileKind[]>> = {
  "claude-code": ["instructions", "subagents", "commands"],
  codex: ["instructions", "subagents"],
  grok: ["instructions", "subagents"],
  "gemini-cli": ["instructions", "subagents", "commands"],
  opencode: ["instructions", "subagents", "commands"],
  cursor: ["subagents"],
  "github-copilot": ["instructions", "subagents"],
};

const locations = (id: AgentId) => agentLocations(id, place());

/** The file of a cell that lists several, as fleetrc picks: the last one that exists, else the first. */
const pickFile = (files: readonly string[]) =>
  native([...files].reverse().find((file) => existsSync(native(file))) ?? files[0]!);

/** `path` relative to the agent's home, as the cells below keep it. */
const underHome = (home: string, path: string) => path.slice(home.length + 1);

function cellsOf(id: AgentId): AgentKinds {
  // The shape of the table's cells does not depend on the machine, so a probe place gives it.
  const probe = agentLocations(id, { home: "/probe", env: {} });
  const linked = LINKED[id]!;
  const kinds: AgentKinds = { home: () => native(locations(id).home) };
  const rel = (path: string | undefined) => (path ? underHome(probe.home, path) : undefined);
  if (linked.includes("instructions") && probe.instructions)
    kinds.instructions = rel(probe.instructions.file);
  if (linked.includes("subagents") && probe.subagents) kinds.subagents = rel(probe.subagents.dir);
  if (linked.includes("commands") && probe.commands) kinds.commands = rel(probe.commands.dir);
  const mcp = probe.mcp;
  if (mcp) {
    kinds.mcp = {
      file: () => pickFile(locations(id).mcp!.files),
      format: mcp.format,
      key: mcp.key,
    };
  }
  const hooks = probe.hooks;
  if (hooks?.style === "plugin") kinds.agentHooks = { style: "plugin" };
  else if (hooks?.style === "file") {
    kinds.agentHooks = {
      style: "file",
      file: () => native((locations(id).hooks as typeof hooks).file),
    };
  } else if (hooks?.style === "entries") {
    kinds.agentHooks = {
      style: "entries",
      file: () => native((locations(id).hooks as typeof hooks).file),
      format: hooks.format,
      ...(hooks.seed ? { seed: hooks.seed as Record<string, unknown> } : {}),
    };
  } else if (hooks?.style === "files") {
    kinds.agentHooks = {
      style: "files",
      dir: () => native((locations(id).hooks as typeof hooks).dir),
      prefix: hooks.prefix,
    };
  }
  return kinds;
}

/**
 * The agents fleetrc links files into, by `skills` agent id, with the paths of the agent locations
 * table of loadsheet's harnesses package, read on each call so an environment
 * variable set later still counts.
 */
export const AGENT_KINDS: Readonly<Record<string, AgentKinds>> = Object.fromEntries(
  Object.keys(LINKED).map((id) => [id, cellsOf(id as AgentId)]),
);

/**
 * The agents a manifest string sends a kind to: an instructions file goes to every agent with one,
 * subagents and commands to Claude Code only, since other agents read other formats.
 */
export function defaultAgents(kind: FileKind): string[] {
  return kind === "instructions" ? agentsWith(kind) : ["claude-code"];
}

/** The agents that read `kind`, in table order. */
export const agentsWith = (kind: FileKind): string[] =>
  Object.keys(AGENT_KINDS).filter((agent) => AGENT_KINDS[agent]![kind] !== undefined);

/**
 * Where `agent` reads `kind`: the instruction file, or the subagents or commands folder. Undefined
 * when the agent has none.
 */
export function kindPath(agent: string, kind: FileKind): string | undefined {
  const cell = Object.hasOwn(AGENT_KINDS, agent) ? AGENT_KINDS[agent]! : undefined;
  const rel = cell?.[kind];
  return cell && rel ? join(cell.home(), rel) : undefined;
}

/** Each kind `agent` reads, with its path, for `fleetrc agents`. */
export function agentKindPaths(agent: string): Partial<Record<FileKind, string>> {
  const out: Partial<Record<FileKind, string>> = {};
  for (const kind of FILE_KINDS) {
    const path = kindPath(agent, kind);
    if (path) out[kind] = path;
  }
  return out;
}
