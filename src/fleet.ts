import {
  type FleetTarget,
  isTag,
  notInFleet as notInHosts,
  resolveHosts,
  shCommand,
  sshRoute,
  sshRun,
} from "fleethosts";
import { isRecord, writeJson } from "skillrc/io";
import { cacheRun, readCache, markBehind, summarize } from "./fleet-report.ts";
import type { CachedRun, HostResult } from "./fleet-report.ts";
import { HOST_NOTES, NOTE, isHostNote, remoteScript } from "./fleet-script.ts";
import type { FleetAction, InitSetup } from "./fleet-script.ts";
import { paths, places } from "./paths.ts";

type FleetInvocation = {
  action: FleetAction;
  version: string;
  dryRun?: boolean;
  setup?: InitSetup;
  remoteCommand?: string;
};

const sshRemoteCommand = (
  action: FleetAction,
  version: string,
  dryRun: boolean,
  setup?: InitSetup,
) => shCommand(places(), remoteScript(action, version, { dryRun, setup }));

/**
 * fleetrc's `resolveHosts`: each host is checked with the command `action` runs there, and against
 * the Tailscale peers fleet.json remembers.
 */
export function resolveFleet(
  entries: readonly string[],
  addresses?: (name: string) => Promise<string[]>,
  timeoutMs = 30_000,
  { action, version, dryRun = false, setup, remoteCommand }: FleetInvocation = {
    action: "status",
    version: "0.0.0",
  },
  coveredByTags?: Set<string>,
) {
  return resolveHosts(places(), entries, {
    remoteCommand: remoteCommand ?? sshRemoteCommand(action, version, dryRun, setup),
    // Only a named host can be one of a remembered peer's destinations.
    cached: entries.some((entry) => !isTag(entry)) ? readCache() : {},
    addresses,
    timeoutMs,
    retryRoutes: action === "init",
    dryRun,
    coveredByTags,
  });
}

/** fleetrc's `notInFleet` from hosts, with the command `invocation` runs and fleet.json's peers. */
export function notInFleet(
  entries: readonly string[],
  wanted: readonly string[],
  timeoutMs = 30_000,
  { action, version, dryRun = false, setup }: FleetInvocation = {
    action: "status",
    version: "0.0.0",
  },
): Promise<string[]> {
  return notInHosts(places(), entries, wanted, {
    remoteCommand: sshRemoteCommand(action, version, dryRun, setup),
    cached: readCache(),
    timeoutMs,
  });
}

async function runOnHost(
  host: string,
  action: FleetAction,
  remoteCommand: string,
  timeoutMs: number,
  requireTimer = false,
) {
  const tried = await sshRun(places(), host, remoteCommand, timeoutMs);
  if ("error" in tried) return { error: tried.error, reached: false, checked: false };
  const { run } = tried;
  const answered = new RegExp(`^${NOTE} answered\r?$`, "m").test(run.stderr);
  const told = (what: "was" | "now") =>
    run.stderr.match(new RegExp(`^${NOTE} ${what} (\\d+\\.\\d+\\.\\d+[\\w.+-]*)\r?$`, "m"))?.[1];
  const was = told("was");
  const now = told("now");
  // `fleet init`: the host had this manifest and only synced, or has another one.
  const already = new RegExp(`^${NOTE} already\r?$`, "m").test(run.stderr);
  const has = run.stderr.match(new RegExp(`^${NOTE} has (.*?)\r?$`, "m"))?.[1];
  const stderr = run.stderr.replace(new RegExp(`^${NOTE} .*\r?\n?`, "gm"), "");
  if (run.timedOut) {
    const after = `${Math.round(timeoutMs / 1000)} s`;
    if (!answered) return { error: `no answer within ${after}`, reached: false };
    const tail =
      action === "status"
        ? "but sent no report"
        : action === "init" && !already
          ? "but setup did not finish before SSH disconnected and may still be running"
          : "but its run did not finish, so it was stopped";
    return {
      error: `timed out after ${after} (the host answered, ${tail})`,
      reached: true,
      was,
      now,
    };
  }
  const note = run.stdout.match(new RegExp(`^${NOTE} ([\\w-]+)$`, "m"))?.[1];
  if (note !== undefined && isHostNote(note)) return { note, has };
  // sync --json prints the report last, and exits 1 when a source failed; status prints the file.
  // init --json prints its sync's report under "sync", or {"ok": false, "error"} when it stopped.
  const setUp = action === "init" && !already;
  const report = parseReport(run.stdout, setUp, requireTimer);
  if (report !== undefined && "error" in report) return { error: report.error, reached: true };
  // init exits nonzero when its sync, the hooks or the timer failed: the host is not set up.
  if (report !== undefined && setUp && run.code !== 0)
    return {
      report: report.report,
      error: initFailure(report.report, run.code, stderr),
      reached: true,
    };
  if (report !== undefined && report.timerError !== undefined)
    return { report: report.report, error: report.timerError, reached: true };
  if (report !== undefined) return { report: report.report, was, now, already };
  if (run.code !== 0)
    return {
      error: (stderr || run.stdout).trim().split("\n").slice(-3).join(" ") || `exit ${run.code}`,
      reached: answered,
      was,
      now,
    };
  return {
    error: "the host answered with something that is not a fleetrc report",
    reached: true,
  };
}

