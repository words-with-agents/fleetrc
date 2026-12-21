import { describeTrigger, installedHooks } from "../agenthooks.ts";
import { loadState } from "skillrc/sync";
import { ExpectedTimerError } from "../errors.ts";
import { readConfig } from "../manifest/config.ts";
import { places } from "../paths.ts";
import { formatReport } from "../report-format.ts";
import { installedSchedule, lastRun, scheduleDrift } from "../schedule-state.ts";
import { staleSessions } from "../sessions.ts";
import { cliName } from "../name.ts";
import { emit, json, say } from "./args.ts";

export async function status() {
  const report = lastRun();
  const state = loadState(places());
  const config = readConfig();
  const hooks = installedHooks();
  // The OS is asked only on a machine that has the timer.
  const withTimer = config?.timer === true;
  const hasTimerRecord = installedSchedule() !== undefined;
  const needsManifest = config?.manifest !== undefined && (!json || hasTimerRecord);

  const [stale, timerState, loaded] = await Promise.all([
    staleSessions(state),
    withTimer ? import("./timer.ts").then(({ readTimer }) => readTimer()) : undefined,
    needsManifest
      ? import("../manifest/load.ts").then(({ loadManifest }) =>
          loadManifest(config.manifest, { offline: true }).catch(() => undefined),
        )
      : undefined,
  ]);
  const drift = loaded && hasTimerRecord ? scheduleDrift(loaded.root.timer) : undefined;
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
  if (
    Object.keys(state.forks ?? {}).length > 0 ||
    Object.keys(loaded?.root.forks ?? {}).length > 0 ||
    Object.keys(state.conflicts ?? {}).length > 0
  ) {
    const { conflictLines, forkLines } = await import("skillrc/sync");
    for (const line of [...forkLines(places(), state, loaded), ...conflictLines(places(), state)])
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
