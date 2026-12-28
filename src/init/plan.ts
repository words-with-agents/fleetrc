import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import {
  confine,
  confirmCloneSkills,
  type Fork,
  listSkills,
  personalSkillsDir,
  personalSource,
  type Report,
  type Source,
} from "skillrc/sync";
import { agentTargets, aliasOf, codexDeprecatedDir } from "../agents.ts";
import {
  type CachedClone,
  cloneKey,
  type DesiredLink,
  dict,
  errorMessage,
  fetchClone,
  gitUrl,
  hashDir,
  inside,
  isRecord,
  linkTarget,
  lstat,
  nameKey,
  readJsonFile,
  readTargetManifest,
  segmentProblem,
  sha256,
  UserError,
  tildify,
} from "skillrc/io";
import { git } from "fleethosts/exec";
import { loadManifest } from "../manifest/load.ts";
import {
  type LoadedManifest,
  locateManifest,
  manifestCheckoutRoute,
  manifestName,
  remoteManifest,
} from "../manifest/locate.ts";
import { defaultSourceId, type Manifest, parseManifest } from "../manifest/parse.ts";
import { paths, places } from "../paths.ts";
import { claudePluginName } from "skillrc/definitions";
import { syncManifest } from "../run-sync.ts";

export type Migration =
  /** The adopt source's clone, made before anything moves into it. */
  | { kind: "clone"; source: string; git: string; ref?: string; path: string }
  | { kind: "unfold"; dir: string; target: string }
  | { kind: "unlink"; path: string; target: string }
  | {
      kind: "backup";
      path: string;
      reason: string;
      within?: string;
      replacement?: { name: string; source: string; commit?: string; localTree: string };
    }
  /** `within`: the working clone `to` is in, which `to` must not lead out of through a link. */
  | { kind: "adopt"; path: string; to: string; within?: string };

export const ADOPTED_ELSEWHERE = "is adopted from another folder";

interface Imports {
  sources: Record<string, unknown>[];
  forks: Record<string, Fork>;
  /** Local copies with no edits, which init backs up so the upstream source links the skill. */
  unedited: { name: string; path: string; from: string }[];
  notes: string[];
}

export interface InitPlan {
  manifestSpec: string;
  manifestFile: string;
  /** False when the manifest lives in a remote repository fleetrc only reads. */
  editable: boolean;
  /** Skill names any agent folder shows today, and after init. */
  before: string[];
  after: string[];
  lost: string[];
  migrations: Migration[];
  imports: Imports;
  kept: string[];
  sync: Report;
  warnings: string[];
  /** The manifest's `timer` settings, for the timer init installs. */
  timer: Manifest["timer"];
}

/** Names shown in a skills folder (following a whole-folder link), without dotfiles. */
function entries(dir: string): string[] {
  try {
    // ~/.claude/skills/fleetrc is fleetrc's own plugin folder (skillrc/sync), not a skill.
    return readdirSync(dir).filter(
      (name) => !name.startsWith(".") && name !== claudePluginName(places()),
    );
  } catch {
    return [];
  }
}

interface LockEntry {
  name: string;
  source: string;
  sourceType?: string;
  sourceUrl?: string;
  ref?: string;
  skillPath?: string;
  commit?: string;
}

/** Entries of a `skills-lock.json` (versions 1 and 2 share these fields). */
function readSkillsLock(file: string): LockEntry[] {
  if (!existsSync(file)) return [];
  const raw = readJsonFile(file);
  if (!isRecord(raw) || (raw.version !== 1 && raw.version !== 2) || !isRecord(raw.skills))
    return [];
  return Object.entries(raw.skills).flatMap(([name, entry]) => {
    if (segmentProblem(name) || !isRecord(entry) || typeof entry.source !== "string") return [];
    const text = (key: string) => {
      const value = entry[key];
      return typeof value === "string" ? value : undefined;
    };
    return [
      {
        name,
        source: entry.source,
        sourceType: text("sourceType"),
        sourceUrl: text("sourceUrl"),
        ref: text("ref"),
        skillPath: text("skillPath"),
        commit: text("commit"),
      },
    ];
  });
}

