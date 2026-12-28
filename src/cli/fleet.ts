import { isRecord, readJsonOrNothing, UserError, tildify } from "skillrc/io";
import { fleet, notInFleet, resolveFleet } from "../fleet.ts";
import { formatFleet } from "../fleet-report.ts";
import { commandLine, initArgs, unpublished } from "../fleet-script.ts";
import type { FleetAction, InitSetup } from "../fleet-script.ts";
import { fleetEntryProblem, fleetSuggestions, isTag, runOnHosts, tagProblem } from "fleethosts";
import { recordConfiguredFleet } from "../manifest/config.ts";
import { editManifest, loadManifest } from "../manifest/load.ts";
import { hostManifestSpec, sameManifest, sharedManifestProblem } from "../manifest/locate.ts";
import { places } from "../paths.ts";
import { manifestToEdit, type ManifestTarget } from "../forks.ts";
import { manifestSpec } from "../run-sync.ts";
import { cliName } from "../name.ts";
import { version } from "../version.ts";
import { argv, dryRun, emit, json, rest, say, usage, usageError, values } from "./args.ts";
import { copyMode } from "./sync.ts";

/** Rejects a fleet action or flag that can't run, before main moves the old install for it. */
export function checkFleetArgs(action: string | undefined) {
  const initOnly = (["copy", "no-copy", "timer", "no-hooks", "force"] as const).filter(
    (name) => values[name],
  );
  if (action !== "init" && initOnly.length > 0) usage(`only fleet init takes --${initOnly[0]}`);
  if (!["sync", "status", "upgrade", "init", "add", "run"].includes(action ?? ""))
    usage("fleet takes sync, status, upgrade, init, add or run");
  if (dryRun && (action === "status" || action === "upgrade" || action === "run"))
    usageError(
      action === "status"
        ? "fleet status changes nothing, so it has no --dry-run"
        : action === "run"
          ? "fleet run has no --dry-run"
          : `fleet upgrade has no --dry-run; \`${cliName()} fleet status\` shows each host's version`,
    );
  if (action === "run" && commandAfterDashes().length === 0)
    usage("fleet run takes the command to run after --, as in fleet run -- uname -a");
}

/** The words after the first `--`: the command `fleet run` runs. */
const commandAfterDashes = () => {
  const at = argv.indexOf("--");
  return at < 0 ? [] : argv.slice(at + 1);
};

export async function fleetCommand(action: "sync" | "status" | "upgrade" | "init" | "add" | "run") {
  if (action === "init") copyMode();
  const spec = manifestSpec(places(), values.manifest, cliName());
  const loaded = await loadManifest(spec, { offline: true });
  if (action === "add") {
    const hosts = rest.slice(1);
    if (hosts.length === 0) {
      const { named, taggable } = await fleetSuggestions(places());
      const known = new Set(loaded.root.fleet.map((entry) => entry.toLowerCase()));
      const suggestions = named
        .filter((peer) => !known.has(peer.host.toLowerCase()) && !known.has(peer.dns.toLowerCase()))
        .map(({ host, dns, online }) => ({ host, dns, online }));
      const counts = new Map<string, number>();
      for (const peer of taggable)
        for (const tag of peer.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      const tags = [...counts]
        .filter(([tag]) => !known.has(tag.toLowerCase()))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([tag, machines]) => ({ tag, machines }));
      if (json) emit({ suggestions, tags });
      else if (suggestions.length === 0 && tags.length === 0)
        say(`no tailnet machines to suggest; name hosts: ${cliName()} fleet add <host>...`);
      else {
        if (suggestions.length > 0)
          say(
            `machines on your tailnet; add the ones you want with \`${cliName()} fleet add <host>...\`:`,
            ...suggestions.map(
              (peer) =>
                `  ${peer.host}${peer.online ? "" : " (offline)"}${peer.dns ? `  ${peer.dns}` : ""}`,
            ),
          );
        if (tags.length > 0)
          say(
            `tags on your tailnet; \`${cliName()} fleet add tag:<name>\` adds every machine with the tag, now and later:`,
            ...tags.map(
              ({ tag, machines }) => `  ${tag}  (${machines} machine${machines === 1 ? "" : "s"})`,
            ),
          );
      }
      return 0;
    }
    const problems = hosts.flatMap((host) => fleetEntryProblem(host) ?? []);
    if (problems.length > 0) throw new UserError(problems.join("\n"));
    const target = manifestToEdit(
      places(),
      loaded,
      spec,
      `Add ${JSON.stringify(hosts)} to "fleet"`,
    );
    let edited: unknown[] = [];
    editManifest(
      target.file,
      (raw) => {
        raw.fleet = edited = [
          ...new Set([...(Array.isArray(raw.fleet) ? raw.fleet : []), ...hosts]),
        ];
      },
      { dryRun },
    );
    if (!dryRun) await recordFleet(spec, target.file, edited);
    say(
      `${dryRun ? "would add" : "added"} ${hosts.join(", ")} to the fleet in ${tildify(target.file)}${target.push && !dryRun ? "; commit and push it" : ""}`,
    );
    if (json) emit({ added: hosts, file: target.file, push: target.push, dryRun });
    return 0;
  }
  if (action === "init") return fleetInit(loaded);
  if (action === "run") return fleetRunCommand(loaded);
  const entries = rest.length > 1 ? rest.slice(1) : loaded.root.fleet;
  if (entries.length === 0)
    usage(`the manifest has no fleet; add hosts with \`${cliName()} fleet add\``);
  const bad = entries.filter(isTag).flatMap((entry) => tagProblem(entry) ?? []);
  if (bad.length > 0) usage(bad.join("; "));
  if (action === "upgrade" && !process.env.FLEETRC_PACKAGE) {
    const reason = await unpublished(version);
    if (reason) throw new UserError(reason);
  }
  const timeout = fleetTimeout(30_000);
  const { targets } = await fleetTargets(entries, timeout, action);
  const results = await fleet(targets, action satisfies FleetAction, version, timeout, { dryRun });
  if (json) emit(results);
  else if (results.length > 0) say(formatFleet(results));
  // A sync that ran with errors on a host fails here as it does there.
  const failed = (result: (typeof results)[number]) =>
    !result.reachable ||
    result.error !== undefined ||
    (action !== "status" && result.lastRun?.ok === false);
  return results.some(failed) ? 1 : 0;
}

