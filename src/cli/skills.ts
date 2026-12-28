import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  adoptSkill,
  diffEntry,
  diffPending,
  diffSkill,
  forkSkill,
  isMcpEntryId,
  loadState,
  mergeSkill,
  withSyncLock,
} from "skillrc/sync";
import { findName, isRecord, nameKey, UserError, tildify } from "skillrc/io";
import { editManifest, loadManifest, loadRootManifest } from "../manifest/load.ts";
import { webPage } from "../manifest/locate.ts";
import { defaultSourceId } from "../manifest/parse.ts";
import { places } from "../paths.ts";
import { manifestForkEdits, manifestToEdit, type ManifestTarget } from "../forks.ts";
import { AGENT_KINDS } from "../kinds.ts";
import { manifestSpec } from "../run-sync.ts";
import { cliName } from "../name.ts";
import { dryRun, emit, json, one, rest, say, usage, values } from "./args.ts";
import { reportText, syncReport } from "./sync.ts";

/**
 * Runs a command that changes state.json, the store or the manifest under the sync lock, so it
 * never runs while a sync does; a dry run changes nothing and takes no lock.
 */
export const locked = (command: string, work: () => Promise<number>) =>
  dryRun ? work() : withSyncLock(places(), command, work);

export async function adopt() {
  const spec = manifestSpec(places(), values.manifest, cliName());
  const path = resolve(one("path"));
  const result = await adoptSkill(places(), await loadManifest(spec, { offline: true }), path, {
    dryRun,
  });
  if (dryRun) {
    say(`would move ${result.name} to ${tildify(result.to)}`);
    if (json) emit({ ...result, dryRun });
    return 0;
  }
  say(`moved ${result.name} to ${tildify(result.to)}; commit it there`);
  return syncAfter({ ...result, dryRun });
}

export async function fork() {
  const spec = manifestSpec(places(), values.manifest, cliName());
  const typed = one("skill");
  const loaded = await loadManifest(spec, { offline: true });
  const result = await forkSkill(places(), loaded, typed, {
    dryRun,
    editForks: manifestForkEdits(places(), loaded, spec),
  });
  const where = tildify(result.manifest.file);
  const push = result.manifest.push ? `, then commit and push ${where}` : "";
  const details = { ...result, dryRun };
  if (dryRun) {
    say(
      `would copy ${tildify(result.from)} to ${tildify(result.to)}, record the fork in ${where}, and remove fleetrc's copy`,
    );
    if (json) emit(details);
    return 0;
  }
  say(`forked into ${tildify(result.to)}; commit it there${push}`);
  if (result.manifest.push) {
    if (json) emit(details);
    return 0;
  }
  return syncAfter(details);
}

export async function merge() {
  const spec = manifestSpec(places(), values.manifest, cliName());
  const typed = one("skill");
  const loaded = await loadManifest(spec, { offline: true });
  const result = await mergeSkill(places(), loaded, typed, {
    dryRun,
    editForks: manifestForkEdits(places(), loaded, spec),
  });
  const would = dryRun ? "would merge" : "merged";
  if (result.merged.length) say(`${would}: ${result.merged.join(", ")}`);
  if (result.conflicts.length)
    say(
      `${dryRun ? "would conflict" : "conflicts"}: ${result.conflicts.join(", ")} in ${tildify(result.into)}${dryRun ? "" : "; resolve the markers by hand"}`,
    );
  if (!result.merged.length && !result.conflicts.length)
    say(result.resolved ? "merged; nothing left to do" : "nothing to merge");
  if (result.manifest?.push && !dryRun)
    say(`recorded the new base in ${tildify(result.manifest.file)}; commit and push it`);
  if (json) emit({ ...result, dryRun });
  return result.conflicts.length && !dryRun ? 1 : 0;
}