/** Probes the exact filesystem upstream without Git discovering a parent repository. */
async function hasLocalGitHead(path: string): Promise<boolean> {
  if (!isAbsolute(path)) return false;
  let upstream: string;
  try {
    upstream = realpathSync.native(path);
  } catch {
    return false;
  }
  const dotGit = join(upstream, ".git");
  const options = { allowFail: true, noFetch: true };
  const metadata = await git(["rev-parse", "--resolve-git-dir", dotGit], options);
  const gitDir = `--git-dir=${metadata.code === 0 ? dotGit : upstream}`;
  const head = await git([gitDir, "show-ref", "--hash", "--verify", "HEAD"], options);
  if (head.code !== 0) return false;
  const object = await git([gitDir, "cat-file", "-t", head.stdout.trim()], options);
  return object.code === 0 && object.stdout.trim() === "commit";
}

export function treeSignature(dir: string): string {
  return sha256(
    JSON.stringify(
      Object.entries(hashDir(places(), dir)).map(([file, hash]) => {
        const stat = lstat(join(dir, file));
        return [
          file,
          hash,
          stat?.isFile(),
          stat?.isFile() && process.platform !== "win32" ? stat.mode & 0o111 : 0,
        ];
      }),
    ),
  );
}

/**
 * Fetches each repository and ref once, however many lock entries name it. A failed fetch is not
 * kept, so the next entry tries again. Two URL and ref pairs can share a checkout when a URL
 * or ref contains "#". Only reuse the last pair that successfully populated that folder.
 */
function upstreamClones(cacheRoot: string) {
  const fetched = new Map<string, { url: string; at?: string; clone: CachedClone }>();
  return async ({ source, commit, ref }: LockEntry) => {
    const url = gitUrl(source);
    const at = commit || ref || undefined;
    const key = cloneKey(url, at);
    const cached = fetched.get(key);
    if (cached?.url === url && cached.at === at) return cached.clone;
    fetched.delete(key);
    const clone = await fetchClone(places(), url, at, cacheRoot);
    fetched.set(key, { url, at, clone });
    return clone;
  };
}

/** The local tree signature, if it matches the lock commit, ref or default HEAD. */
async function matchingTree(
  entry: LockEntry,
  local: string,
  upstreamClone: ReturnType<typeof upstreamClones>,
  notes: string[],
): Promise<string | undefined> {
  if (entry.sourceType === "local" || entry.sourceType === "well-known") return undefined;
  try {
    if (entry.ref?.startsWith("-")) return undefined;
    const clone = await upstreamClone(entry);
    const dir = join(clone.dir, entry.skillPath ? dirname(entry.skillPath) : entry.name);
    confine(places(), clone.dir, dir, "compare it with the local copy");
    const localTree = treeSignature(local);
    return localTree === treeSignature(dir) ? localTree : undefined;
  } catch (error) {
    notes.push(
      `could not compare ${entry.name} with ${entry.source} (${errorMessage(error)}), so it is recorded as a fork`,
    );
    return undefined;
  }
}

interface LockCopy {
  entry: LockEntry;
  ref?: string;
  path: string;
  within: string;
  real: string;
  localTree: string;
  addedSource?: Record<string, unknown> & { include: string[] };
}

export function backupPath(within: string, path: string): string {
  if (!lstat(path)?.isDirectory())
    throw new UserError(`${tildify(path)} is not a directory to back up`);
  const real = realpathSync(path);
  if (!inside(within, real) || within === real)
    throw new UserError(`${tildify(path)} is not inside the personal source ${tildify(within)}`);
  return real;
}

