import { basename, dirname } from "node:path";
import { distance } from "fastest-levenshtein";
import {
  FILE_KINDS,
  type FileSpecs,
  type Fork,
  getSupportedAgents,
  type Hook,
  ITEM_KINDS,
  type PlanRoot,
  type Source,
  type SourceCommon,
} from "skillrc/sync";
import {
  dict,
  isRecord,
  MAX_GLOB_LENGTH,
  nameKey,
  sourceIdProblem,
  splitHookPattern,
  expandPath,
} from "skillrc/io";
import { isTag, tagProblem } from "fleethosts";
import { cronProblem, timeZoneProblem } from "../timer.ts";
import { HOOK_AGENTS } from "whohosts/hooks";
import { agentsWith, defaultAgents } from "../kinds.ts";
import type { Bin } from "../bins.ts";
import { ManifestError } from "../errors.ts";

export { ManifestError };

/** A manifest `extends` names, and what the extending manifest leaves out of it. */
interface Extends {
  manifest: string;
  /** Skill names left out of every source it (and what it extends) declares. */
  exclude: string[];
  /** Source ids left out. */
  excludeSources: string[];
}

export interface Manifest extends PlanRoot {
  extends: Extends[];
  fleet: string[];
  timer: { cron: string; timeZone?: string };
  bins: Bin[];
}

export class ManifestBoundaryError extends ManifestError {}

const SOURCE_KEYS = new Set([
  "id",
  "git",
  "ref",
  "path",
  "index",
  "npm",
  "registry",
  "local",
  "skills",
  "include",
  "exclude",
  "update",
  "adopt",
  "followLinks",
  ...ITEM_KINDS,
]);
const ROOT_KEYS = new Set([
  "$schema",
  "extends",
  "agents",
  "sources",
  "forks",
  "hooks",
  "fleet",
  "hub",
  "report",
  "timer",
  "bins",
]);

/** The manifest's `agents`: "all", or a list of agent ids `fleetrc agents` knows. */
function agentsField(file: string, value: unknown): "all" | string[] {
  const agents = value ?? "all";
  if (agents === "all") return "all";
  const ids = stringList(file, "agents", agents) ?? fail(file, "agents", 'must be "all" or a list');
  const known = agentIds();
  const unknown = ids.filter((id) => !known.includes(id));
  if (unknown.length > 0) {
    const near = closest(unknown[0]!, known);
    fail(
      file,
      "agents",
      `names ${unknown.map((id) => `"${id}"`).join(", ")}, which ${unknown.length === 1 ? "is not an agent id" : "are not agent ids"}${near ? ` (did you mean "${near}"?)` : ""}; \`fleetrc agents\` lists the ids`,
    );
  }
  return ids;
}

function fail(file: string, at: string, message: string): never {
  throw new ManifestError(`${file}: ${at} ${message}`);
}

function stringList(file: string, at: string, value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string"))
    fail(file, at, "must be an array of strings");
  return value;
}

/** SSH hosts, checked when fleet runs, and `tag:` entries, checked here. */
function fleetList(file: string, value: unknown): string[] {
  const fleet = stringList(file, "fleet", value) ?? [];
  fleet.forEach((entry, i) => {
    const problem = isTag(entry) ? tagProblem(entry) : undefined;
    if (problem) fail(file, `fleet[${i}]`, problem);
  });
  return fleet;
}

/** `bins`: command names, or `{ "name", "fix" }` to say what installs one. */
function binsList(file: string, value: unknown): Bin[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail(file, "bins", "must be an array");
  return value.map((entry, i): Bin => {
    const at = `bins[${i}]`;
    const bin: Bin =
      typeof entry === "string"
        ? { name: entry }
        : isRecord(entry)
          ? {
              name:
                optionalString(file, `${at}.name`, entry.name) ??
                fail(file, `${at}.name`, "is required"),
              fix: optionalString(file, `${at}.fix`, entry.fix),
            }
          : fail(file, at, "must be a command name or an object");
    if (isRecord(entry))
      for (const key of Object.keys(entry))
        if (key !== "name" && key !== "fix") fail(file, `${at}.${key}`, "is not a bins field");
    if (!/^[^\\/\s]+$/.test(bin.name))
      fail(file, at, `"${bin.name}" must be a command name, with no space or slash`);
    return bin;
  });
}

function optionalString(file: string, at: string, value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value === "") fail(file, at, "must be a non-empty string");
  return value;
}

