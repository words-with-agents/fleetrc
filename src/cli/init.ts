import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { UserError, tildify } from "skillrc/io";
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
import { commandOnPath, launcherPath, selfInstall, stableNode } from "../selfinstall.ts";
import { cliName } from "../name.ts";
import { dryRun, emit, json, rest, say, usage, values } from "./args.ts";
import { addHooks } from "./hook.ts";
import { copyMode, reportText, syncReport } from "./sync.ts";
import { followLauncherNode, installTimer, pendingInitTimer } from "./timer.ts";

/** Whether this machine runs the timer: `--timer`, or it was installed before (config.json). */
const timerWanted = () => values.timer === true || configHasTimer();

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
