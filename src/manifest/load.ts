import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { type Source, teamGitProblem, teamUrlProblem, type VendoredSource } from "skillrc/sync";
import {
  editJsonText,
  errorMessage,
  fetchClone,
  gitUrl,
  isRecord,
  nameKey,
  readJson,
  readJsonFile,
  registryUrl,
  urlOrigin,
  writeJson,
  tildify,
} from "skillrc/io";
import { places } from "../paths.ts";
import {
  type LoadedManifest,
  type LocateOptions,
  cachedUrl,
  checkoutKey,
  checkoutRoute,
  checkoutUrls,
  locate,
  locateManifest,
  manifestCheckoutRoute,
  policyCacheRoot,
  policyCacheRoots,
  remoteManifest,
  saveCheckoutSlots,
  slotRoot,
  validatedSlots,
} from "./locate.ts";
import { type Manifest, ManifestBoundaryError, ManifestError, parseManifest } from "./parse.ts";

/** Validate separately, but keep each working checkout whose revision has not changed. */
export async function stagePolicyManifest(spec: string, savedSpec: string) {
  const root = policyCacheRoot(spec, savedSpec);
  const active = validatedSlots(root);
  const slots = new Map(active);
  const saved = remoteManifest(savedSpec);
  const savedUrl = saved && gitUrl(saved.repo);
  if (policyCacheRoots(savedSpec).includes(root) && active.size === 0) slots.set("*", "shared");
  const loaded = await loadManifest(spec, {
    checkout: async (url, ref, _cacheRoot, options) => {
      const urls = checkoutUrls(url);
      const previousUrls =
        savedUrl && urls.includes(savedUrl) && saved.ref === ref ? checkoutUrls(savedUrl) : urls;
      const previous = checkoutRoute(previousUrls, ref, root, active, slots.get("*"));
      const staging = previous?.slot === "a" ? "b" : "a";
      const stagingRoot = slotRoot(root, staging);
      const stagingUrls = urls.filter((alias) => active.get(checkoutKey(alias, ref)) !== staging);
      const cacheUrl = cachedUrl(stagingUrls, ref, stagingRoot);
      const candidate = await fetchClone(places(), url, ref, stagingRoot, {
        ...options,
        cacheUrl,
      });
      for (const alias of urls) slots.delete(checkoutKey(alias, ref));
      if (previous) {
        const current = await fetchClone(places(), url, ref, slotRoot(root, previous.slot), {
          offline: true,
          cacheUrl: previous.cacheUrl,
        }).catch(() => undefined);
        if (current?.commit === candidate.commit) {
          slots.set(checkoutKey(previous.cacheUrl, ref), previous.slot);
          return current;
        }
      }
      slots.set(checkoutKey(cacheUrl, ref), staging);
      return candidate;
    },
  });
  return {
    loaded,
    accept: () => saveCheckoutSlots(root, slots),
  };
}

/** Why a team manifest may not declare this source, or undefined when it may. */
async function teamSourceProblem(source: VendoredSource): Promise<string | undefined> {
  switch (source.kind) {
    case "git":
      return teamGitProblem(source.git);
    case "index":
      return teamUrlProblem(source.index);
    case "npm":
      // Without a registry, the package comes from the registry the user configured.
      return source.registry === undefined ? undefined : teamUrlProblem(source.registry);
  }
}

/** Reads and validates a manifest file; `prepare` may change its JSON first. */
function readManifestFile(
  file: string,
  { extended = false, prepare }: { extended?: boolean; prepare?: (raw: unknown) => void } = {},
): Manifest {
  if (!existsSync(file)) throw new ManifestError(`${file}: no such manifest`);
  let raw: unknown;
  try {
    raw = readJsonFile(file);
  } catch (error) {
    throw new ManifestError(`${file}: ${errorMessage(error)}`);
  }
  prepare?.(raw);
  return parseManifest(file, raw, { extended });
}

/**
 * Fields a source may set only in the root manifest, which an extended one's sources lose, with
 * why: each lets whoever pushes to the source run code or read files on this machine.
 */
const ROOT_ONLY_SOURCE_KEYS = {
  followLinks: "only the root manifest can follow links out of a source",
  mcp: "only the root manifest can add MCP servers, since each one runs a command",
  agentHooks: "only the root manifest can add hooks, since each one runs a command",
} as const;

/**
 * What the `extends` entries on one path from the root to a manifest leave out: every entry's
 * `exclude` and `excludeSources` on the path count, and `via` is the root's entry it starts at.
 */
interface Through {
  via: number;
  exclude: string[];
  excludeSources: Set<string>;
}

/** A manifest the root extends, read once, with every path it was reached by. */
interface Extended {
  manifest: Manifest;
  parent: string;
  paths: Through[];
  /** A key for each of `paths` and the folder it came in, since diamonds multiply the paths. */
  seen: Set<string>;
}

