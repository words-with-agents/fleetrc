// What an agent's session hook runs: `fleetrc hook run <agent>`, when a session starts. It starts
// a sync in the background when the last attempt is stale. The agent waits for it before the
// session opens, so it loads only small modules (entry.ts imports it without cli.ts, and the
// modules that start a sync load only when one starts), makes no network call, prints nothing,
// and always exits 0.
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isRecord, readJsonOrNothing } from "skillrc/io";
import type { lockText, readLock, takeLock } from "skillrc/io";
import { adoptInstalledPlaces, paths, places, stateDir } from "./paths.ts";

export const HOOK_AGENTS = ["claude-code", "codex"] as const;
export type HookAgent = (typeof HOOK_AGENTS)[number];

/** How long after one attempt the hook leaves syncing alone. */
export const STALE_AFTER_MS = 15 * 60_000;

/** STALE_AFTER_MS, or what FLEETRC_HOOK_STALE_MS sets, for tests. */
function staleAfterMs(): number {
  const set = Number(process.env.FLEETRC_HOOK_STALE_MS);
  return process.env.FLEETRC_HOOK_STALE_MS && set >= 0 ? set : STALE_AFTER_MS;
}

/** The timer's log, which syncs started by a hook append to as well. */
const syncLog = () => join(paths.logs(), "fleetrc-sync.log");

function recent(at: number, windowMs: number): boolean {
  const age = Date.now() - at;
  return age >= 0 && age < windowMs;
}

/** A file of the state folder; one that is not a regular file, such as a pipe, is never opened. */
function readOwn(file: string): string {
  if (!lstatSync(file).isFile()) throw new Error(`${file} is not a file`);
  return readFileSync(file, "utf8");
}

/** Replaces a file of the state folder by a rename, writing through no link at either name. */
function replaceOwn(file: string, text: string) {
  const temp = `${file}.${process.pid}.tmp`;
  rmSync(temp, { force: true });
  writeFileSync(temp, text, { flag: "wx" });
  renameSync(temp, file);
}

/**
 * Whether the last attempt is recent. The stamp holds the time of the attempt, not of a finished
 * sync: a sync that fails (offline, a manifest that does not fetch) is tried again only once it is
 * stale too. A stamp from the future (the clock was set back) counts as stale.
 */
function attemptedRecently(): boolean {
  let at: number;
  try {
    at = Number(readOwn(paths.hookAttempt()));
  } catch {
    return false;
  }
  return recent(at, staleAfterMs());
}

/**
 * Takes the claim file, so of many hooks that find the stamp stale at once (twenty sessions
 * started together), one goes on. The claim is held the way the sync lock is (lock.ts): it names
 * its holder, a claim whose holder is gone is broken by one breaker at a time, and it is let go
 * only while it is still this hook's. Returns the release, or undefined when another hook holds it.
 */
function claim(
  file: string,
  lock: { lockText: typeof lockText; readLock: typeof readLock; takeLock: typeof takeLock },
): (() => void) | undefined {
  const { lockText, readLock, takeLock } = lock;
  const mine = lockText("hook");
  try {
    takeLock(places(), file, mine);
  } catch {
    return undefined;
  }
  return () => {
    if (readLock(file)?.text === mine) rmSync(file, { force: true });
  };
}

/**
 * The environment of the sync: what `hook install` saved, the way the timer keeps the environment
 * of the shell that installed it, so the agent's PATH and settings do not reach the manifest's
 * hooks. The ssh agent is the one running now.
 */
function syncEnv({
  findOnPath,
  timerEnv,
}: typeof import("./selfinstall.ts")): Record<string, string> {
  const saved = readJsonOrNothing(paths.hookEnv());
  const env: Record<string, string> = {};
  if (isRecord(saved))
    for (const [key, value] of Object.entries(saved))
      if (typeof value === "string") env[key] = value;
  if (!env.PATH) Object.assign(env, timerEnv(findOnPath("git"), process.execPath));
  delete env.SSH_AUTH_SOCK;
  if (process.env.SSH_AUTH_SOCK) env.SSH_AUTH_SOCK = process.env.SSH_AUTH_SOCK;
  // A sync that meets another one exits 0 quietly, and its log lines carry the time.
  env.FLEETRC_TIMER = "1";
  return env;
}

/**
 * Starts `fleetrc sync` on its own: it outlives the hook and the agent's wait for it, and writes
 * to the timer's log. It runs the installed copy with this node, as the launcher does; the hook was
 * started through the launcher, so this node is the launcher's.
 */
function startSync(why: string, self: typeof import("./selfinstall.ts")) {
  const installed = join(paths.app(), "cli.mjs");
  const cli = existsSync(installed) ? installed : process.argv[1];
  if (!cli) return;
  mkdirSync(paths.logs(), { recursive: true });
  const log = openSync(syncLog(), "a");
  try {
    writeFileSync(log, `${new Date().toISOString()} ${why}: starting a sync\n`);
    // Loaded here, as the hook seldom starts a sync.
    const { spawn } = process.getBuiltinModule("node:child_process");
    const child = spawn(process.execPath, [cli, "sync"], {
      cwd: stateDir(),
      env: syncEnv(self),
      detached: true,
      windowsHide: true,
      stdio: ["ignore", log, log],
    });
    child.on("error", () => {});
    child.unref();
  } finally {
    closeSync(log);
  }
}

