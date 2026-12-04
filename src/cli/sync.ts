import { type Report } from "@loadsheet/fleet/sync";
import { LockHeldError } from "@loadsheet/fleet/io";
import { updateConfig } from "../manifest/config.ts";
import { formatReport } from "../report-format.ts";
import { syncManifest, type SyncOptions } from "../run-sync.ts";
import { copyMode, dryRun, emit, json, values } from "./args.ts";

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
