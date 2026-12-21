import { join } from "node:path";
import { isRecord, readJsonOrNothing } from "skillrc/io";
import type { Report } from "skillrc/sync";
import { paths, stateDir } from "./paths.ts";

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** A last-run file in the report format version 1, which this fleetrc's syncs write. */
const isLastRun = (value: unknown): value is Report =>
  isRecord(value) &&
  value.version === 1 &&
  typeof value.finishedAt === "string" &&
  typeof value.ok === "boolean" &&
  isRecord(value.files) &&
  isStringList(value.warnings) &&
  isStringList(value.errors) &&
  Array.isArray(value.targets) &&
  value.targets.every((target: unknown) => isRecord(target) && isStringList(target.warnings));

export function lastRun(): Report | undefined {
  const report = readJsonOrNothing(paths.lastRun());
  return isLastRun(report) ? report : undefined;
}

/** The schedule of the timer fleetrc installed last, from its record. */
export function installedSchedule(): { cron: string; timeZone: string } | undefined {
  const raw = readJsonOrNothing(join(stateDir(), "timer.json"));
  if (!isRecord(raw) || !isRecord(raw.spec)) return undefined;
  const { cron, timeZone } = raw.spec;
  return typeof cron === "string" && typeof timeZone === "string" ? { cron, timeZone } : undefined;
}

/**
 * What to say when the manifest's `timer` differs from the schedule the installed timer runs on, or
 * undefined when they agree or no timer was installed.
 */
export function scheduleDrift(timer: { cron: string; timeZone?: string }): string | undefined {
  const installed = installedSchedule();
  const want = { cron: timer.cron, timeZone: timer.timeZone ?? "local" };
  if (!installed || (installed.cron === want.cron && installed.timeZone === want.timeZone))
    return undefined;
  const zone = (spec: { timeZone: string }) =>
    spec.timeZone === "local" ? "" : ` (${spec.timeZone})`;
  return `the manifest's timer is now "${want.cron}"${zone(want)}, but the installed timer runs on "${installed.cron}"${zone(installed)}; run \`fleetrc timer install\` to apply it`;
}