function recordFork(imports: Imports, entry: LockEntry) {
  const base =
    entry.commit || (entry.ref && /^[0-9a-f]{40}$/i.test(entry.ref) ? entry.ref : undefined);
  const upstream =
    entry.sourceType === "well-known"
      ? "index"
      : ["git", "github", "gitlab", "local"].includes(entry.sourceType ?? "")
        ? "git"
        : undefined;
  imports.forks[entry.name] = {
    from: entry.source,
    path: entry.skillPath ? dirname(entry.skillPath) : entry.name,
    ...(base === undefined ? {} : { base }),
    ...(upstream === undefined ? {} : { upstream }),
  };
}

/**
 * Turns `skills` lock entries into manifest sources and forks. A local copy with edits becomes a
 * fork; one without edits is an install, which the upstream source links instead. That takes a
 * fetch, so offline, or with a manifest init can't edit, every local copy is a fork.
 */
async function collectImports(
  loaded: LoadedManifest,
  { compare, cacheRoot }: { compare: boolean; cacheRoot: string },
): Promise<{ imports: Imports; candidates: LockCopy[]; localCopies: Set<string> }> {
  const imports: Imports = { sources: [], forks: dict(), unedited: [], notes: [] };
  const candidates: LockCopy[] = [];
  const localCopies = new Set<string>();
  const upstreamClone = upstreamClones(cacheRoot);
  const personal = personalSource(loaded.sources);
  const personalRoot = personal?.kind === "clone" ? personal.path : personal?.local;
  const lockEntries = new Map<string, LockEntry[]>();
  for (const source of loaded.sources)
    if (source.kind === "clone" || source.kind === "local")
      for (const entry of readSkillsLock(
        join(source.kind === "clone" ? source.path : source.local, "skills-lock.json"),
      )) {
        const key = nameKey(entry.name);
        const entries = lockEntries.get(key) ?? [];
        entries.push(entry);
        lockEntries.set(key, entries);
      }
  const forked = new Set(Object.keys(loaded.root.forks).map(nameKey));
  const known = new Set(
    loaded.sources.flatMap((source) =>
      "git" in source
        ? [`git:${gitUrl(source.git)}`]
        : "index" in source
          ? [`index:${source.index}`]
          : [],
    ),
  );
  const grouped = new Map<string, Record<string, unknown> & { include: string[] }>();
  const addSource = (entry: LockEntry, ref?: string) => {
    const spec =
      entry.sourceType === "well-known" ? (entry.sourceUrl ?? entry.source) : entry.source;
    const key = entry.sourceType === "well-known" ? `index:${spec}` : `git:${gitUrl(spec)}`;
    if (known.has(key)) return;
    const groupKey = JSON.stringify([key, ref]);
    const group = grouped.get(groupKey) ?? {
      ...(entry.sourceType === "well-known" ? { index: spec } : { git: spec }),
      ...(ref ? { ref } : {}),
      include: [],
    };
    if (!group.include.includes(entry.name)) group.include.push(entry.name);
    grouped.set(groupKey, group);
    return group;
  };
  for (const [key, entries] of lockEntries) {
    const localEntry =
      personal &&
      entries.find(({ name }) => existsSync(join(personalSkillsDir(personal), name, "SKILL.md")));
    if (!localEntry || !personalRoot) {
      for (const entry of entries) if (entry.sourceType !== "local") addSource(entry);
      continue;
    }
    const local = join(personalSkillsDir(personal), localEntry.name);
    localCopies.add(realpathSync(local));
    if (forked.has(key)) continue;
    if (compare && entries.every((entry) => JSON.stringify(entry) === JSON.stringify(localEntry))) {
      const within = realpathSync(personalRoot);
      let real: string | undefined;
      try {
        real = backupPath(within, local);
      } catch (error) {
        if (!(error instanceof UserError)) throw error;
        imports.notes.push(`${error.message}; the local copy stays in place`);
      }
      const localTree =
        real && (await matchingTree(localEntry, local, upstreamClone, imports.notes));
      if (real && localTree) {
        const ref = localEntry.ref || undefined;
        candidates.push({
          entry: localEntry,
          ref,
          path: local,
          within,
          real,
          localTree,
          addedSource: addSource(localEntry, ref),
        });
        continue;
      }
    }
    for (const entry of [localEntry, ...entries.filter((entry) => entry !== localEntry)]) {
      if (entry.sourceType === "local" && !(await hasLocalGitHead(entry.source))) continue;
      if (entry.name === localEntry.name) recordFork(imports, entry);
      else recordFork(imports, { ...entry, name: localEntry.name });
      break;
    }
  }
  // Skills installed globally with `npx skills add -g`, as `skills` itself lists them.
  try {
    const global = await listSkills({ scope: "global", config: { telemetry: false } });
    for (const skill of global.skills) {
      if (!skill.source || !/^[\w.-]+\/[\w.-]+$/.test(skill.source) || segmentProblem(skill.name))
        continue;
      addSource({ name: skill.name, source: skill.source });
    }
  } catch (error) {
    imports.notes.push(`could not read the global skills lock: ${errorMessage(error)}`);
  }
  const ids = new Set(loaded.sources.map((source) => nameKey(source.id)));
  for (const group of grouped.values()) {
    let id = defaultSourceId(group);
    for (let n = 2; ids.has(nameKey(id)); n++) id = `${defaultSourceId(group)}-${n}`;
    ids.add(nameKey(id));
    imports.sources.push(Object.assign(group, { id }));
  }
  return { imports, candidates, localCopies };
}

