import { describeTrigger, installedHooks } from "../agenthooks.ts";
import { loadState } from "skillrc/sync";
import { ExpectedTimerError } from "../errors.ts";
import { readConfig } from "../manifest/config.ts";
import type { LoadedManifest } from "../manifest/locate.ts";
import type { Manifest } from "../manifest/parse.ts";
import { places } from "../paths.ts";
import { formatReport } from "../report-format.ts";
import { installedSchedule, lastRun, scheduleDrift } from "../schedule-state.ts";
import { staleSessions } from "../sessions.ts";
import { cliName } from "../name.ts";
import { emit, json, say } from "./args.ts";

/**
 * The root manifest, and with it the whole plan when there are fork lines to print: those need the
 * extended sources, which status otherwise leaves unread. Undefined when it does not load, since
 * status still tells the rest.
 */
async function readManifest(
  spec: string,
  printsForks: boolean,
): Promise<{ root: Manifest; plan?: LoadedManifest } | undefined> {
  const { loadManifest, loadRootManifest } = await import("../manifest/load.ts");
  try {
    if (!printsForks) {
      const root = await loadRootManifest(spec, { offline: true });
      if (json || Object.keys(root.forks).length === 0) return { root };
    }
    const plan = await loadManifest(spec, { offline: true });
    return { root: plan.root, plan };
  } catch {
    // `doctor` says why the manifest does not load.
    return undefined;
  }
}

export async function status() {
  const report = lastRun();
  const state = loadState(places());
  const config = readConfig();
  const hooks = installedHooks();
  // The OS is asked only on a machine that has the timer.
  const withTimer = config?.timer === true;
  const hasTimerRecord = installedSchedule() !== undefined;
  const needsManifest = config?.manifest !== undefined && (!json || hasTimerRecord);

  const printsForks =
    !json &&
    (Object.keys(state.forks ?? {}).length > 0 || Object.keys(state.conflicts ?? {}).length > 0);

  const [stale, timerState, manifest] = await Promise.all([
    staleSessions(state),
    withTimer ? import("./timer.ts").then(({ readTimer }) => readTimer()) : undefined,
    needsManifest ? readManifest(config.manifest, printsForks) : undefined,
  ]);
  const drift = manifest && hasTimerRecord ? scheduleDrift(manifest.root.timer) : undefined;
  if (json) {
    emit({
      manifest: config?.manifest,
      lastRun: report,
      lastChange: state.lastChange,
      files: Object.keys(state.links ?? {}).length,
      entries: Object.keys(state.entries ?? {}).length,
      forks: state.forks ?? {},
      staleSessions: stale,
      trigger: {
        hooks: hooks.map((hook) => hook.agent),
        timer: withTimer,
      },
      timer:
        timerState === undefined
          ? { installed: false }
          : timerState instanceof ExpectedTimerError
            ? { error: timerState.message }
            : timerState,
      ...(drift ? { timerSchedule: drift } : {}),
    });
    return 0;
  }
  say(
    `manifest: ${config?.manifest ?? `none; run \`${cliName()} init <manifest>\``}${config?.tailscale ? " (from the tailnet policy)" : ""}`,
  );
  if (!report) say("no sync has run on this machine yet");
  else
    say(`last run: ${report.finishedAt}${report.ok ? "" : " (with errors)"}`, formatReport(report));
  if (printsForks || manifest?.plan) {
    const { conflictLines, forkLines } = await import("skillrc/sync");
    for (const line of [
      ...forkLines(places(), state, manifest?.plan),
      ...conflictLines(places(), state),
    ])
      say(line);
  }
  say(`syncs start from: ${describeTrigger(hooks, withTimer)}`);
  if (timerState !== undefined) {
    const { formatTimerStatus, missingTimer } = await import("../timer.ts");
    say(
      `timer: ${
        timerState instanceof ExpectedTimerError
          ? timerState.noSystemd
            ? timerState.message.split("\n")[0]
            : `unknown (${timerState.message.split("\n")[0]})`
          : timerState.installed
            ? formatTimerStatus(timerState)
            : await missingTimer(timerState)
      }`,
    );
  }
  if (drift) say(`timer: ${drift}`);
  for (const proc of stale)
    say(
      `restart: ${proc.agent} (pid ${proc.pid}) started ${proc.startedAt.toISOString()}, before the last skill change at ${state.lastChange}`,
    );
  return 0;
}
