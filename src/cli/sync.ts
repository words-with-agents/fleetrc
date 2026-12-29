import { existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { type Report } from "skillrc/sync";
import { LockHeldError } from "skillrc/io";
import { readConfig, updateConfig } from "../manifest/config.ts";
import { DEFAULT_MANIFEST } from "../manifest/locate.ts";
import { formatReport } from "../report-format.ts";
import { syncManifest, type SyncOptions } from "../run-sync.ts";
import { dryRun, emit, json, say, usageError, values } from "./args.ts";

/** --copy and --no-copy for this run, else the choice config.json remembers. */
export function copyMode(): boolean {
  if (values.copy && values["no-copy"]) usageError("--copy and --no-copy contradict each other");
  if (values.copy) return true;
  if (values["no-copy"]) return false;
  try {
    return readConfig()?.copy ?? false;
  } catch {
    // An unreadable config has no saved preference to apply.
    return false;
  }
}

/** The sync report as the timer's log gets it: the first line starts with the time of the run. */
export function reportText(report: Report): string {
  const text = formatReport(report);
  return process.env.FLEETRC_TIMER ? `${report.finishedAt} ${text}` : text;
}

export async function syncReport({
  copy = copyMode(),
  ...options
}: {
  copy?: boolean;
  only?: string;
  apply?: string;
  skipTimerCheck?: boolean;
  manifest?: string;
  initBackups?: SyncOptions["initBackups"];
} = {}): Promise<Report> {
  const report = await syncManifest({
    manifest: values.manifest,
    ...options,
    offline: values.offline,
    dryRun,
    copy,
  });
  // Remembered, so the timer's next run copies too (or links again).
  if (!dryRun && (values.copy || values["no-copy"])) updateConfig({ copy });
  return report;
}

export async function runSync(options: { only?: string; apply?: string } = {}) {
  let report: Report;
  try {
    report = await syncReport(options);
  } catch (error) {
    // The timer comes back on its next run, so meeting a manual sync is no failure for its unit.
    if (!(error instanceof LockHeldError) || !process.env.FLEETRC_TIMER) throw error;
    console.log(`${new Date().toISOString()} skipped: another sync is running (pid ${error.pid})`);
    return 0;
  }
  if (json) emit(report);
  else console.log(reportText(report));
  return report.ok ? 0 : 1;
}

/** Bare fleetrc offers setup or previews the configured sync without fetching. */
export async function previewSync(): Promise<number> {
  const configured = readConfig();
  if (configured) {
    const report = await syncManifest({
      manifest: configured.manifest,
      copy: configured.copy ?? false,
      dryRun: true,
      offline: true,
      skipTimerCheck: true,
    });
    say("Dry run of the configured fleet", reportText(report));
    if (report.ok) say("Run npx fleetrc sync to apply the changes.");
    else say("Run npx fleetrc sync --dry-run to retry with remote sources.");
    return report.ok ? 0 : 1;
  }

  const cwd = process.cwd();
  for (let folder = cwd; ; folder = dirname(folder)) {
    if (existsSync(join(folder, DEFAULT_MANIFEST))) {
      const path = relative(cwd, folder).split(sep).join("/") || ".";
      say(
        `Found ${join(path, DEFAULT_MANIFEST)}. Run npx fleetrc init ${path} --dry-run to preview setup.`,
      );
      return 1;
    }
    if (folder === dirname(folder) || existsSync(join(folder, ".git"))) break;
  }
  say(
    "No fleetrc manifest configured. Run npx fleetrc init OWNER/REPO --dry-run with your manifest repository.",
  );
  return 1;
}