/** Why an init that printed its report and exited `code` did not set the host up. */
function initFailure(report: unknown, code: number | null, stderr: string): string {
  const why = summarize(report)?.ok === false ? ["its first sync had errors"] : [];
  if (why.length === 0) {
    const said = stderr.trim().split("\n").slice(-2).join(" ");
    if (said) why.push(said);
  }
  return `fleetrc init exited ${code ?? "on a signal"}${why.length > 0 ? ` (${why.join("; ")})` : ""}, so the host is not set up`;
}

/**
 * The fleetrc report a host printed, or undefined when its output holds none. From `init`, the
 * report of the sync it ran, or the error it stopped with.
 */
function parseReport(
  stdout: string,
  init = false,
  requireTimer = false,
): { report: unknown; timerError?: string } | { error: string } | undefined {
  const text = stdout.trim();
  const start = text.indexOf("{");
  if (start < 0) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start));
  } catch {
    return undefined;
  }
  if (init && isRecord(raw)) {
    if (raw.ok === false && typeof raw.error === "string") return { error: raw.error };
    if (!summarize(raw.sync)) return undefined;
    const timer = isRecord(raw.timer) ? raw.timer : undefined;
    const timerError =
      typeof timer?.error === "string"
        ? `fleetrc init did not install the timer: ${timer.error}`
        : requireTimer && !timer
          ? "fleetrc init did not report installing the requested timer"
          : undefined;
    return { report: raw.sync, timerError };
  }
  return summarize(raw) ? { report: raw } : undefined;
}

/** What `fleet` runs every host with. */
interface FleetRun {
  action: FleetAction;
  version: string;
  timeoutMs: number;
  dryRun: boolean;
  setup: InitSetup | undefined;
  cache: Record<string, CachedRun>;
  remoteCommand: string;
  requireTimer: boolean | undefined;
}