/**
 * Reads a manifest the root extends without the fields only the root may set, with a warning for
 * each it had: its fleet, bins and sources' ROOT_ONLY_SOURCE_KEYS before it parses, then its
 * hooks, hub and report.
 */
function readExtendedManifest(file: string, parent: string, warnings: string[]): Manifest {
  const dropped = { fleet: false, bins: false };
  const team = readManifestFile(file, {
    extended: true,
    prepare: (raw) => {
      if (!isRecord(raw)) return;
      dropped.fleet =
        raw.fleet !== undefined && (!Array.isArray(raw.fleet) || raw.fleet.length > 0);
      delete raw.fleet;
      dropped.bins = raw.bins !== undefined && (!Array.isArray(raw.bins) || raw.bins.length > 0);
      delete raw.bins;
      if (!Array.isArray(raw.sources)) return;
      for (const [i, source] of raw.sources.entries()) {
        if (!isRecord(source)) continue;
        for (const [key, why] of Object.entries(ROOT_ONLY_SOURCE_KEYS)) {
          if (source[key] === undefined) continue;
          delete source[key];
          warnings.push(
            `extends ${parent}: ignored "${key}" of source "${typeof source.id === "string" ? source.id : `sources[${i}]`}"; ${why}`,
          );
        }
      }
    },
  });
  const ignored = [
    team.hooks.length > 0 && "hooks",
    dropped.fleet && "fleet",
    team.hub && "hub",
    team.report && "report",
    dropped.bins && "bins",
  ].filter(Boolean);
  if (ignored.length > 0)
    warnings.push(
      `extends ${parent}: ignored ${ignored.join(", ")}; only the root manifest can run commands, name machines or say what to install`,
    );
  return team;
}

/**
 * Adds an extended manifest's sources. A manifest reached by several paths gets what any of them
 * leaves out: a source one path excludes is left out, and a skill's exclusions are those of every
 * path. A source that names a folder, breaks a team rule or repeats an id is left out with a warning.
 */
async function addExtendedSources(
  { manifest: team, parent, paths: through }: Extended,
  {
    sources,
    ids,
    tokenOrigins,
    warnings,
  }: {
    sources: Source[];
    ids: Set<string>;
    tokenOrigins: ReadonlySet<string | undefined>;
    warnings: string[];
  },
) {
  if (team.sources.length === 0) return;
  // Merged once for all the sources, since nested diamonds reach a manifest by thousands of paths.
  const excludeSources = new Set<string>();
  const exclude = new Set<string>();
  for (const filter of through) {
    for (const id of filter.excludeSources) excludeSources.add(id);
    for (const skill of filter.exclude) exclude.add(skill);
  }
  for (const source of team.sources) {
    if (excludeSources.has(nameKey(source.id))) continue;
    source.via = through[0]!.via;
    if (exclude.size > 0) source.exclude = [...new Set([...(source.exclude ?? []), ...exclude])];
    if (source.kind === "clone" || source.kind === "local") {
      warnings.push(
        `extends ${parent}: ignored source "${source.id}"; only the root manifest can name a folder on this machine (${source.kind === "clone" ? "path" : "local"})`,
      );
      continue;
    }
    const problem = await teamSourceProblem(source);
    if (problem) {
      warnings.push(`extends ${parent}: ignored source "${source.id}"; ${problem}`);
      continue;
    }
    if (ids.has(nameKey(source.id))) {
      warnings.push(
        `extends ${parent}: source "${source.id}" is already declared; the first one is used`,
      );
      continue;
    }
    ids.add(nameKey(source.id));
    if (source.kind === "npm")
      source.sendToken = !source.registry || tokenOrigins.has(urlOrigin(source.registry));
    sources.push(source);
  }
}

/** How a manifest's repositories are read, the root's and those it extends alike. */
const loadOptions = (
  spec: string,
  { cacheRoot, offline = false, readOnly = false, checkout }: LocateOptions,
) => ({
  cacheRoot,
  offline,
  readOnly,
  checkout:
    checkout ?? (cacheRoot === undefined ? manifestCheckoutRoute(spec).checkout : undefined),
});

/**
 * The root manifest alone, for a command that uses none of its sources: each manifest it extends
 * costs a lookup, and each of their git sources a git process.
 */
export async function loadRootManifest(
  spec: string,
  options: LocateOptions = {},
): Promise<Manifest> {
  return readManifestFile(await locateManifest(spec, loadOptions(spec, options)));
}

/**
 * Loads the root manifest and everything it extends. Extended manifests add sources only:
 * their hooks, fleet, hub and report are dropped, so a team manifest cannot run commands
 * on a teammate's machine.
 */
export async function loadManifest(
  spec: string,
  options: LocateOptions = {},
): Promise<LoadedManifest> {
  const resolved = loadOptions(spec, options);
  return loadExtended(await loadRootManifest(spec, resolved), resolved);
}