export async function diff() {
  if (rest.length > 1) usage("diff takes at most one skill");
  const spec = manifestSpec(places(), values.manifest, cliName());
  const loaded = () => loadManifest(spec, { offline: true });
  const out = !rest[0]
    ? await diffPending(places(), await loaded())
    : isMcpEntryId(rest[0])
      ? await diffEntry(places(), AGENT_KINDS, loaded, rest[0])
      : await diffSkill(places(), await loaded(), rest[0]);
  process.stdout.write(
    out || (rest[0] ? "no differences\n" : "no updates are waiting for review\n"),
  );
  return 0;
}

/** What `add` writes for a source string. */
function sourceFromSpec(spec: string): Record<string, unknown> {
  if (spec.startsWith("npm:")) return { npm: spec.slice(4) };
  // A GitHub or GitLab page: git clones the repository, not the page of a folder or file in it.
  const page = webPage(spec);
  if (page) {
    const folder =
      page.kind === "blob"
        ? page.path?.includes("/")
          ? dirname(page.path)
          : undefined
        : page.path;
    const skillFile = page.kind === "blob" && /(^|\/)SKILL\.md$/.test(page.path ?? "");
    return {
      git: page.repo,
      ...(page.ref ? { ref: page.ref } : {}),
      ...(folder ? { skills: skillFile ? folder : `${folder}/**` } : {}),
    };
  }
  // A bare repository or a URL that names one.
  if (
    /\.git[\\/]?$/.test(spec) ||
    spec.startsWith("git@") ||
    spec.startsWith("github:") ||
    spec.startsWith("gitlab:")
  )
    return { git: spec.replace(/[\\/]+$/, "") };
  if (
    spec.startsWith(".") ||
    spec.startsWith("/") ||
    spec.startsWith("~") ||
    /^[A-Za-z]:[\\/]/.test(spec) ||
    existsSync(spec)
  )
    return { local: spec.startsWith("~") ? spec : resolve(spec) };
  if (
    /^https?:\/\//.test(spec) &&
    !spec.endsWith(".git") &&
    !/^https?:\/\/(github\.com|gitlab\.com)\//.test(spec)
  )
    return { index: spec };
  return { git: spec.replace(/[\\/]+$/, "") };
}

/**
 * Changes the manifest at `target` (or, in a dry run, checks the change), says what changed, and
 * syncs when the change is in effect on this machine; in a working clone it waits for a push.
 */
async function changeManifest(
  what: string,
  target: ManifestTarget,
  change: (raw: Record<string, unknown>) => void,
  details: Record<string, unknown>,
) {
  editManifest(target.file, change, { dryRun });
  const where = tildify(target.file);
  const result = { ...details, file: target.file, push: target.push, dryRun };
  if (dryRun) {
    say(`would ${what} in ${where}`);
    if (json) emit(result);
    return 0;
  }
  if (target.push) {
    say(`${what} in ${where}; commit and push it, and the next sync uses it`);
    if (json) emit(result);
    return 0;
  }
  say(`${what} in ${where}`);
  return syncAfter(result);
}

/** Syncs after a change: the report is printed, or under --json goes into the command's document. */
async function syncAfter(result: Record<string, unknown>) {
  const report = await syncReport();
  if (json) emit({ ...result, sync: report });
  else console.log(reportText(report));
  return report.ok ? 0 : 1;
}

export async function add() {
  const spec = one("source");
  const entry: Record<string, unknown> = sourceFromSpec(spec);
  entry.id = values.id ?? defaultSourceId(entry);
  if (values.skills) entry.skills = values.skills;
  if (values.include) entry.include = values.include;
  if (values.exclude) entry.exclude = values.exclude;
  if (values.review) entry.update = "review";
  const source = { id: entry.id, ...entry };
  const manifest = manifestSpec(places(), values.manifest, cliName());
  const root = await loadRootManifest(manifest, { offline: true });
  const target = manifestToEdit(
    places(),
    root,
    manifest,
    `Add ${JSON.stringify(source)} to "sources"`,
  );
  return changeManifest(
    `add ${String(entry.id)}`,
    target,
    (raw) => {
      const sources = Array.isArray(raw.sources) ? raw.sources : [];
      raw.sources = [...sources, source];
    },
    { added: source },
  );
}