/** A `skills` glob stays inside its source: relative, with no `..` folder. */
function skillsGlob(file: string, at: string, value: unknown): string | undefined {
  const glob = optionalString(file, at, value);
  if (glob === undefined) return undefined;
  if (glob.length > MAX_GLOB_LENGTH)
    fail(file, at, `must not exceed ${MAX_GLOB_LENGTH} UTF-16 code units`);
  if (/^[/\\]|^[A-Za-z]:/.test(glob)) fail(file, at, `"${glob}" must be relative to the source`);
  if (glob.split(/[/\\]/).includes("..")) fail(file, at, `"${glob}" must not leave the source`);
  return glob;
}

/**
 * A source's `instructions`, `subagents` and `commands`: a glob for the agents a string goes to
 * (`defaultAgents`), or an object of globs by agent id. Nothing is translated, so each agent named
 * must read that kind.
 */
function fileSpecs(file: string, at: string, raw: Record<string, unknown>): FileSpecs | undefined {
  const out: FileSpecs = {};
  for (const kind of FILE_KINDS) {
    // doctor-disable-next-line typescript/boundaries/no-inherited-key-lookup -- the key comes from a closed set of this table's own names
    const value = raw[kind];
    if (value === undefined) continue;
    if (typeof value === "string") {
      const glob = skillsGlob(file, `${at}.${kind}`, value)!;
      out[kind] = dict(defaultAgents(kind).map((agent) => [agent, glob]));
      continue;
    }
    if (!isRecord(value) || Object.keys(value).length === 0)
      fail(file, `${at}.${kind}`, "must be a glob or an object of globs by agent id");
    const readers = agentsWith(kind);
    const specs = dict<string>();
    for (const [agent, glob] of Object.entries(value)) {
      if (!readers.includes(agent)) {
        const known = agentIds().includes(agent);
        fail(
          file,
          `${at}.${kind}.${agent}`,
          known
            ? `names an agent fleetrc links no ${kind} into; ${kind} go to ${readers.join(", ")}`
            : `is not an agent id${closest(agent, readers) ? ` (did you mean "${closest(agent, readers)}"?)` : ""}; ${kind} go to ${readers.join(", ")}`,
        );
      }
      specs[agent] = skillsGlob(file, `${at}.${kind}.${agent}`, glob)!;
    }
    out[kind] = specs;
  }
  const mcp = raw.mcp;
  if (mcp !== undefined) {
    if (typeof mcp !== "string")
      fail(file, `${at}.mcp`, 'must be the path of a file with an "mcpServers" object');
    out.mcp = dict([["*", skillsGlob(file, `${at}.mcp`, mcp)!]]);
  }
  const hooks = raw.agentHooks;
  if (hooks !== undefined) {
    if (typeof hooks === "string")
      out.agentHooks = dict([["claude-code", skillsGlob(file, `${at}.agentHooks`, hooks)!]]);
    else {
      if (!isRecord(hooks) || Object.keys(hooks).length === 0)
        fail(file, `${at}.agentHooks`, "must be a path, or an object of paths by agent id");
      const specs = dict<string>();
      for (const [agent, path] of Object.entries(hooks)) {
        if (!HOOK_AGENTS.some((known) => known === agent))
          fail(
            file,
            `${at}.agentHooks.${agent}`,
            `names an agent fleetrc syncs no hooks for; hooks go to ${HOOK_AGENTS.join(", ")}`,
          );
        specs[agent] = skillsGlob(file, `${at}.agentHooks.${agent}`, path)!;
      }
      out.agentHooks = specs;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** git reads a URL, path or ref that starts with `-` as an option. */
function notOption(file: string, at: string, value: string | undefined): string | undefined {
  if (value?.startsWith("-")) fail(file, at, `"${value}" must not start with "-"`);
  return value;
}

/** The id a source gets when the manifest does not name one. */
export function defaultSourceId(raw: Record<string, unknown>): string {
  const spec = [raw.git, raw.index, raw.npm, raw.local].find((value) => typeof value === "string");
  if (typeof spec !== "string") return "source";
  if (raw.index !== undefined) {
    try {
      return new URL(spec).hostname.split(".")[0] ?? "index";
    } catch {
      return "index";
    }
  }
  if (raw.npm !== undefined) return spec.replace(/^@/, "").replace(/@.*$/, "").replace(/\//g, "-");
  return basename(spec.replace(/\.git$/, "").replace(/[\\/]+$/, "")) || "source";
}

function parseSource(file: string, at: string, raw: unknown, base: string): Source {
  if (!isRecord(raw)) fail(file, at, "must be an object");
  for (const key of Object.keys(raw))
    if (!SOURCE_KEYS.has(key)) fail(file, `${at}.${key}`, "is not a source field");
  const kinds = (["git", "index", "npm", "local"] as const).filter((key) => raw[key] !== undefined);
  if (kinds.length !== 1) fail(file, at, "needs exactly one of git, index, npm or local");
  const id = optionalString(file, `${at}.id`, raw.id) ?? defaultSourceId(raw);
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id))
    fail(file, `${at}.id`, `"${id}" may only use letters, digits, ".", "_" and "-"`);
  const idProblem = sourceIdProblem(id);
  if (idProblem) fail(file, `${at}.id`, `"${id}" ${idProblem}`);
  const update = raw.update ?? "auto";
  if (update !== "auto" && update !== "review")
    fail(file, `${at}.update`, 'must be "auto" or "review"');
  for (const key of ["adopt", "followLinks"])
    if (raw[key] !== undefined && typeof raw[key] !== "boolean")
      fail(file, `${at}.${key}`, "must be a boolean");
  const common: SourceCommon = {
    id,
    update,
    origin: file,
    skills: skillsGlob(file, `${at}.skills`, raw.skills),
    include: stringList(file, `${at}.include`, raw.include),
    exclude: stringList(file, `${at}.exclude`, raw.exclude),
  };
  const files = fileSpecs(file, at, raw);
  if (files) common.files = files;
  const ref = notOption(file, `${at}.ref`, optionalString(file, `${at}.ref`, raw.ref));
  const kind = kinds[0]!;
  const spec = optionalString(file, `${at}.${kind}`, raw[kind])!;
  const onlyFor = (key: string, kinds: string) => {
    if (raw[key] !== undefined) fail(file, `${at}.${key}`, `only applies to ${kinds} sources`);
  };
  switch (kind) {
    case "git": {
      onlyFor("registry", "npm");
      notOption(file, `${at}.git`, spec);
      const path = optionalString(file, `${at}.path`, raw.path);
      if (path)
        return {
          ...common,
          kind: "clone",
          git: spec,
          ref,
          path: expandPath(path, base),
          adopt: raw.adopt === true,
          followLinks: raw.followLinks === true,
        };
      onlyFor("adopt", "git sources with a path, and local");
      onlyFor("followLinks", "git sources with a path");
      return { ...common, kind: "git", git: spec, ref };
    }
    case "index":
      for (const key of ["ref", "path", "registry", "adopt", "followLinks"])
        onlyFor(key, key === "registry" ? "npm" : "git");
      // An index lists skills by name; there are no folders to glob.
      for (const key of ["skills", ...ITEM_KINDS]) onlyFor(key, "git, npm and local");
      try {
        new URL(spec);
      } catch {
        fail(file, `${at}.index`, "must be a URL");
      }
      return { ...common, kind: "index", index: spec };
    case "npm":
      for (const key of ["ref", "path", "adopt", "followLinks"]) onlyFor(key, "git");
      return {
        ...common,
        kind: "npm",
        npm: spec,
        registry: optionalString(file, `${at}.registry`, raw.registry),
        sendToken: true,
      };
    case "local":
      // A folder of the user's own is followed wherever its links lead already.
      for (const key of ["ref", "path", "registry", "followLinks"])
        onlyFor(key, key === "registry" ? "npm" : "git");
      return { ...common, kind: "local", local: expandPath(spec, base), adopt: raw.adopt === true };
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

/** Ids of the agents the `skills` package knows, which `agents` may name. */
const agentIds = () => getSupportedAgents().map((agent) => agent.id);

/** The one of `known` closest to a mistyped `word`, or undefined when none is close. */
export function closest(word: string, known: readonly string[]): string | undefined {
  const best = known
    .map((candidate) => ({ candidate, score: distance(word.toLowerCase(), candidate) }))
    .sort((a, b) => a.score - b.score)[0];
  return best && best.score <= Math.max(2, Math.floor(word.length / 3))
    ? best.candidate
    : undefined;
}

/** `extends`: manifest specs, or `{ "manifest", "exclude", "excludeSources" }` to leave parts out. */
function extendsList(file: string, value: unknown): Extends[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail(file, "extends", "must be an array");
  return value.map((entry, i): Extends => {
    const at = `extends[${i}]`;
    if (typeof entry === "string") {
      if (entry === "") fail(file, at, "must be a non-empty string");
      return { manifest: entry, exclude: [], excludeSources: [] };
    }
    if (!isRecord(entry)) fail(file, at, "must be a manifest spec or an object");
    for (const key of Object.keys(entry))
      if (!["manifest", "exclude", "excludeSources"].includes(key))
        fail(file, `${at}.${key}`, "is not an extends field");
    return {
      manifest:
        optionalString(file, `${at}.manifest`, entry.manifest) ??
        fail(file, `${at}.manifest`, "is required"),
      exclude: stringList(file, `${at}.exclude`, entry.exclude) ?? [],
      excludeSources: stringList(file, `${at}.excludeSources`, entry.excludeSources) ?? [],
    };
  });
}

/** Validates a manifest file's JSON. `base` resolves relative paths. */
export function parseManifest(
  file: string,
  raw: unknown,
  { base = dirname(file), extended = false } = {},
): Manifest {
  if (!isRecord(raw)) fail(file, "the manifest", "must be a JSON object");
  for (const key of Object.keys(raw))
    if (!ROOT_KEYS.has(key)) fail(file, key, "is not a manifest field");
  const agents = agentsField(file, raw.agents);
  const rawSources = raw.sources ?? [];
  if (!Array.isArray(rawSources)) fail(file, "sources", "must be an array");
  const sources = rawSources.map((source, i) => parseSource(file, `sources[${i}]`, source, base));
  const ids = new Map<string, string>();
  for (const source of sources) {
    const seen = ids.get(nameKey(source.id));
    if (seen === source.id) fail(file, "sources", `declare "${source.id}" twice; give one an id`);
    if (seen !== undefined)
      fail(
        file,
        "sources",
        `declare "${seen}" and "${source.id}", which differ only by case or a trailing dot; macOS and Windows keep them in the same folder`,
      );
    ids.set(nameKey(source.id), source.id);
  }
  const forks = dict<Fork>();
  if (raw.forks !== undefined) {
    if (!isRecord(raw.forks)) fail(file, "forks", "must be an object");
    for (const [name, fork] of Object.entries(raw.forks)) {
      if (!isRecord(fork)) fail(file, `forks.${name}`, "must be an object");
      forks[name] = {
        from:
          optionalString(file, `forks.${name}.from`, fork.from) ??
          fail(file, `forks.${name}.from`, "is required"),
        path:
          optionalString(file, `forks.${name}.path`, fork.path) ??
          fail(file, `forks.${name}.path`, "is required"),
      };
      const base = optionalString(file, `forks.${name}.base`, fork.base);
      if (base !== undefined) forks[name].base = base;
      const upstream = fork.upstream;
      if (upstream !== undefined) {
        if (upstream !== "git" && upstream !== "index")
          fail(file, `forks.${name}.upstream`, 'must be "git" or "index"');
        forks[name].upstream = upstream;
      }
    }
  }
  const rawHooks = raw.hooks ?? [];
  if (!Array.isArray(rawHooks)) fail(file, "hooks", "must be an array");
  const hooks = rawHooks.map((hook, i): Hook => {
    if (!isRecord(hook)) fail(file, `hooks[${i}]`, "must be an object");
    const run =
      optionalString(file, `hooks[${i}].run`, hook.run) ??
      fail(file, `hooks[${i}].run`, "is required");
    const on = stringList(file, `hooks[${i}].on`, hook.on) ?? ["*:**"];
    if (!extended) {
      for (const [index, pattern] of on.entries())
        if (splitHookPattern(pattern).glob.length > MAX_GLOB_LENGTH)
          fail(
            file,
            `hooks[${i}].on[${index}]`,
            `glob exceeds ${MAX_GLOB_LENGTH} UTF-16 code units`,
          );
    }
    return {
      name: optionalString(file, `hooks[${i}].name`, hook.name) ?? run,
      run,
      on,
    };
  });
  let report: Manifest["report"];
  if (raw.report !== undefined) {
    if (!isRecord(raw.report)) fail(file, "report", "must be an object");
    report = {
      run:
        optionalString(file, "report.run", raw.report.run) ??
        fail(file, "report.run", "is required"),
    };
  }
  const timer: Manifest["timer"] = { cron: "*/30 * * * *", timeZone: undefined };
  if (raw.timer !== undefined) {
    if (!isRecord(raw.timer)) fail(file, "timer", "must be an object");
    timer.cron = optionalString(file, "timer.cron", raw.timer.cron) ?? timer.cron;
    const cron = cronProblem(timer.cron);
    if (cron) fail(file, "timer.cron", cron);
    timer.timeZone = optionalString(file, "timer.timeZone", raw.timer.timeZone);
    const zone = timer.timeZone === undefined ? undefined : timeZoneProblem(timer.timeZone);
    if (zone) fail(file, "timer.timeZone", zone);
  }
  return {
    file,
    extends: extendsList(file, raw.extends),
    agents,
    sources,
    forks,
    hooks,
    fleet: fleetList(file, raw.fleet),
    hub: optionalString(file, "hub", raw.hub),
    report,
    timer,
    bins: binsList(file, raw.bins),
  };
}