/**
 * Notes that this agent's hook ran, for `doctor`: once after each attempt, and once an hour. The
 * Linux launcher ends a hook without node only when the mark is newer than the attempt.
 */
function markRan(agent: HookAgent) {
  const file = paths.hookRan(agent);
  try {
    const mark = lstatSync(file);
    const afterAttempt = mark.mtimeMs > lstatSync(paths.hookAttempt()).mtimeMs;
    if (mark.isFile() && afterAttempt && recent(mark.mtimeMs, 60 * 60_000)) return;
  } catch {
    // No mark or no attempt yet: write the mark.
  }
  mkdirSync(stateDir(), { recursive: true });
  replaceOwn(file, String(Date.now()));
}

/** How many recent run durations the hook keeps per agent. */
const KEPT_RUNS = 20;

/** The file holding an agent's last run durations, in milliseconds, one per line: nothing else. */
const hookDurationsFile = (agent: HookAgent) => join(stateDir(), `hook-ms-${agent}`);

/**
 * The recent durations of an agent's hook runs, oldest first. The Linux launcher only appends to
 * the file, so it holds more than KEPT_RUNS until the next run in node.
 */
export function readHookDurations(agent: HookAgent): number[] {
  try {
    return readOwn(hookDurationsFile(agent))
      .split("\n")
      .filter(Boolean)
      .map(Number)
      .filter(Number.isFinite)
      .slice(-KEPT_RUNS);
  } catch {
    // No run recorded yet.
    return [];
  }
}

/**
 * Adds how long this hook process has run, node's start included, which is what the agent waited
 * for. A sync the hook started runs on its own and is not counted, nor is the launcher's look at
 * the stamps before it started node, a few milliseconds. The rename keeps a line the launcher
 * appends meanwhile from mixing with these.
 */
function recordDuration(agent: HookAgent) {
  const ms = Math.round(process.uptime() * 1000);
  const kept = [...readHookDurations(agent), ms].slice(-KEPT_RUNS);
  mkdirSync(stateDir(), { recursive: true });
  replaceOwn(hookDurationsFile(agent), kept.join("\n") + "\n");
}

/**
 * Starts a sync when none was attempted lately and none is running. The modules that take the claim
 * and start the sync load only past the first look at the stamp, which nearly every hook stops at.
 */
async function syncIfStale(why: string) {
  if (attemptedRecently()) return;
  const { lockText, readLock, syncRunning, takeLock } = await import("skillrc/io");
  const self = await import("./selfinstall.ts");
  mkdirSync(stateDir(), { recursive: true });
  const release = claim(`${paths.hookAttempt()}.claim`, { lockText, readLock, takeLock });
  if (!release) return;
  try {
    // For tests: hold the claim a while, so hooks that started together meet it.
    const hold = Number(process.env.FLEETRC_HOOK_CLAIM_HOLD_MS);
    if (hold > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, hold);
    // Another hook may have attempted between the first look and the claim.
    if (attemptedRecently()) return;
    replaceOwn(paths.hookAttempt(), String(Date.now()));
    // A running sync brings the skills up to date itself.
    if (!syncRunning(places())) startSync(why, self);
  } finally {
    release();
  }
}

/** Whether this machine has a config.json that names a manifest: `fleetrc init` ran. */
function configured(): boolean {
  if (!existsSync(paths.config())) return false;
  const config = readJsonOrNothing(paths.config());
  return isRecord(config) && typeof config.manifest === "string";
}

/**
 * `fleetrc hook run <agent>` reads `hook_event_name` from stdin. Only SessionStart or a call without
 * an event can start a sync. On a machine without fleetrc's config it does nothing.
 */
export async function runHook(agent: HookAgent) {
  let timed = false;
  try {
    adoptInstalledPlaces();
    if (!configured()) return;
    timed = true;
    let input = "";
    try {
      input = readFileSync(0, "utf8");
    } catch {
      // An agent may run the hook with stdin closed: no input.
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(input);
    } catch {
      // Input that is not JSON names no event, as with no input.
    }
    const name = isRecord(parsed) ? parsed.hook_event_name : undefined;
    if (name !== undefined && name !== "SessionStart") return;
    try {
      await syncIfStale(`${agent} ${name ?? "a session hook"}`);
    } catch {
      // A hook never fails the agent's session; the sync's own log keeps its errors.
    }
    // After the attempt, which the mark has to be newer than.
    try {
      markRan(agent);
    } catch {
      // The mark is for doctor only.
    }
  } catch {
    // The agent shows a hook's failure to the user, and the hook is the agent's, not fleetrc's.
  } finally {
    if (timed)
      try {
        recordDuration(agent);
      } catch {
        // The timing is for doctor only.
      }
    process.exitCode = 0;
  }
}
