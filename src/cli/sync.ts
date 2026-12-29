import { existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { type Report } from "skillrc/sync";
import { LockHeldError } from "skillrc/io";
import { ManifestError } from "../errors.ts";
import { readConfig, updateConfig } from "../manifest/config.ts";
import { DEFAULT_MANIFEST } from "../manifest/locate.ts";
import { cliName } from "../name.ts";
import { formatReport } from "../report-format.ts";
import { syncManifest, type SyncOptions } from "../run-sync.ts";
import { argv, dryRun, emit, json, usageError, values } from "./args.ts";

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
  if (!argv.length && !readConfig()) throw new ManifestError(setupHint(process.cwd()));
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

function setupHint(cwd: string): string {
  const command = cliName() === "fleetrc" ? "npx fleetrc" : cliName();
  for (let folder = cwd; ; folder = dirname(folder)) {
    if (existsSync(join(folder, DEFAULT_MANIFEST))) {
      const path = relative(cwd, folder).split(sep).join("/") || ".";
      const preview = `${command} init ${path} --dry-run`;
      return `found ${join(path, DEFAULT_MANIFEST)}. Run \`${preview}\` to preview setup.`;
    }
    if (folder === dirname(folder) || existsSync(join(folder, ".git"))) break;
  }
  return `no manifest configured. Run \`${command} init OWNER/REPO --dry-run\` with your manifest repository.`;
}
