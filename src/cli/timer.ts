import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { type Report } from "skillrc/sync";
import { isErrno, isRecord, readJsonOrNothing, UserError, tildify } from "skillrc/io";
import { GitError } from "fleethosts/exec";
import { updateConfig } from "../manifest/config.ts";
import { loadManifest } from "../manifest/load.ts";
import { type Manifest } from "../manifest/parse.ts";
import { paths, places } from "../paths.ts";
import { installedCli, selfInstall, stableNode } from "../selfinstall.ts";
import { manifestSpec } from "../run-sync.ts";
import { cliName } from "../name.ts";
import {
  foreignTimer,
  foreignTimerResource,
  formatTimerStatus,
  forgetTimer,
  installTimer as installOsTimer,
  machineTimeZone,
  noSystemdMessage,
  recordTimer,
  removeTimer,
  sameAsInstalled,
  scheduleDrift,
  systemdMissing,
  TIMER_NAME,
  TimerError,
  timerKind,
  syncTimerSpec,
  type TimerStatus,
  timerNode,
  timerStatus,
} from "../timer.ts";
import { messageOf } from "../error-message.ts";
import { gitProblem } from "../cli.ts";
import { dryRun, emit, json, rest, say, usage, usageError, values } from "./args.ts";

/**
 * The manifest's `timer` as it is now: a manifest in a repository is fetched, since a pushed
 * `timer.cron` reaches the cached copy only with the next sync. A dry run fetches into a scratch
 * folder. Without the network, the copy from the last sync is used, and `notes` says so.
 */