/**
 * Adds `value` to `key` of the root manifest's `extends` entry `via`, turning a plain spec into
 * `{ "manifest": spec }` first.
 */
function excludeInExtends(
  raw: Record<string, unknown>,
  via: number,
  key: "exclude" | "excludeSources",
  value: string,
) {
  const list = Array.isArray(raw.extends) ? raw.extends : [];
  const entry: unknown = list[via];
  const object: Record<string, unknown> | undefined =
    typeof entry === "string" ? { manifest: entry } : isRecord(entry) ? entry : undefined;
  if (!object) return;
  const before = object[key];
  object[key] = [...new Set([...(Array.isArray(before) ? before : []), value])];
  list[via] = object;
}

export async function remove() {
  const name = one("source or skill");
  const manifest = manifestSpec(places(), values.manifest, cliName());
  const loaded = await loadManifest(manifest, { offline: true });
  // Source ids are one in any case, as everywhere else.
  const declared = loaded.sources.find((source) => nameKey(source.id) === nameKey(name));
  if (declared && declared.via === undefined) {
    const id = declared.id;
    const target = manifestToEdit(
      places(),
      loaded.root,
      manifest,
      `Remove the source "${id}" from "sources"`,
    );
    return changeManifest(
      `remove source ${id}`,
      target,
      (raw) => {
        raw.sources = (Array.isArray(raw.sources) ? raw.sources : []).filter(
          (source: unknown) =>
            !isRecord(source) ||
            nameKey(typeof source.id === "string" ? source.id : defaultSourceId(source)) !==
              nameKey(id),
        );
      },
      { removed: id },
    );
  }
  if (declared?.via !== undefined) {
    // A team manifest's source: the team's file is not yours, so your manifest leaves it out.
    const { via, id } = declared;
    const parent = loaded.root.extends[via]!.manifest;
    const target = manifestToEdit(
      places(),
      loaded.root,
      manifest,
      `Add "${id}" to "excludeSources" of the "extends" entry ${JSON.stringify(parent)}`,
    );
    return changeManifest(
      `leave out source ${id} of ${parent}`,
      target,
      (raw) => excludeInExtends(raw, via, "excludeSources", id),
      { removed: id, extends: parent },
    );
  }
  const linked = loadState(places()).skills;
  // The skill as fleetrc keeps it, typed in any case or Unicode form.
  const skill = findName(Object.keys(linked), name);
  const owner = skill === undefined ? undefined : linked[skill]!.source;
  const source = loaded.sources.find((candidate) => candidate.id === owner);
  if (!skill || !source) throw new UserError(`no source or linked skill named "${name}"`);
  if (source.via !== undefined) {
    const via = source.via;
    const parent = loaded.root.extends[via]!.manifest;
    const target = manifestToEdit(
      places(),
      loaded.root,
      manifest,
      `Add "${skill}" to "exclude" of the "extends" entry ${JSON.stringify(parent)}`,
    );
    return changeManifest(
      `exclude ${skill} (from ${source.id} of ${parent})`,
      target,
      (raw) => excludeInExtends(raw, via, "exclude", skill),
      { excluded: skill, source: source.id, extends: parent },
    );
  }
  const target = manifestToEdit(
    places(),
    loaded.root,
    manifest,
    `Add "${skill}" to "exclude" of the source "${source.id}"`,
  );
  return changeManifest(
    `exclude ${skill} from ${source.id}`,
    target,
    (raw) => {
      for (const entry of Array.isArray(raw.sources) ? raw.sources : [])
        if (isRecord(entry) && (entry.id ?? defaultSourceId(entry)) === source.id)
          entry.exclude = [
            ...new Set([...(Array.isArray(entry.exclude) ? entry.exclude : []), skill]),
          ];
    },
    { excluded: skill, source: source.id },
  );
}
