import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname } from "node:path";
import { formatHookChanges, type HookChange, installHooks, removeHooks } from "../agenthooks.ts";
import { isRecord, readJsonOrNothing, UserError, writeJson, tildify } from "@loadsheet/fleet/io";
import { HOOK_AGENTS, type HookAgent, runHook } from "../hook.ts";
import { applyPlan, applySkillBackups, cloneBeforeAdopt } from "../init/apply.ts";
import { formatPlan, planInit } from "../init/plan.ts";
import { configHasTimer, readConfig, updateConfig } from "../manifest/config.ts";
import {
  canonicalManifestSpec,
  manifestCheckoutRoute,
  sameManifestHere,
  tailnetManifestSpec,
} from "../manifest/locate.ts";
import { paths } from "../paths.ts";
import {
  commandOnPath,
  findOnPath,
  launcherPath,
  selfInstall,
  stableNode,
  timerEnv,
} from "../selfinstall.ts";
import { cliName } from "../name.ts";
import { copyMode, dryRun, emit, json, rest, say, usage, values } from "./args.ts";
import { reportText, syncReport } from "./sync.ts";
import { followLauncherNode, installTimer, pendingInitTimer } from "./timer.ts";

const isHookAgent = (agent: string | undefined): agent is HookAgent =>
  HOOK_AGENTS.some((known) => known === agent);

/** Whether this machine runs the timer: `--timer`, or it was installed before (config.json). */
const timerWanted = () => values.timer === true || configHasTimer();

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
function addHooks(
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

export async function init() {
  if (rest.length > 1) usage("init takes one manifest");
  const copy = copyMode();
  const config = readConfig();
  const named = rest[0] ?? values.manifest;
  // With no manifest, a new machine, or one that took its manifest from the tailnet, asks the tailnet.
  const fromTailnet = named === "tailscale:" || (!named && (!config || config.tailscale === true));
  let given = fromTailnet ? undefined : (named ?? config?.manifest);
  if (fromTailnet) {
    const found = await tailnetManifestSpec();
    if ("spec" in found) given = found.spec;
    else if (named) throw new UserError(found.error);
    else if (config) {
      given = config.manifest;
      say(`${cliName()}: keeping ${given}: ${found.error}`);
    } else
      usage(
        `init needs a manifest: a path, a repository such as owner/repo (its .fleetrc/manifest.json), or <repo>//<file> such as github:org/agents//team.json; with none, it asks the tailnet policy, but ${found.error}`,
      );
  }
  if (!given) throw new UserError("init needs a manifest");
  const pending = paths.initPending();
  const withTimer = pendingInitTimer(pending) || timerWanted();
  const withHooks = !values["no-hooks"];
  const spec = canonicalManifestSpec(given);
  const route = manifestCheckoutRoute(spec);
  const plan = await planInit(spec, {
    offline: values.offline,
    dryRun,
    copy,
    checkout: route.checkout,
  });
  if (dryRun) {
    const launcher = `would install ${tildify(launcherPath())}, the copy new shells, the hooks, the timer and \`fleet\` run (node ${stableNode()})`;
    const hooks = withHooks ? addHooks(undefined) : undefined;
    const timer = withTimer ? await installTimer(plan.timer) : undefined;
    const lines = [
      launcher,
      ...(hooks?.lines ?? ["no session hooks (--no-hooks)"]),
      ...(timer?.lines ?? []),
    ];
    if (json)
      emit({
        ...plan,
        launcher: { path: launcherPath(), node: stableNode() },
        ...(hooks ? { hooks: hooks.changes } : {}),
        ...(timer ? { timer: timer.json } : {}),
      });
    else say(formatPlan(plan), ...lines.map((line) => `  ${line}`));
    return plan.lost.length > 0 ? 1 : 0;
  }
  say(formatPlan(plan, { errors: false }));
  if (plan.lost.length > 0 && !values.force)
    throw new UserError(
      `init would lose ${plan.lost.join(", ")}; add a source for them, or pass --force`,
    );
  mkdirSync(dirname(pending), { recursive: true });
  writeFileSync(pending, withTimer ? "timer\n" : "");
  const applied = await cloneBeforeAdopt(plan);
  route.retain();
  // Naming the manifest the tailnet gave, as `fleet init --timer` does on a host, keeps following it.
  const stillFollowing =
    config?.tailscale === true &&
    (values.offline
      ? plan.manifestSpec === config.manifest
      : await sameManifestHere(plan.manifestSpec, config.manifest));
  applied.push(...applyPlan(plan));
  updateConfig({ tailscale: fromTailnet || stillFollowing || undefined });
  if (fromTailnet)
    applied.push("the manifest is the one the tailnet policy names; each sync asks again");
  say(...applied.map((line) => `  ${line}`));
  // init installs the timer from the manifest next, so the sync need not say it differs.
  const beforeSync = applied.length;
  const report = await syncReport({
    manifest: plan.manifestSpec,
    skipTimerCheck: withTimer,
    copy,
    initBackups: (results) => applySkillBackups(plan, results, applied),
  });
  say(...applied.slice(beforeSync).map((line) => `  ${line}`));
  if (!json) console.log(reportText(report));
  // The copy that new shells, the hooks, the timer and `fleet` run.
  const installed = selfInstall();
  // The log folder of the timer and of syncs the hooks start, which a crontab line appends to too.
  mkdirSync(paths.logs(), { recursive: true });
  const onPath = commandOnPath(installed.launcher);
  say(onPath, ...installed.notes);
  const hooks = withHooks ? addHooks(undefined, installed.node) : undefined;
  if (hooks) say(...hooks.lines);
  const timerResult = withTimer ? await installTimer(plan.timer) : undefined;
  if (timerResult) say(...timerResult.lines);
  // A timer installed before still runs; it must not keep a node that is gone.
  else say(...(await followLauncherNode(installed.node)));
  if (json)
    emit({
      plan,
      applied,
      sync: report,
      installed: { ...installed, onPath },
      ...(hooks ? { hooks: hooks.changes } : {}),
      ...(timerResult ? { timer: timerResult.json } : {}),
    });
  // A machine without systemd can't have a timer; init did its job and said what to use instead.
  const code =
    (report.ok ? 0 : 1) ||
    (hooks?.code ?? 0) ||
    (timerResult?.noSystemd ? 0 : (timerResult?.code ?? 0));
  if (code === 0 && !timerResult?.noSystemd) rmSync(pending, { force: true });
  return code;
}

/** `hook install|remove [agent]`, `hook run <agent>`, which the agents run, and the old `hook prompt`. */
export async function hookCommand(action: string | undefined) {
  if (action === "run" || action === "prompt") {
    const agent = action === "prompt" ? "claude-code" : rest[1];
    if (rest.length !== (action === "prompt" ? 1 : 2) || !isHookAgent(agent))
      usage(
        action === "prompt" ? "hook prompt takes nothing" : "hook run takes claude-code or codex",
      );
    await runHook(agent, action === "prompt");
    return 0;
  }
  if (action !== "install" && action !== "remove")
    return usage("hook takes install, remove, run or prompt");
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