/** What `planInit` confirms replacements and plans folders with. */
interface PlanStep {
  imports: Imports;
  /** The real paths of the lock's copies that a replacement leaves out of the sync. */
  omitted: Set<string>;
  migrations: Migration[];
  warnings: string[];
}

/**
 * Confirms that the source the preview linked for each of the lock's unedited copies provides it,
 * and plans that copy's backup. A copy whose replacement can't be confirmed stays as a fork. True
 * when any was rejected, so the sync must be planned again without its source.
 */
async function confirmReplacements(
  step: PlanStep,
  {
    candidates,
    winners,
    sources,
    report,
    scratch,
    pendingCopyEdits,
  }: {
    candidates: readonly LockCopy[];
    winners: ReadonlyMap<string, DesiredLink>;
    sources: readonly Source[];
    report: Report;
    scratch: string;
    pendingCopyEdits: boolean;
  },
): Promise<boolean> {
  const { imports, omitted, migrations, warnings } = step;
  let rejected = false;
  const cloneSkills = new Map<string, ReadonlySet<string>>();
  for (const { entry, ref, path, within, real, localTree, addedSource } of candidates) {
    const winner = winners.get(entry.name);
    const source = winner && sources.find(({ id }) => id === winner.source);
    const matches =
      source &&
      "git" in source &&
      gitUrl(source.git) === gitUrl(entry.source) &&
      (!ref || source.ref === ref);
    const commit = source && report.sources.find(({ id }) => id === source.id)?.to;
    if (matches && commit && source.kind === "clone" && !cloneSkills.has(source.id)) {
      const probe = mkdtempSync(join(scratch, "replacement-"));
      try {
        cloneSkills.set(source.id, await confirmCloneSkills(places(), source, probe, commit));
      } catch (error) {
        cloneSkills.set(source.id, new Set());
        warnings.push(`${source.id}: could not verify the working clone: ${errorMessage(error)}`);
      }
    }
    if (
      matches &&
      commit &&
      (source.kind !== "clone" || cloneSkills.get(source.id)?.has(entry.name))
    ) {
      imports.unedited.push({ name: entry.name, path, from: entry.source });
      migrations.push({
        kind: "backup",
        path,
        within,
        replacement: {
          name: entry.name,
          source: source.id,
          commit: source.kind === "git" && !source.ref ? undefined : commit,
          localTree,
        },
        reason: `it has no edits, so ${entry.source} links ${entry.name} instead; commit its removal`,
      });
      continue;
    }
    rejected = true;
    omitted.delete(real);
    if (addedSource)
      addedSource.include = addedSource.include.filter((name) => name !== entry.name);
    if (pendingCopyEdits) {
      warnings.push(
        `${entry.name} stays in place while copy edits are pending; rerun init after the edits are adopted to check its replacement`,
      );
      continue;
    }
    recordFork(imports, entry);
    imports.notes.push(
      `${entry.name} stays in place as a fork: the configured upstream could not be confirmed to link a replacement`,
    );
  }
  return rejected;
}