/** Runs the action on one host, retrying an init that found this same manifest under another spec. */
async function fleetHost(
  target: string | FleetTarget,
  { action, version, timeoutMs, dryRun, setup, cache, remoteCommand, requireTimer }: FleetRun,
): Promise<HostResult> {
  const {
    host,
    via,
    offline,
    error,
    cacheKey = host,
    endpoint,
    initRetryRoute,
    refreshPeer,
  } = typeof target === "string" ? { host: target } : target;
  const lastRun = cache[cacheKey]?.run;
  const from = via ? { via } : {};
  // A tag Tailscale could not expand.
  if (error !== undefined)
    return { host, ...from, reachable: false, checked: false, error, behind: [] };
  if (offline)
    return {
      host,
      ...from,
      reachable: false,
      checked: true,
      lastRun,
      error: "offline in Tailscale",
      behind: [],
    };
  let verifiedRefresh = refreshPeer;
  let answer = await runOnHost(host, action, remoteCommand, timeoutMs, requireTimer);
  if (
    "note" in answer &&
    answer.note === "other-manifest" &&
    setup &&
    answer.has &&
    setup.same(answer.has)
  ) {
    const retryCommand = sshRemoteCommand("init", version, false, {
      ...setup,
      expectedConfig: answer.has,
    });
    if (initRetryRoute || refreshPeer) {
      const { endpoint: retryEndpoint, route: retryRoute } = await sshRoute(
        places(),
        host,
        retryCommand,
        timeoutMs,
        Math.min(750, timeoutMs),
      );
      if (initRetryRoute && (!retryRoute || retryRoute !== initRetryRoute.key))
        return {
          host,
          ...from,
          reachable: true,
          checked: true,
          lastRun,
          error: "could not verify an unchanged SSH route to the Tailscale peer for the retry",
          behind: [],
        };
      if (retryEndpoint !== refreshPeer?.endpoint) verifiedRefresh = undefined;
    }
    answer = await runOnHost(host, "init", retryCommand, timeoutMs, requireTimer);
  }
  const already = "already" in answer && answer.already === true;
  if ("note" in answer && answer.note === "other-manifest" && setup && answer.has) {
    return {
      host,
      ...from,
      reachable: true,
      checked: true,
      lastRun,
      error: `it has the manifest ${answer.has}; pass --force to set it up with ${setup.spec}`,
      behind: [],
    };
  }
  // The host answered, but has no report to give.
  if ("note" in answer && answer.note) {
    // doctor-disable-next-line typescript/boundaries/no-inherited-key-lookup -- the key comes from a closed set of this table's own names
    const note = HOST_NOTES[answer.note];
    return {
      host,
      ...from,
      reachable: true,
      checked: true,
      lastRun,
      ...(note ? { error: note } : {}),
      behind: [],
    };
  }
  const run = "report" in answer ? summarize(answer.report) : undefined;
  if (run && !dryRun) cacheRun(cache, run, { host, cacheKey, endpoint, verifiedRefresh });
  const before = lastRun?.fleetrc;
  // What the host runs once the upgrade went in, told before its sync, which may still fail.
  const to = ("now" in answer ? answer.now : undefined) || run?.fleetrc;
  const upgrade =
    action === "upgrade" && to
      ? {
          upgrade: {
            from: ("was" in answer ? answer.was : undefined) || before || undefined,
            to,
          },
        }
      : {};
  if (run && "error" in answer) {
    return {
      host,
      ...from,
      reachable: true,
      checked: true,
      lastRun: run,
      error: answer.error,
      behind: [],
    };
  }
  if (run) {
    return {
      host,
      ...from,
      reachable: true,
      checked: true,
      lastRun: run,
      ...upgrade,
      ...(action === "init" && run.ok ? { setup: already ? "already set up" : "set up" } : {}),
      behind: [],
    };
  }
  return {
    host,
    ...from,
    reachable: answer.reached ?? false,
    checked: answer.checked ?? true,
    lastRun,
    ...upgrade,
    error: answer.error ?? "no report",
    behind: [],
  };
}

/**
 * Runs an action on every host in parallel; unreachable hosts fall back to their cached last run.
 * A dry run of `sync` runs `sync --dry-run` on each host, and its reports are not cached as runs.
 */
export async function fleet(
  hosts: readonly (string | FleetTarget)[],
  action: FleetAction,
  version: string,
  timeoutMs = 30_000,
  { dryRun = false, setup }: { dryRun?: boolean; setup?: InitSetup } = {},
): Promise<HostResult[]> {
  const cache = readCache();
  const remoteCommand = sshRemoteCommand(action, version, dryRun, setup);
  const requireTimer = setup?.flags.includes("--timer");
  const results = await Promise.all(
    hosts.map((target) =>
      fleetHost(target, {
        action,
        version,
        timeoutMs,
        dryRun,
        setup,
        cache,
        remoteCommand,
        requireTimer,
      }),
    ),
  );
  if (!dryRun)
    writeJson(
      paths.fleet(),
      Object.fromEntries(
        Object.entries(cache).map(([key, { run, ...identity }]) => [key, { ...run, ...identity }]),
      ),
    );
  markBehind(results);
  return results;
}