/** The sources of an already parsed root manifest and of everything it extends, as `loadManifest` reads them. */
export async function loadExtended(
  root: Manifest,
  options: LocateOptions & { offline: boolean; readOnly: boolean },
): Promise<LoadedManifest> {
  const rootFile = root.file;
  const warnings: string[] = [];
  const failures: { parent: string; refusedEntry?: string }[] = [];
  const loadedEntries = new Set<string>();
  const sources = [...root.sources];
  const ids = new Set(sources.map((source) => nameKey(source.id)));
  // NPM_TOKEN goes to the registry the user configured and to registries the root manifest names.
  const tokenOrigins = new Set([
    urlOrigin(registryUrl(undefined)),
    ...root.sources.flatMap((source) =>
      source.kind === "npm" && source.registry ? [urlOrigin(source.registry)] : [],
    ),
  ]);
  /** Each manifest extended, once, with every path it was reached by, in the order first reached. */
  const extended = new Map<string, Extended>();
  /** Where each `extends` entry led, by manifest, index and boundary; null when it failed. */
  const located = new Map<string, { file: string; root: string } | null>();
  const unreadable = new Set<string>();
  /**
   * `within` is the folder an extended manifest came in, which its own `extends` stays in; `path`
   * is the manifests on the way to it, so a cycle ends.
   */
  const visit = async (
    manifest: Manifest,
    through: Through | undefined,
    within: string | undefined,
    path: readonly string[],
  ) => {
    for (const [i, entry] of manifest.extends.entries()) {
      const parent = entry.manifest;
      const filter: Through = {
        via: through?.via ?? i,
        exclude: [...new Set([...(through?.exclude ?? []), ...entry.exclude])],
        excludeSources: new Set([
          ...(through?.excludeSources ?? []),
          ...entry.excludeSources.map(nameKey),
        ]),
      };
      const entryKey = `${manifest.file}\0${i}`;
      const key = `${entryKey}\0${within ?? ""}`;
      let at = located.get(key);
      if (at === undefined) {
        try {
          at = await locate(parent, {
            ...options,
            base: dirname(manifest.file),
            // An extended manifest's own `extends` follows the rules of its sources.
            ...(within === undefined ? {} : { team: { within } }),
          });
        } catch (error) {
          warnings.push(`extends ${parent}: ${errorMessage(error)}`);
          failures.push({
            parent,
            ...(error instanceof ManifestBoundaryError ? { refusedEntry: entryKey } : {}),
          });
          at = null;
        }
        located.set(key, at);
      }
      if (!at || unreadable.has(at.file)) continue;
      if (at.file === rootFile || path.includes(at.file)) {
        loadedEntries.add(entryKey);
        continue;
      }
      let known = extended.get(at.file);
      if (!known) {
        let team: Manifest;
        try {
          team = readExtendedManifest(at.file, parent, warnings);
        } catch (error) {
          warnings.push(`extends ${parent}: ${errorMessage(error)}`);
          failures.push({ parent });
          unreadable.add(at.file);
          continue;
        }
        known = { manifest: team, parent, paths: [], seen: new Set() };
        extended.set(at.file, known);
      }
      loadedEntries.add(entryKey);
      const boundary = at.root;
      const pathKey = JSON.stringify([
        boundary,
        filter.via,
        filter.exclude,
        [...filter.excludeSources],
      ]);
      if (known.seen.has(pathKey)) continue;
      known.seen.add(pathKey);
      known.paths.push(filter);
      await visit(known.manifest, filter, boundary, [...path, at.file]);
    }
  };
  await visit(root, undefined, undefined, []);
  for (const team of extended.values())
    await addExtendedSources(team, { sources, ids, tokenOrigins, warnings });
  const failed = failures
    .filter(({ refusedEntry }) => refusedEntry === undefined || !loadedEntries.has(refusedEntry))
    .map(({ parent }) => parent);
  return { root, sources, warnings, failed };
}

/**
 * Reads, changes and writes back the root manifest's JSON, keeping fields fleetrc does not know.
 * Only the parts that change are rewritten, so the file keeps its layout; a file the text edit
 * can't follow is written out whole. A dry run checks that the changed manifest is valid and
 * writes nothing.
 */
export function editManifest(
  file: string,
  change: (raw: Record<string, unknown>) => void,
  { dryRun = false } = {},
) {
  const raw = readJson(file);
  if (!isRecord(raw)) throw new ManifestError(`${file}: the manifest must be a JSON object`);
  const before = readJson(file);
  change(raw);
  parseManifest(file, raw);
  if (dryRun) return;
  const notes: string[] = [];
  const edited = editJsonText(readFileSync(file, "utf8"), before, raw, notes);
  for (const note of notes) process.stderr.write(`fleetrc: ${tildify(file)}: ${note}\n`);
  if (edited === undefined) {
    writeJson(file, raw);
    return;
  }
  const temp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(temp, edited);
  renameSync(temp, file);
}
