import { type FleetTarget, stableCacheKey } from "fleethosts";
import { dict, isRecord, readJsonOrNothing } from "skillrc/io";
import type { Report } from "skillrc/sync";
import { paths } from "./paths.ts";

export interface HostResult {
  host: string;
  /** The Tailscale tag the host came from, for a host a `tag:` entry expanded to. */
  via?: string;
  /** The host answered over ssh. */
  reachable: boolean;
  /** False when fleetrc could not try the host: ssh is not installed, or the name is not one ssh takes. */
  checked: boolean;
  /** The host's last run, fresh or from the local cache when unreachable. */
  lastRun?: Pick<Report, "finishedAt" | "ok" | "host"> & {
    /** The version the host runs, as in its report and in `status --json`. */
    program: { version: string };
    skills: number;
    held: string[];
    /** Upstream updates the host did not apply: held for review or because its copy is edited. */
    pending: { source: string; skill: string; reason: "review" | "edited" }[];
    errors: string[];
    sources: Record<string, string | undefined>;
    sourceStatuses?: Record<string, string | undefined>;
  };
  /** `fleet upgrade`: the version the host ran before, when known, and the one it runs now. */
  upgrade?: { from?: string; to: string };
  /** `fleet init`: the host was set up now, or already had this manifest and only synced. */
  setup?: "set up" | "already set up";
  error?: string;
  behind: string[];
}

function isCompletionTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp =
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i;
  if (!timestamp.test(value) || Number.isNaN(Date.parse(value))) return false;
  // Date.parse rolls February 30 into March. Check the calendar day before applying the offset.
  const day = value.slice(0, 10);
  return new Date(day).toISOString().startsWith(day);
}

export function summarize(raw: unknown): HostResult["lastRun"] {
  if (!isRecord(raw) || !isCompletionTime(raw.finishedAt)) return undefined;
  // A report has skills.total; the cached summary has the number itself.
  const skills =
    typeof raw.skills === "number"
      ? raw.skills
      : isRecord(raw.skills) && typeof raw.skills.total === "number"
        ? raw.skills.total
        : 0;
  const held = Array.isArray(raw.held)
    ? raw.held.flatMap((entry: unknown) =>
        typeof entry === "string"
          ? [entry]
          : isRecord(entry) && typeof entry.source === "string"
            ? [entry.source]
            : [],
      )
    : [];
  // A fork keeps the host's own version, so it is not an update the host failed to apply.
  const pending: NonNullable<HostResult["lastRun"]>["pending"] = [];
  if (Array.isArray(raw.pending))
    for (const entry of raw.pending) {
      if (!isRecord(entry) || typeof entry.source !== "string" || typeof entry.skill !== "string")
        continue;
      if (entry.reason === "review" || entry.reason === "edited")
        pending.push({ source: entry.source, skill: entry.skill, reason: entry.reason });
    }
  const errors = Array.isArray(raw.errors)
    ? raw.errors.filter((error): error is string => typeof error === "string")
    : [];
  const sources = dict<string | undefined>();
  const sourceStatuses = dict<string>();
  if (Array.isArray(raw.sources)) {
    for (const source of raw.sources) {
      if (!isRecord(source) || typeof source.id !== "string") continue;
      sources[source.id] = typeof source.to === "string" ? source.to : undefined;
      if (typeof source.status === "string") sourceStatuses[source.id] = source.status;
    }
  } else if (isRecord(raw.sources)) {
    for (const [id, commit] of Object.entries(raw.sources))
      sources[id] = typeof commit === "string" ? commit : undefined;
    if (isRecord(raw.sourceStatuses))
      for (const [id, status] of Object.entries(raw.sourceStatuses))
        if (typeof status === "string") sourceStatuses[id] = status;
  }
  const version =
    isRecord(raw.program) && typeof raw.program.version === "string" ? raw.program.version : "";
  return {
    host: typeof raw.host === "string" ? raw.host : "",
    finishedAt: raw.finishedAt,
    ok: raw.ok === true,
    program: { version },
    skills,
    held,
    pending,
    errors,
    sources,
    ...(Object.keys(sourceStatuses).length ? { sourceStatuses } : {}),
  };
}

export type CachedRun = {
  run: NonNullable<HostResult["lastRun"]>;
  destinations?: string[];
  endpoint?: string;
};

export function readCache(): Record<string, CachedRun> {
  const raw = readJsonOrNothing(paths.fleet());
  const cache = dict<CachedRun>();
  if (isRecord(raw))
    for (const [host, entry] of Object.entries(raw)) {
      const run = summarize(entry);
      if (run && isRecord(entry)) {
        const destinations = Array.isArray(entry.destinations)
          ? entry.destinations.filter((value) => typeof value === "string")
          : typeof entry.destination === "string"
            ? [entry.destination]
            : undefined;
        cache[host] = {
          run,
          destinations,
          endpoint: typeof entry.endpoint === "string" ? entry.endpoint : undefined,
        };
      }
    }
  return cache;
}

