import { delimiter, dirname } from "node:path";
import { formatHookChanges, type HookChange, installHooks, removeHooks } from "../agenthooks.ts";
import { isRecord, readJsonOrNothing, writeJson } from "skillrc/io";
import { HOOK_AGENTS, type HookAgent, runHook } from "../hook.ts";
import { paths } from "../paths.ts";
import { findOnPath, selfInstall, timerEnv } from "../selfinstall.ts";
import { cliName } from "../name.ts";
import { dryRun, emit, json, rest, say, usage } from "./args.ts";

const isHookAgent = (agent: string | undefined): agent is HookAgent =>
  HOOK_AGENTS.some((known) => known === agent);

/** Saves the environment a sync started by a session hook runs with: the timer's, from this shell. */
function saveHookEnv(node: string) {
  writeJson(paths.hookEnv(), timerEnv(findOnPath("git"), node));
}

/**
 * After self-install moved the launcher to another node, the saved hook environment follows it:
 * the new node's folder goes on its PATH right before the old one's, which stays, since it often
 * holds git and other tools too (/usr/bin, /opt/homebrew/bin). Nothing else changes. `fleet
 * upgrade` runs self-install over a bare ssh shell, whose environment is not the user's.
 */
export function moveHookEnvNode(old: string | undefined, node: string) {
  const saved = readJsonOrNothing(paths.hookEnv());
  if (!isRecord(saved) || typeof saved.PATH !== "string") return;
  const from = old === undefined ? undefined : dirname(old);
  const to = dirname(node);
  const dirs = saved.PATH.split(delimiter).filter((dir) => dir !== to);
  const at = from === undefined ? -1 : dirs.indexOf(from);
  dirs.splice(Math.max(at, 0), 0, to);
  const PATH = [...new Set(dirs)].join(delimiter);
  if (PATH !== saved.PATH) writeJson(paths.hookEnv(), { ...saved, PATH });
}

/** Installs the session hooks, after the launcher they run; init and `hook install`. */
export function addHooks(
  agents: readonly HookAgent[] | undefined,
  node?: string,
): { lines: string[]; changes: HookChange[]; code: number } {
  const nodePath = dryRun ? undefined : (node ?? selfInstall().node);
  if (nodePath) saveHookEnv(nodePath);
  const changes = installHooks(agents, { dryRun, ...(nodePath ? { node: nodePath } : {}) });
  const lines = formatHookChanges(changes, "install", dryRun);
  if (changes.every((change) => change.skipped))
    lines.push(
      `no Claude Code or Codex here, so no session hook starts a sync; install one of them and run \`${cliName()} hook install\`, or on a machine where no agent runs, \`${cliName()} timer install\``,
    );
  return { lines, changes, code: changes.some((change) => change.error) ? 1 : 0 };
}

/** `hook install|remove [agent]` and `hook run <agent>`, which the agents run. */
export async function hookCommand(action: string | undefined) {
  if (action === "run") {
    const agent = rest[1];
    if (rest.length !== 2 || !isHookAgent(agent)) usage("hook run takes claude-code or codex");
    await runHook(agent);
    return 0;
  }
  if (action !== "install" && action !== "remove")
    return usage("hook takes install, remove or run");
  if (rest.length > 2) usage(`hook ${action} takes at most one agent`);
  const named = rest[1];
  if (named !== undefined && !isHookAgent(named))
    usage(`hook ${action} takes claude-code or codex, not "${named}"`);
  const agents = named === undefined ? undefined : [named];
  if (action === "install") {
    const result = addHooks(agents);
    if (json) emit(result.changes);
    else say(...result.lines);
    return result.code;
  }
  const changes = removeHooks(agents, { dryRun });
  if (json) emit(changes);
  else say(...formatHookChanges(changes, "remove", dryRun));
  return changes.some((change) => change.error) ? 1 : 0;
}