/**
 * Plans what happens to each entry of the agents' skill folders: backed up when the manifest
 * provides it, adopted into the personal source, unlinked, or kept with a warning.
 */
async function planFolders(
  step: PlanStep,
  {
    loaded,
    provided,
    localCopies,
  }: { loaded: LoadedManifest; provided: ReadonlySet<string>; localCopies: ReadonlySet<string> },
) {
  const { omitted, migrations, warnings } = step;
  const targets = (await agentTargets(loaded.root.agents)).map((target) => target.dir);
  const deprecated = codexDeprecatedDir();
  const folders = targets.includes(deprecated) ? targets : [...targets, deprecated];
  const before = new Set(folders.flatMap(entries));
  const personal = personalSource(loaded.sources);
  let adoptInto = personal?.adopt ? personalSkillsDir(personal) : undefined;
  // Skills are adopted into a working clone only once it is one: init clones it first, and a
  // folder there that is not a clone gets nothing, since sync could never update it.
  const cloneFirst =
    personal?.kind === "clone" && !existsSync(join(personal.path, ".git")) ? personal : undefined;
  if (adoptInto && cloneFirst && existsSync(cloneFirst.path)) {
    warnings.push(
      `${tildify(cloneFirst.path)} exists and is not a git repository, so nothing is adopted into it; move it away and run init again to clone ${cloneFirst.git} there`,
    );
    adoptInto = undefined;
  }
  const within = personal?.kind === "clone" ? personal.path : undefined;
  if (adoptInto && within)
    try {
      confine(places(), within, adoptInto, "adopt into it");
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      warnings.push(`${error.message}; the skills there stay where they are`);
      adoptInto = undefined;
    }
  const kept = new Set<string>();
  const adopted = new Set<string>();

  const handleReal = (path: string, name: string, removeEvenIfKept: boolean) => {
    const real = localCopies.size > 0 ? realpathSync(path) : path;
    if (localCopies.has(real)) {
      if (!omitted.has(real)) kept.add(name);
      return;
    }
    const hasSkill = existsSync(join(path, "SKILL.md"));
    if (provided.has(name)) {
      migrations.push({ kind: "backup", path, reason: `the manifest provides ${name}` });
    } else if (hasSkill && adoptInto && !lstat(join(adoptInto, name)) && !adopted.has(name)) {
      migrations.push({ kind: "adopt", path, to: join(adoptInto, name), within });
      adopted.add(name);
    } else if (removeEvenIfKept && adopted.has(name)) {
      migrations.push({ kind: "backup", path, reason: `${name} ${ADOPTED_ELSEWHERE}` });
    } else {
      kept.add(name);
      warnings.push(
        `${tildify(path)} stays: ${hasSkill ? "no source provides it and there is no adopt source" : "it has no SKILL.md"}`,
      );
    }
  };

  for (const dir of folders) {
    const stat = lstat(dir);
    if (!stat) continue;
    const isDeprecated = dir === deprecated && !targets.includes(deprecated);
    if (stat.isSymbolicLink()) {
      // A link to another agent folder shows that folder's skills, which this plan already counts.
      if (aliasOf(dir)) continue;
      const target = linkTarget(dir);
      migrations.push({ kind: "unfold", dir, target });
      for (const name of entries(dir)) if (!provided.has(name)) kept.delete(name);
      continue;
    }
    const ours = new Set(Object.keys(readTargetManifest(places(), dir).links));
    for (const name of entries(dir)) {
      const path = join(dir, name);
      const entry = lstat(path);
      if (!entry || ours.has(name)) continue;
      if (entry.isSymbolicLink()) {
        // The manifest links it again (into an agent folder, never into Codex's old one).
        if (provided.has(name)) migrations.push({ kind: "unlink", path, target: linkTarget(path) });
        else {
          kept.add(name);
          warnings.push(
            `${tildify(path)} stays: it links to ${tildify(linkTarget(path))}, which no source provides`,
          );
        }
        continue;
      }
      if (entry.isDirectory()) handleReal(path, name, isDeprecated);
      else kept.add(name);
    }
  }
  if (adopted.size > 0 && cloneFirst)
    migrations.unshift({
      kind: "clone",
      source: cloneFirst.id,
      git: cloneFirst.git,
      ...(cloneFirst.ref ? { ref: cloneFirst.ref } : {}),
      path: cloneFirst.path,
    });
  return { before, kept, adopted };
}