/** Records a host's run in the cache, under its Tailscale key too when that key's peer is verified. */
export function cacheRun(
  cache: Record<string, CachedRun>,
  run: CachedRun["run"],
  {
    host,
    cacheKey,
    endpoint,
    verifiedRefresh,
  }: {
    host: string;
    cacheKey: string;
    endpoint: FleetTarget["endpoint"];
    verifiedRefresh: FleetTarget["refreshPeer"];
  },
) {
  if (cacheKey !== host) {
    // doctor-disable-next-line typescript/boundaries/no-inherited-key-lookup -- readCache builds this record with a null prototype
    const previous = cache[cacheKey];
    const stableEndpoint = stableCacheKey(cacheKey) ? endpoint : undefined;
    const known =
      stableEndpoint && previous?.endpoint === stableEndpoint ? previous.destinations : [];
    const destinations = stableEndpoint ? [...new Set([host, ...(known ?? [])])] : undefined;
    cache[cacheKey] = { run, destinations, endpoint: stableEndpoint };
  } else {
    cache[host] = { run };
    if (verifiedRefresh) {
      const { key, endpoint, taggedHost } = verifiedRefresh;
      // doctor-disable-next-line typescript/boundaries/no-inherited-key-lookup -- readCache builds this record with a null prototype
      const previous = cache[key];
      const known = previous?.destinations?.includes(host) || taggedHost;
      if (known && (!previous || previous.endpoint === endpoint)) {
        const destinations = new Set(previous?.destinations);
        destinations.add(host);
        if (taggedHost) destinations.add(taggedHost);
        const latest =
          !previous || Date.parse(run.finishedAt) > Date.parse(previous.run.finishedAt)
            ? run
            : previous.run;
        cache[key] = {
          run: latest,
          destinations: [...destinations],
          endpoint,
        };
      }
    }
  }
}

function heldSource(run: NonNullable<HostResult["lastRun"]>, source: string): boolean {
  const status = run.sourceStatuses?.[source];
  return status === undefined ? run.held.includes(source) : status === "held";
}

/**
 * A host is behind when its last run is over two hours old or a source sits at another commit than
 * on the freshest host that synced that source online. An offline revision can be compared but
 * cannot set the reference. A host holding a source is reported as held instead. Only a host that
 * answered can be said to have never run.
 * @internal Exported for the tests.
 */
export function markBehind(results: HostResult[], now = Date.now()) {
  const runs = results
    .flatMap((result) => (result.lastRun ? [result.lastRun] : []))
    .sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt));
  const reference = new Map<string, { commit: string; order: number }>();
  for (const run of runs)
    for (const [source, commit] of Object.entries(run.sources)) {
      if (!commit || reference.has(source) || heldSource(run, source)) continue;
      const status = run.sourceStatuses?.[source];
      if (
        status === undefined ||
        status === "installed" ||
        status === "updated" ||
        status === "unchanged"
      )
        reference.set(source, { commit, order: reference.size });
    }
  for (const result of results) {
    const run = result.lastRun;
    if (!run) {
      if (result.reachable && result.error === undefined) result.behind.push("never ran");
      continue;
    }
    if (now - new Date(run.finishedAt).getTime() > 2 * 60 * 60 * 1000)
      result.behind.push(`last run ${age(run.finishedAt, now)} ago`);
    // Hosts can have few sources in common, so only this host's own are looked up.
    const stale: { order: number; message: string }[] = [];
    for (const source of Object.keys(run.sources)) {
      const here = run.sources[source];
      const latest = reference.get(source);
      if (here && latest && here !== latest.commit && !heldSource(run, source))
        stale.push({ order: latest.order, message: `${source} at ${here.slice(0, 7)}` });
    }
    stale.sort((a, b) => a.order - b.order);
    for (const { message } of stale) result.behind.push(message);
    if (run.held.length) result.behind.push(`held: ${run.held.join(", ")}`);
    if (run.pending.length)
      result.behind.push(
        `pending: ${run.pending.map(({ source, skill }) => `${source}/${skill}`).join(", ")}`,
      );
  }
}

function age(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h`;
  return `${Math.round(seconds / 86400)}d`;
}

export function formatFleet(results: readonly HostResult[]): string {
  return results
    .map((result) => {
      // A tag entry Tailscale could not expand.
      if (result.via === result.host) return `${result.host}: not expanded (${result.error})`;
      const run = result.lastRun;
      const last = run
        ? `last run ${age(run.finishedAt)} ago, ${run.skills} skills${run.ok ? "" : ", with errors"}`
        : "no run recorded";
      const state = !result.checked
        ? `not checked (${result.error}); ${last}`
        : !result.reachable
          ? `unreachable (${result.error}); ${last}`
          : result.error
            ? `${result.error}; ${last}`
            : last;
      return `${result.host}${result.via ? ` (${result.via})` : ""}: ${result.upgrade ? `${upgraded(result.upgrade)}; ` : ""}${result.setup ? `${result.setup}; ` : ""}${state}${result.behind.length ? `; behind: ${result.behind.join("; ")}` : ""}`;
    })
    .join("\n");
}

function upgraded({ from, to }: NonNullable<HostResult["upgrade"]>): string {
  if (!from) return `now on ${to}`;
  return from === to ? `already on ${to}` : `${from} → ${to}`;
}