/**
 * `fleet run [host|tag:...] -- <command>`: the command on this machine and on every host. Exits 1
 * when a host is unreachable, or a command timed out or exited nonzero, as fleet status does.
 */
async function fleetRunCommand(loaded: Awaited<ReturnType<typeof loadManifest>>) {
  // SAFETY: checkFleetArgs has rejected `fleet run` with no command.
  const words = commandAfterDashes() as [string, ...string[]];
  // Every positional after -- is a word of the command; the ones before it are hosts.
  const named = rest.slice(1, rest.length - words.length);
  // With an empty fleet and no hosts named, the command runs on this machine alone.
  const entries = named.length > 0 ? named : loaded.root.fleet;
  const bad = entries.filter(isTag).flatMap((entry) => tagProblem(entry) ?? []);
  if (bad.length > 0) usage(bad.join("; "));
  const timeout = fleetTimeout(30_000);
  const { targets, self } = await fleetTargets(entries, timeout, "status");
  // Hosts named on the command line narrow the run to them, as for fleet sync, and a tag named
  // there takes in this machine when Tailscale gives it that tag.
  const tagged = (tag: string) => self?.tags.some((own) => own.toLowerCase() === tag.toLowerCase());
  const results = await runOnHosts(places(), targets, words, timeout, {
    here: named.length === 0 || named.some((entry) => isTag(entry) && tagged(entry)),
  });
  const lines = (host: string, text: string) =>
    text === "" ? "" : `${text.replace(/\r?\n$/, "").replace(/(?<=^|\n)/g, `${host}: `)}\n`;
  for (const { host, stderr } of results) process.stderr.write(lines(host, stderr));
  if (json)
    emit(
      results.map(({ host, reachable, exitCode, stdout, error }) => ({
        host,
        reachable,
        exitCode,
        stdout,
        error,
      })),
    );
  else
    for (const { host, stdout, exitCode, error } of results) {
      process.stdout.write(lines(host, stdout));
      if (error !== undefined) say(`${host}: ${error}`);
      else if (exitCode !== 0) say(`${host}: exited ${exitCode}`);
    }
  return results.every((result) => result.exitCode === 0) ? 0 : 1;
}

/** --timeout in milliseconds, else `fallback`. */
function fleetTimeout(fallback: number): number {
  const timeout = values.timeout ? Number(values.timeout) * 1000 : fallback;
  if (!Number.isFinite(timeout) || timeout <= 0) usage("--timeout takes seconds");
  return timeout;
}

/** The hosts `entries` stand for, with Tailscale's warnings told, and a dry run told each tag's machines. */
async function fleetTargets(
  entries: readonly string[],
  timeout: number,
  action: FleetAction,
  setup?: InitSetup,
) {
  const { targets, warnings, enrollment, self } = await resolveFleet(entries, undefined, timeout, {
    action,
    version,
    dryRun,
    setup,
  });
  for (const warning of warnings) console.error(`${cliName()}: warning: ${warning}`);
  if (dryRun) {
    const members = Map.groupBy(targets, (target) => target.via);
    for (const tag of new Set(
      targets.flatMap((target) => (target.error ? [] : (target.via ?? []))),
    ))
      say(
        `${tag} expands to ${members
          .get(tag)!
          .map((target) => `${target.host}${target.offline ? " (offline)" : ""}`)
          .join(", ")}`,
      );
  }
  return { targets, enrollment, self };
}

/**
 * `fleet init <host|tag:...>...`: on each host, over ssh, `npx fleetrc init` with this machine's
 * manifest; a host that has it already syncs. Then the hosts set up go into the manifest's fleet,
 * unless it names them or a tag of theirs; a tag goes in only if all its current peers are ready.
 */