async function currentTimerSettings(notes: string[]): Promise<Manifest["timer"]> {
  const spec = manifestSpec(places(), values.manifest, cliName());
  const scratch = dryRun ? mkdtempSync(join(tmpdir(), "fleetrc-timer-")) : undefined;
  try {
    return (await loadManifest(spec, scratch ? { cacheRoot: join(scratch, "manifests") } : {})).root
      .timer;
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    notes.push(
      `could not fetch the manifest (${gitProblem(error)}); using the copy from the last sync`,
    );
    return (await loadManifest(spec, { offline: true })).root.timer;
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

export async function installTimer(settings?: Manifest["timer"]): Promise<{
  code: number;
  lines: string[];
  json: Record<string, unknown>;
  /** The machine has no systemd user manager, so it can't have a timer. */
  noSystemd?: boolean;
}> {
  const notes: string[] = [];
  const timer = settings ?? (await currentTimerSettings(notes));
  const installed = dryRun ? undefined : selfInstall();
  const node = installed?.node ?? stableNode();
  const spec = syncTimerSpec(timer, node, installed?.cli ?? installedCli());
  const lines = [
    ...notes,
    `timer ${TIMER_NAME}: \`${spec.command.join(" ")}\` on "${spec.cron}" (${spec.timeZone === "local" ? `the machine's time zone, now ${machineTimeZone()}` : spec.timeZone})`,
  ];
  if (dryRun) {
    if (systemdMissing()) {
      const error = noSystemdMessage(spec.cron);
      lines.push(`would not install a timer: ${error}`);
      return { code: 1, lines, json: { dryRun: true, ...spec, error }, noSystemd: true };
    }
    const same = sameAsInstalled(spec);
    lines.push(
      same
        ? `${timerKind()}: already installed, unchanged`
        : same === false
          ? `would update the installed timer (${timerKind()})`
          : `would install ${timerKind()}`,
    );
    return { code: 0, lines, json: { dryRun: true, ...spec, ...(same ? { changed: false } : {}) } };
  }
  try {
    const result = await installOsTimer(spec);
    recordTimer(spec, result.files);
    updateConfig({ timer: true });
    lines.push(
      result.changed
        ? `installed ${timerKind(result.platform)}`
        : `${timerKind(result.platform)}: already installed, unchanged`,
      ...result.files.map((file) => `  ${tildify(file)}`),
    );
    if (result.linger === false)
      lines.push(
        `systemd linger is off, so the timer runs only while you are logged in; run \`loginctl enable-linger ${userInfo().username}\``,
      );
    return { code: 0, lines, json: { ...spec, ...result } };
  } catch (error) {
    if (!(error instanceof TimerError)) throw error;
    const message = error.noSystemd ? noSystemdMessage(spec.cron) : error.message;
    lines.push(`the timer was not installed: ${message}`);
    return {
      code: 1,
      lines,
      json: { ...spec, error: message },
      ...(error.noSystemd ? { noSystemd: true } : {}),
    };
  }
}

/**
 * After the launcher changed node (self-install or init under another Node.js), a timer installed
 * earlier would still run the old one, which may be gone: install it again with the new node.
 */
export async function followLauncherNode(node: string): Promise<string[]> {
  const timer = timerNode();
  if (!timer || timer.node === node) return [];
  let settings: Manifest["timer"];
  try {
    settings = (
      await loadManifest(manifestSpec(places(), values.manifest, cliName()), { offline: true })
    ).root.timer;
  } catch (error) {
    return [
      `the timer still runs ${timer.node}, and the manifest to install it again does not load (${messageOf(error).split("\n")[0]}); run \`${cliName()} timer install\``,
    ];
  }
  const result = await installTimer(settings);
  return [`the timer ran ${timer.node}; installing it again with ${node}`, ...result.lines];
}

/** Whether `init --timer` left a note at `path` that its timer is still to be installed. */
export function pendingInitTimer(path: string): boolean {
  try {
    return readFileSync(path, "utf8") === "timer\n";
  } catch (error) {
    if (!isErrno(error, "ENOENT")) throw error;
    return false;
  }
}

/** The OS's view of the timer, or why it could not be read. */
export async function readTimer(): Promise<TimerStatus | TimerError> {
  try {
    return await timerStatus();
  } catch (error) {
    if (error instanceof TimerError) return error;
    throw error;
  }
}

export async function timer(action: string | undefined) {
  if (rest.length > 1) usage("timer takes one of install, remove or status");
  switch (action) {
    case "install": {
      const result = await installTimer();
      if (json) emit(result.json);
      else say(...result.lines);
      return result.code;
    }
    case "status": {
      if (dryRun) usageError("timer status changes nothing, so it has no --dry-run");
      const status = await readTimer();
      if (status instanceof TimerError) throw status;
      const foreign = status.installed ? undefined : await foreignTimerResource();
      if (json) emit(status);
      else
        say(
          `${TIMER_NAME}: ${foreign ? foreignTimer(TIMER_NAME, foreign) : formatTimerStatus(status)}`,
        );
      return status.installed ? 0 : 1;
    }
    case "remove": {
      if (dryRun) {
        const status = await readTimer();
        if (status instanceof TimerError) throw status;
        if (json) emit({ dryRun: true, existed: status.installed });
        else say(status.installed ? `would remove ${TIMER_NAME}` : "no timer installed");
        return 0;
      }
      const removal = await removeTimer();
      const foreign = removal.existed ? undefined : await foreignTimerResource();
      if (foreign) throw new UserError(`nothing removed: ${foreignTimer(TIMER_NAME, foreign)}`);
      forgetTimer();
      updateConfig({ timer: false });
      const pending = paths.initPending();
      if (pendingInitTimer(pending)) writeFileSync(pending, "");
      if (json) emit(removal);
      else if (!removal.existed) say("no timer installed");
      else say(`removed ${TIMER_NAME}`, ...removal.removed.map((file) => `  ${tildify(file)}`));
      return 0;
    }
    default:
      return usage("timer takes install, remove or status");
  }
}

/** A last-run file in the report format version 1, which this fleetrc's syncs write. */
/** The report as it sits on disk: a file from fleetrc 0.1, before files were linked, has no `files`; one without `targets` has none. */
type StoredReport = Omit<Report, "files" | "targets"> & {
  files?: Report["files"];
  targets?: Report["targets"];
};
const isLastRun = (value: unknown): value is StoredReport => isRecord(value) && value.version === 1;

export function lastRun(): Report | undefined {
  const report = readJsonOrNothing(paths.lastRun());
  if (!isLastRun(report)) return undefined;
  return {
    ...report,
    targets: report.targets ?? [],
    files: report.files ?? {
      total: 0,
      links: [],
      added: [],
      updated: [],
      removed: [],
      adopted: [],
      foreign: [],
    },
  };
}

/** The installed timer's schedule, when the manifest now names another; see `scheduleDrift`. */
export async function timerScheduleDrift(): Promise<string | undefined> {
  try {
    const loaded = await loadManifest(manifestSpec(places(), values.manifest, cliName()), {
      offline: true,
    });
    return scheduleDrift(loaded.root.timer);
  } catch {
    // A manifest that does not load is doctor's to report.
    return undefined;
  }
}
