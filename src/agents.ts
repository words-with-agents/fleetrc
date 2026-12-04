import { lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { agentLocations, isAgentId } from "@loadsheet/harnesses/locations";
import {
  type AgentInfo,
  type AgentTarget,
  detectAgents,
  type FileKind,
  getSupportedAgents,
} from "skillrc/sync";
import { agentKindPaths, currentPlace } from "./kinds.ts";
import type { Manifest } from "./manifest/parse.ts";

export type { AgentTarget };

/** The folder every universal agent reads, and Codex's own. */
const sharedSkillsDir = () => resolve(join(homedir(), ".agents", "skills"));

/** A universal agent that also reads ~/.agents/skills, so linking its own folder too shows each skill twice. */
const skillLocations = (agent: AgentInfo) =>
  isAgentId(agent.id) ? agentLocations(agent.id, currentPlace()).skills : undefined;

const skillDir = (agent: AgentInfo) => {
  const here = currentPlace();
  if (agent.id === "opencode" && here.env.XDG_CONFIG_HOME?.trim())
    return resolve(agentLocations("opencode", here).home, "skills");
  const dir = skillLocations(agent)?.dir ?? agent.globalSkillsDir;
  return dir ? resolve(dir) : undefined;
};

const readsSharedDir = (agent: AgentInfo, shared: string) => {
  const locations =
    agent.id === "opencode" && currentPlace().env.XDG_CONFIG_HOME?.trim()
      ? undefined
      : skillLocations(agent);
  if (locations) return locations.also?.some((dir) => resolve(dir) === shared);
  return agent.universal && !__SKILLS_OWN_GLOBAL_FOLDER__.includes(agent.id);
};

/**
 * Every supported agent's skills folder where it reads it now, and where it would without the
 * variables that move it: an agent moved off its default may have had fleetrc's links there.
 */
function knownSkillsDirs(agents = getSupportedAgents()): Set<string> {
  const dirs = new Set<string>();
  for (const agent of agents) {
    const dir = skillDir(agent);
    if (dir) dirs.add(dir);
    if (agent.globalSkillsDir) dirs.add(resolve(agent.globalSkillsDir));
    if (isAgentId(agent.id)) {
      const defaults = agentLocations(agent.id, { home: homedir(), env: {} });
      if (defaults.skills) dirs.add(resolve(defaults.skills.dir));
      if (agent.id === "opencode") dirs.add(resolve(defaults.home, "skills"));
    }
  }
  return dirs;
}

/** Variables that move an agent's home which `skills` does not read, so it can't detect it there. */
const UNSEEN_HOMES: Readonly<Record<string, string>> = {
  "gemini-cli": "GEMINI_CLI_HOME",
  "github-copilot": "COPILOT_HOME",
  opencode: "XDG_CONFIG_HOME",
  pi: "PI_CODING_AGENT_DIR",
};

/** The agents `skills` detects in this home, and those whose moved home exists. */
async function detectedAgents(supported: readonly AgentInfo[]): Promise<AgentInfo[]> {
  const { agents } = await detectAgents({ cwd: homedir(), config: { telemetry: false } });
  const detected = new Set(agents.map((agent) => agent.id));
  return supported.filter((agent) => {
    if (detected.has(agent.id)) return true;
    const here = currentPlace();
    // doctor-disable-next-line typescript/boundaries/no-inherited-key-lookup -- the key comes from a closed set of this table's own names
    const key = UNSEEN_HOMES[agent.id];
    if (!key || !here.env[key]?.trim() || !isAgentId(agent.id)) return false;
    const home = agentLocations(agent.id, here).home;
    try {
      return statSync(resolve(home)).isDirectory();
    } catch {
      return false;
    }
  });
}

/**
 * The global skills folders of the manifest's agents, one entry per folder. `all` means every
 * agent detected on this machine. Codex reads `~/.agents/skills` (its folder in `skills`)
 * and the deprecated `~/.codex/skills`; fleetrc only writes the first.
 *
 * When ~/.agents/skills is a target, a universal agent (Gemini CLI, OpenCode, Copilot, Cursor, …)
 * reads its skills there and its own folder is left out, as `npx skills add -g` does: Gemini CLI
 * warns about a conflict for each skill it finds in both.
 */
export async function agentTargets(agents: Manifest["agents"]): Promise<AgentTarget[]> {
  const supported = getSupportedAgents();
  return targetsFor(
    agents === "all"
      ? await detectedAgents(supported)
      : // parseManifest has checked every id against this list.
        supported.filter((agent) => agents.includes(agent.id)),
  );
}

function targetsFor(chosen: readonly AgentInfo[]): AgentTarget[] {
  const shared = sharedSkillsDir();
  const sharing = chosen.some((agent) => skillDir(agent) === shared);
  const byDir = new Map<string, AgentTarget>();
  const folders = agentFolders();
  for (const agent of chosen) {
    const own = skillDir(agent);
    if (!own) continue;
    const named = sharing && readsSharedDir(agent, shared) ? shared : own;
    // A folder that links to another agent folder is that folder: link into it once.
    const dir = folders.get(named) ?? named;
    const target = byDir.get(dir) ?? { dir, agents: [] };
    target.agents.push(agent.id);
    if (dir !== named && !target.aliases?.includes(named))
      target.aliases = [...(target.aliases ?? []), named];
    byDir.set(dir, target);
  }
  return [...byDir.values()].sort((a, b) => (a.dir < b.dir ? -1 : 1));
}

const realKey = (path: string): string | undefined => {
  try {
    const real = realpathSync.native(path);
    return process.platform === "win32" ? real.toLowerCase() : real;
  } catch {
    return undefined;
  }
};

const isLink = (path: string) => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

/**
 * Agent folders (every supported agent's, and Codex's old one) that are links to another agent
 * folder, mapped to that folder as fleetrc names it. `~/.codex/skills -> ~/.agents/skills` or
 * `~/.claude/skills -> ~/.agents/skills` make two agents read one folder; a link to a folder no
 * agent owns (a dotfiles repository) is not in the map.
 * @internal Exported for the tests.
 */
export function agentFolders(): Map<string, string> {
  const all = new Set([sharedSkillsDir(), resolve(codexLegacyDir()), ...knownSkillsDirs()]);
  const realFolders = new Map<string, string>();
  for (const dir of all) {
    if (isLink(dir)) continue;
    const key = realKey(dir);
    if (key && !realFolders.has(key)) realFolders.set(key, dir);
  }
  const aliases = new Map<string, string>();
  for (const dir of all) {
    if (!isLink(dir)) continue;
    const key = realKey(dir);
    const folder = key ? realFolders.get(key) : undefined;
    if (folder) aliases.set(dir, folder);
  }
  return aliases;
}

/** The agent folder `dir` links to, when it is a link to another agent folder. */
export const aliasOf = (dir: string): string | undefined => agentFolders().get(resolve(dir));

/**
 * Global skills folders of supported agents that are not targets now. fleetrc may have linked
 * skills there before (an agent that left the manifest, or a universal agent's own folder before
 * ~/.agents/skills replaced it), so sync removes the links it recorded there.
 */
export function formerTargets(targets: readonly AgentTarget[]): string[] {
  const current = new Set(targets.map((target) => target.dir));
  return [...knownSkillsDirs()].filter((dir) => !current.has(dir)).sort();
}

/**
 * For each folder an agent may have read its skills from before, the targets it reads them from
 * now. That includes the shared folder for an agent that reads it besides its own: its skills
 * were there while an agent that owns the shared folder was selected.
 */
export function skillReplacementDirs(targets: readonly AgentTarget[]): Map<string, Set<string>> {
  const supported = getSupportedAgents();
  const shared = sharedSkillsDir();
  const folders = agentFolders();
  const replacements = new Map<string, Set<string>>();
  for (const target of targets) {
    const agents = supported.filter((agent) => target.agents.includes(agent.id));
    const before = knownSkillsDirs(agents);
    if (agents.some((agent) => readsSharedDir(agent, shared))) before.add(shared);
    for (const named of before) {
      // The skills went into the folder a link leads to, as `targetsFor` writes them.
      const dir = folders.get(named) ?? named;
      if (dir === target.dir) continue;
      const dirs = replacements.get(dir) ?? new Set<string>();
      dirs.add(target.dir);
      replacements.set(dir, dirs);
    }
  }
  return replacements;
}

/**
 * Codex's deprecated folder, which fleetrc empties during `init` instead of writing to. Kept: Codex
 * still reads it, and earlier fleetrc versions and `codex` itself left skills in it on users' machines.
 */
export const codexLegacyDir = () =>
  resolve(agentLocations("codex", currentPlace()).skills!.also![0]!);

export interface AgentRow {
  id: string;
  name: string;
  /** Global skills folder, or undefined when the agent has none. */
  dir?: string;
  /** Its folder is in this home, so `"agents": "all"` includes it. */
  detected: boolean;
  /** The folder fleetrc links its skills into under the manifest's `agents`, when it does. */
  linkedInto?: string;
  /** Where fleetrc links each kind of file it gives this agent: instructions, subagents, commands. */
  kinds?: Partial<Record<FileKind, string>>;
}

/** Every agent id `skills` knows, for `fleetrc agents`. `agents` is the manifest's choice, when there is one. */
export async function agentRows(agents?: Manifest["agents"]): Promise<AgentRow[]> {
  const supported = getSupportedAgents();
  const found = await detectedAgents(supported);
  const detected = new Set(found.map((agent) => agent.id));
  const targets = targetsFor(
    agents === "all" ? found : agents ? supported.filter((agent) => agents.includes(agent.id)) : [],
  );
  return supported.map((agent) => ({
    id: agent.id,
    name: agent.name,
    ...(() => {
      const dir = skillDir(agent);
      return dir ? { dir } : {};
    })(),
    detected: detected.has(agent.id),
    ...(() => {
      const target = targets.find((candidate) => candidate.agents.includes(agent.id));
      return target ? { linkedInto: target.dir } : {};
    })(),
    ...(() => {
      const kinds = agentKindPaths(agent.id);
      return Object.keys(kinds).length > 0 ? { kinds } : {};
    })(),
  }));
}