export async function planInit(
  spec: string,
  {
    offline = false,
    dryRun = false,
    copy = false,
    checkout,
  }: {
    offline?: boolean;
    dryRun?: boolean;
    copy?: boolean;
    checkout?: ReturnType<typeof manifestCheckoutRoute>["checkout"];
  } = {},
): Promise<InitPlan> {
  const scratch = mkdtempSync(join(tmpdir(), "fleetrc-init-"));
  try {
    // A dry run fetches a remote manifest into a scratch folder, so it leaves the state folder alone.
    const cache = dryRun ? { cacheRoot: join(scratch, "manifests") } : { checkout };
    const manifestFile = await locateManifest(spec, { offline, ...cache });
    const loaded = await loadManifest(spec, { offline, ...cache });
    const { imports, candidates, localCopies } = await collectImports(loaded, {
      compare: !offline && !remoteManifest(spec),
      cacheRoot: dryRun ? join(scratch, "forks") : join(paths.cache(), "forks"),
    });
    // Plan the sync against the manifest as it will be once the imports are added.
    const raw = readJsonFile(manifestFile);
    if (!isRecord(raw)) throw new Error(`${manifestFile} is not a JSON object`);
    const planManifest = (): LoadedManifest => {
      const root = parseManifest(manifestFile, {
        ...raw,
        sources: [...(Array.isArray(raw.sources) ? raw.sources : []), ...imports.sources],
        forks: { ...(isRecord(raw.forks) ? raw.forks : {}), ...imports.forks },
      });
      return {
        root,
        sources: [
          ...root.sources,
          ...loaded.sources.filter((source) => source.origin !== manifestFile),
        ],
        warnings: loaded.warnings,
        failed: loaded.failed,
      };
    };
    const augmented = planManifest();
    const omitted = new Set(candidates.map((candidate) => candidate.real));
    const winners = new Map<string, DesiredLink>();
    let pendingCopyEdits = false;
    const omit = (dir: string) =>
      omitted.size > 0 && existsSync(dir) && omitted.has(realpathSync(dir));
    const previewSkills =
      candidates.length === 0
        ? undefined
        : {
            omit,
            inspectConfirmed: (links: readonly DesiredLink[], pending: boolean) => {
              pendingCopyEdits = pending;
              for (const link of links) winners.set(link.name, link);
            },
          };
    let report = await syncManifest({
      loaded: augmented,
      dryRun: true,
      offline,
      copy,
      previewSkills,
    });
    const migrations: Migration[] = [];
    const warnings: string[] = [];
    const step: PlanStep = { imports, omitted, migrations, warnings };
    const rejected = await confirmReplacements(step, {
      candidates,
      winners,
      sources: augmented.sources,
      report,
      scratch,
      pendingCopyEdits,
    });
    if (rejected) {
      imports.sources = imports.sources.filter(
        (source) => !Array.isArray(source.include) || source.include.length > 0,
      );
      report = await syncManifest({
        loaded: planManifest(),
        dryRun: true,
        offline,
        copy,
        previewSkills: { omit },
      });
    }
    report.manifest = manifestName(spec, manifestFile);
    const provided = new Set(report.skills.names);
    warnings.push(...report.warnings);
    const { before, kept, adopted } = await planFolders(step, { loaded, provided, localCopies });
    // A name that only lived in Codex's old folder and was unlinked there is lost unless something else keeps it.
    const after = new Set([...provided, ...kept, ...adopted]);
    const lost = [...before].filter((name) => !after.has(name)).sort();
    return {
      manifestSpec: spec,
      // A dry run's copy of a remote manifest is gone when this returns.
      manifestFile: dryRun && remoteManifest(spec) ? spec : manifestFile,
      editable: !remoteManifest(spec),
      before: [...before].sort(),
      after: [...after].sort(),
      lost,
      migrations,
      imports,
      kept: [...kept].sort(),
      sync: report,
      warnings,
      timer: augmented.root.timer,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The plan as text. `errors: false` leaves out the sync's errors, for when the real sync prints them next. */
export function formatPlan(plan: InitPlan, { errors = true } = {}): string {
  const lines = [
    `fleetrc init: manifest ${plan.editable ? tildify(plan.manifestFile) : plan.manifestSpec}`,
  ];
  for (const migration of plan.migrations) {
    switch (migration.kind) {
      case "clone":
        lines.push(
          `  clone ${migration.git} into ${tildify(migration.path)} (${migration.source}), before adopting skills into it`,
        );
        break;
      case "unfold":
        lines.push(
          `  replace the link ${tildify(migration.dir)} -> ${tildify(migration.target)} with one link per skill`,
        );
        break;
      case "unlink":
        lines.push(`  remove the link ${tildify(migration.path)} -> ${tildify(migration.target)}`);
        break;
      case "backup":
        lines.push(`  move ${tildify(migration.path)} to the backup folder (${migration.reason})`);
        break;
      case "adopt":
        lines.push(`  adopt ${tildify(migration.path)} into ${tildify(migration.to)}`);
        break;
      default: {
        const exhaustive: never = migration;
        return exhaustive;
      }
    }
  }
  for (const source of plan.imports.sources)
    lines.push(`  add source from skills-lock.json: ${JSON.stringify(source)}`);
  for (const [name, fork] of Object.entries(plan.imports.forks))
    lines.push(
      `  record fork ${name}: ${fork.from} ${fork.path}${fork.base === undefined ? "" : ` at ${fork.base}`}`,
    );
  lines.push(
    `  link ${plan.sync.skills.total} skills into ${plan.sync.targets.length} agent folders: ${plan.sync.targets.map((target) => tildify(target.dir)).join(", ")}`,
  );
  for (const shadow of plan.sync.shadowed)
    lines.push(`  shadowed: ${shadow.skill} from ${shadow.loser} (${shadow.winner} wins)`);
  for (const reason of plan.sync.previewLimitations ?? [])
    lines.push(`  preview incomplete: ${reason}`);
  if (errors) for (const error of plan.sync.errors) lines.push(`  error: ${error}`);
  for (const warning of new Set(plan.warnings)) lines.push(`  warning: ${warning}`);
  lines.push(
    `  skill names: ${plan.before.length} before, ${plan.after.length} after${plan.lost.length ? `; LOST: ${plan.lost.join(", ")}` : "; none lost"}`,
  );
  lines.push(`  names after: ${plan.after.join(", ")}`);
  return lines.join("\n");
}