async function fleetInit(loaded: Awaited<ReturnType<typeof loadManifest>>) {
  const entries = rest.slice(1);
  if (entries.length === 0)
    usage("fleet init takes the hosts to set up, or tag:<name> for a tag's machines");
  const problems = entries.flatMap((entry) => fleetEntryProblem(entry) ?? []);
  if (problems.length > 0) usage(problems.join("; "));
  const configured = manifestSpec(places(), values.manifest, cliName());
  const shared = sharedManifestProblem(configured);
  if (shared) throw new UserError(shared);
  const spec = hostManifestSpec(configured);
  if (!process.env.FLEETRC_PACKAGE) {
    const reason = await unpublished(version, "init");
    if (reason) throw new UserError(reason);
  }
  const timeout = fleetTimeout(120_000);
  const setup: InitSetup = {
    spec,
    flags: (["copy", "no-copy", "timer", "no-hooks", "force"] as const)
      .filter((name) => values[name])
      .map((name) => `--${name}`),
    force: values.force ?? false,
    same: (configured) => sameManifest(configured, spec),
  };
  const { targets, enrollment } = await fleetTargets(entries, timeout, "init", setup);
  const eligible = (ready: ReadonlySet<(typeof targets)[number]>) =>
    entries.filter((entry) => enrollment.get(entry)?.every((target) => ready.has(target)));
  const command = commandLine([...initArgs(version, setup), "--json"]);
  if (dryRun) {
    const hosts = targets.map(
      ({
        host,
        via,
        offline,
        error,
      }): { host: string; via?: string; command?: string; error?: string } => ({
        host,
        ...(via ? { via } : {}),
        ...(error ? { error } : offline ? { error: "offline in Tailscale" } : { command }),
      }),
    );
    for (const host of hosts)
      say(
        `${host.host}${host.via && host.via !== host.host ? ` (${host.via})` : ""}: ${host.command ? `would run ${host.command}` : `skipped (${host.error})`}`,
      );
    const possible = new Set(
      targets.filter((target) => !target.offline && target.error === undefined),
    );
    say(...(await addToFleet(loaded, eligible(possible), { dryRun: true, timeout, setup })));
    if (json) emit(hosts);
    return 0;
  }
  const results = await fleet(targets, "init", version, timeout, { setup });
  if (!json && results.length > 0) say(formatFleet(results));
  const ready = new Set(targets.filter((_, index) => results[index]?.setup));
  try {
    say(...(await addToFleet(loaded, eligible(ready), { dryRun: false, timeout, setup })));
  } catch (error) {
    if (!json) throw error;
    emit({ hosts: results, error: error instanceof Error ? error.message : String(error) });
    return 1;
  }
  if (json) emit(results);
  const failed = (result: (typeof results)[number]) =>
    !result.reachable || result.error !== undefined || result.lastRun?.ok === false;
  return results.some(failed) || entries.some((entry) => enrollment.get(entry) === null) ? 1 : 0;
}

/**
 * Adds the fleet entries the manifest does not cover yet, the way `fleet add` does, and says what
 * it did. A manifest in a repository without a working clone is not changed: the lines say what to
 * add there.
 */
async function addToFleet(
  loaded: Awaited<ReturnType<typeof loadManifest>>,
  entries: readonly string[],
  { dryRun, timeout, setup }: { dryRun: boolean; timeout: number; setup: InitSetup },
): Promise<string[]> {
  const spec = manifestSpec(places(), values.manifest, cliName());
  const already = entries.length > 0 ? ["the fleet already has them"] : [];
  const invocation = { action: "init" as const, version, dryRun, setup };
  let missing = await notInFleet(loaded.root.fleet, entries, timeout, invocation);
  if (missing.length === 0) return already;
  let target: ManifestTarget;
  try {
    target = manifestToEdit(places(), loaded, spec, `Add ${JSON.stringify(missing)} to "fleet"`);
  } catch (error) {
    if (error instanceof UserError) return [error.message];
    throw error;
  }
  // A working clone may hold entries not pushed yet, such as from an earlier fleet init.
  const edited = target.push ? readJsonOrNothing(target.file) : undefined;
  if (isRecord(edited) && Array.isArray(edited.fleet))
    missing = await notInFleet(
      edited.fleet.filter((entry): entry is string => typeof entry === "string"),
      missing,
      timeout,
      invocation,
    );
  if (missing.length === 0) return already;
  let fleetNow: unknown[] = [];
  editManifest(
    target.file,
    (raw) => {
      raw.fleet = fleetNow = [
        ...new Set([...(Array.isArray(raw.fleet) ? raw.fleet : []), ...missing]),
      ];
    },
    { dryRun },
  );
  if (!dryRun) await recordFleet(spec, target.file, fleetNow);
  return [
    `${dryRun ? "would add" : "added"} ${missing.join(", ")} to the fleet in ${tildify(target.file)}${dryRun ? " if setup succeeds" : target.push ? "; commit and push it" : ""}`,
  ];
}

/** Keeps a manifest's fleet just edited in hosts.json, as a sync does, for programs that run on its hosts. */
const recordFleet = (spec: string, file: string, fleet: readonly unknown[]) =>
  recordConfiguredFleet(
    spec,
    file,
    fleet.filter((entry): entry is string => typeof entry === "string"),
  );
