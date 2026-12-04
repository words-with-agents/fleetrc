import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describeTrigger, installedHooks } from "../agenthooks.ts";
import { agentRows } from "../agents.ts";
import { conflictLines, forkLines, loadState } from "@loadsheet/fleet/sync";
import { findName, isRecord, nameKey, UserError, tildify } from "@loadsheet/fleet/io";
import { skillList } from "../list.ts";
import { readConfig } from "../manifest/config.ts";
import { editManifest, loadManifest } from "../manifest/load.ts";
import { webPage } from "../manifest/locate.ts";
import { defaultSourceId } from "../manifest/parse.ts";
import { places } from "../paths.ts";
import { formatReport } from "../report-format.ts";
import { manifestToEdit, type ManifestTarget } from "../forks.ts";
import { staleSessions } from "../sessions.ts";
import { manifestSpec } from "../run-sync.ts";
import { cliName } from "../name.ts";
import { formatTimerStatus, missingTimer, TimerError } from "../timer.ts";
import { dryRun, emit, json, one, say, values } from "./args.ts";
import { reportText, syncReport } from "./sync.ts";
import { lastRun, readTimer, timerScheduleDrift } from "./timer.ts";

export async function status() {
  const report = lastRun();
  const state = loadState(places());
  const stale = await staleSessions(state);
  const config = readConfig();
  const hooks = installedHooks();
  // The OS is asked only on a machine that has the timer.
  const withTimer = config?.timer === true;
  const timerState = withTimer ? await readTimer() : undefined;
  const drift = await timerScheduleDrift();
  if (json) {
    emit({
      manifest: config?.manifest,
      lastRun: report,
      lastChange: state.lastChange,
      files: Object.keys(state.links ?? {}).length,
      entries: Object.keys(state.entries ?? {}).length,
      forks: state.forks ?? {},
      staleSessions: stale,
      trigger: {
        hooks: hooks.map((hook) => hook.agent),
        timer: withTimer,
      },
      timer:
        timerState === undefined
          ? { installed: false }
          : timerState instanceof TimerError
            ? { error: timerState.message }
            : timerState,
      ...(drift ? { timerSchedule: drift } : {}),
    });
    return 0;
  }
  say(
    `manifest: ${config?.manifest ?? `none; run \`${cliName()} init <manifest>\``}${config?.tailscale ? " (from the tailnet policy)" : ""}`,
  );
  if (!report) say("no sync has run on this machine yet");
  else
    say(`last run: ${report.finishedAt}${report.ok ? "" : " (with errors)"}`, formatReport(report));
  const loaded = config?.manifest
    ? await loadManifest(config.manifest, { offline: true }).catch(() => undefined)
    : undefined;
  for (const line of [...forkLines(places(), state, loaded), ...conflictLines(places(), state)])
    say(line);
  say(`syncs start from: ${describeTrigger(hooks, withTimer)}`);
  if (timerState !== undefined)
    say(
      `timer: ${
        timerState instanceof TimerError
          ? timerState.noSystemd
            ? timerState.message.split("\n")[0]
            : `unknown (${timerState.message.split("\n")[0]})`
          : timerState.installed
            ? formatTimerStatus(timerState)
            : await missingTimer(timerState)
      }`,
    );
  if (drift) say(`timer: ${drift}`);
  for (const proc of stale)
    say(
      `restart: ${proc.agent} (pid ${proc.pid}) started ${proc.startedAt.toISOString()}, before the last skill change at ${state.lastChange}`,
    );
  return 0;
}

export function list() {
  const listed = skillList();
  if (json) emit(listed);
  else {
    for (const skill of listed.skills) say(`${skill.name}  ${skill.source}  ${tildify(skill.dir)}`);
    for (const file of listed.files) say(`${file.item}  ${file.source}  ${tildify(file.path)}`);
    for (const entry of listed.entries)
      say(`${entry.id}  ${entry.source ?? entry.sources?.join(",") ?? ""}  ${tildify(entry.file)}`);
  }
  return 0;
}

export async function agents() {
  let chosen;
  // Without a manifest the list still shows the ids and what is installed; a manifest named with
  // --manifest or in config.json that does not load is an error.
  const spec = values.manifest ?? readConfig()?.manifest;
  if (spec) chosen = (await loadManifest(spec, { offline: true })).root.agents;
  const rows = await agentRows(chosen);
  if (json) {
    emit(rows);
    return 0;
  }
  const width = Math.max(...rows.map((row) => row.id.length));
  say(
    ...rows.map(
      (row) =>
        [
          row.id.padEnd(width),
          row.detected ? "installed" : "         ",
          row.linkedInto
            ? `linked into ${tildify(row.linkedInto)}`
            : row.dir
              ? tildify(row.dir)
              : "(no global skills folder)",
        ].join("  ") +
        (row.kinds && Object.keys(row.kinds).length > 0
          ? `\n${" ".repeat(width + 2)}${Object.entries(row.kinds)
              .map(([kind, path]) => `${kind} ${tildify(path)}`)
              .join(", ")}`
          : ""),
    ),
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
export async function syncAfter(result: Record<string, unknown>) {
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
  const loaded = await loadManifest(manifest, { offline: true });
  const target = manifestToEdit(
    places(),
    loaded,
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
      loaded,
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
      loaded,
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
      loaded,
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
    loaded,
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
