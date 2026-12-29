import { existsSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isRemoteGit, type Plan, rewriteUrl, teamGitProblem } from "skillrc/sync";
import {
  cloneKey,
  fetchClone,
  gitUrl,
  hasCachedClone,
  inside,
  isCommitRef,
  isRecord,
  readJsonOrNothing,
  sha256,
  splitRepoPath,
  writeJson,
  expandPath,
  tildify,
} from "skillrc/io";
import { git } from "fleethosts/exec";
import { paths, places } from "../paths.ts";
import { tailscaleManifest } from "../tailscale.ts";
import { type Manifest, ManifestBoundaryError, ManifestError } from "./parse.ts";

export interface LoadedManifest extends Plan {
  root: Manifest;
}

/** The folder a repository or project keeps its manifest in. */
const MANIFEST_DIR = ".fleetrc";

/**
 * The manifest file a repository or folder holds when a spec names only the repository or folder,
 * as in `init owner/repo` or `init .`.
 */
export const DEFAULT_MANIFEST = `${MANIFEST_DIR}/manifest.json`;

/** GitHub's `owner/repo` shorthand. */
const GITHUB_SHORTHAND = /^[\w-][\w.-]*\/[\w.-]+$/;

/** `owner/repo`, `github:owner/repo`, `gitlab:group/repo`, or a git URL ending in `.git`. */
const isRepository = (spec: string) =>
  /^(github|gitlab):[^/]/.test(spec) ||
  (GITHUB_SHORTHAND.test(spec) && !spec.endsWith(".json")) ||
  /^(https?|ssh|git|file):\/\/.+\.git\/?$/.test(spec) ||
  /^[\w.-]+@[\w.-]+:.+\.git$/.test(spec);

/** A bare repository, such as a team's `team.git` on a shared drive: a folder of git's own files. */
const isBareRepository = (dir: string) =>
  statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true &&
  statSync(join(dir, "HEAD"), { throwIfNoEntry: false })?.isFile() === true &&
  existsSync(join(dir, "objects")) &&
  existsSync(join(dir, "refs"));

export interface WebPage {
  /** The repository's https URL, which git clones. */
  repo: string;
  kind?: "blob" | "tree";
  ref?: string;
  /** The file (`blob`) or folder (`tree`) inside the repository, when the link names one. */
  path?: string;
}

/**
 * A repository page on GitHub or GitLab, as a browser shows it: the repository, or a `blob` link
 * to a file or a `tree` link to a folder on a branch. A line anchor (`#L3`) or a query
 * (`?plain=1`, `?tab=readme-ov-file`) copied with the link is ignored, and the path and branch are
 * decoded.
 */
export function webPage(spec: string): WebPage | undefined {
  const page =
    spec.match(
      /^(https?:\/\/(?:www\.)?github\.com\/[^/?#]+\/[^/?#]+?)(?:\.git)?(?:\/(blob|tree)\/([^/?#]+)(?:\/([^?#]*?))?)?\/?(?:[?#].*)?$/,
    ) ??
    spec.match(
      /^(https?:\/\/gitlab\.com\/(?:[^/?#]+\/)+?[^/?#]+?)(?:\.git)?(?:\/-\/(blob|tree)\/([^/?#]+)(?:\/([^?#]*?))?)?\/?(?:[?#].*)?$/,
    );
  if (!page) return undefined;
  // The address bar shows `my skills`, but a copied link holds `my%20skills`.
  const [, repo, kind, ref, path] = page.map((part) => part && decoded(part));
  return {
    repo: repo!.replace(/^http:/, "https:").replace("://www.", "://"),
    ...(kind === "blob" || kind === "tree" ? { kind, ref } : {}),
    ...(path ? { path } : {}),
  };
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** A `blob` link names a manifest file, a `tree` link a folder holding `.fleetrc/manifest.json`. */
function webManifest(spec: string): RemoteManifest | undefined {
  const page = webPage(spec);
  if (!page) return undefined;
  const { repo, kind, ref, path } = page;
  const file =
    kind === "blob" && path ? path : path ? `${path}/${DEFAULT_MANIFEST}` : DEFAULT_MANIFEST;
  const cloneUrl = !kind && /^[^?#]+\.git\/?(?:[?#]|$)/.test(spec) ? `${repo}.git` : repo;
  return { repo: cloneUrl, path: file, ref };
}

export interface RemoteManifest {
  repo: string;
  path: string;
  /** Branch or tag, from a GitHub or GitLab link; the default branch when absent. */
  ref?: string;
}

/**
 * The repository and file of a manifest kept in git, or undefined for a file on this machine.
 * `<repo>//<file>` names both; a repository alone means its `.fleetrc/manifest.json`, and so does
 * a GitHub or GitLab page link. A path that exists on this machine, resolved against `base`, is
 * local, unless it is a bare repository.
 */
export function remoteManifest(spec: string, base = process.cwd()): RemoteManifest | undefined {
  const local = expandPath(spec, base);
  if (existsSync(local))
    return isBareRepository(local) ? { repo: local, path: DEFAULT_MANIFEST } : undefined;
  const split = splitRepoPath(spec);
  if (split) {
    const repo = expandPath(split.repo, base);
    return isBareRepository(repo) ? { ...split, repo } : split;
  }
  return (
    webManifest(spec) ?? (isRepository(spec) ? { repo: spec, path: DEFAULT_MANIFEST } : undefined)
  );
}

/** How the user knows a manifest: a remote one by its spec, since its file is a cache copy. */
export function manifestName(spec: string, file: string): string {
  return remoteManifest(spec) ? spec : file;
}

/**
 * The spec as config.json keeps it: `<repo>//<file>`, or an absolute path, so it reads the same
 * from any folder. A link that names a branch stays the link, the one form that keeps the branch.
 */
export function canonicalManifestSpec(spec: string): string {
  const remote = remoteManifest(spec);
  if (remote?.ref) return spec;
  return remote ? `${remote.repo}//${remote.path}` : expandPath(spec);
}

/**
 * Why another machine can't init with the manifest `spec`, or undefined when it can: the manifest
 * must be in a repository on another machine, not in a file, folder or repository on this one.
 */
export function sharedManifestProblem(spec: string): string | undefined {
  const remote = remoteManifest(spec);
  if (remote && isRemoteGit(remote.repo)) return undefined;
  return `the manifest is ${spec}, on this machine, which other machines can't read; push it to a repository and run \`fleetrc init <repository>\` with that`;
}

/**
 * `spec`, a manifest in a repository, as another machine is to read it from any folder: GitHub's
 * `owner/repo` shorthand becomes `github:owner/repo`, which no path there can stand for, and the
 * file is named. A GitHub or GitLab link that pins a branch stays the link, the one form that keeps
 * the branch; `gitlab:` and git URLs already name the repository.
 */
export function hostManifestSpec(spec: string): string {
  const remote = remoteManifest(spec);
  if (!remote || remote.ref) return spec;
  const repo = GITHUB_SHORTHAND.test(remote.repo) ? `github:${remote.repo}` : remote.repo;
  return `${repo}//${remote.path}`;
}

/**
 * The manifest the tailnet policy names for this machine, as config.json keeps it, or why there is
 * none. It must be in a repository: `owner/repo` means GitHub's, never a folder of that name here.
 */
export async function tailnetManifestSpec(): Promise<{ spec: string } | { error: string }> {
  const found = await tailscaleManifest();
  if ("error" in found) return found;
  // GitHub's `owner/repo[//file]` shorthand, spelled so no folder of that name here can stand for it.
  const repo = found.manifest.split("//")[0]!;
  const shorthand = GITHUB_SHORTHAND.test(repo);
  const spec =
    found.manifest.startsWith("-") || (shorthand && repo.endsWith(".json"))
      ? undefined
      : hostManifestSpec(shorthand ? `github:${found.manifest}` : found.manifest);
  if (!spec || sharedManifestProblem(spec))
    return {
      error: `the tailnet policy names the manifest ${found.manifest}, which is not in a repository; name one such as owner/repo or github:owner/repo//<file>`,
    };
  return { spec: canonicalManifestSpec(spec) };
}

/**
 * Whether two manifest specs surely name the same file in the same repository: the same host, in
 * any case, and the same path, in the same case, since a server may tell `Docs.git` from
 * `docs.git`. `owner/repo`, `github:`, an https link and `git@github.com:` are one repository on
 * GitHub, as are their GitLab forms; on another host an scp-style `host:path` and a URL path may
 * differ, so they don't match. When in doubt, two specs are not the same.
 *
 * `rules` are the `insteadOf` rules of the machine that fetches them: each repository is compared
 * as git rewrites it there, so an alias and the URL it stands for match, and two spellings of one
 * address that a rule sends to different servers do not.
 */
export function sameManifest(
  a: string,
  b: string,
  rules: Parameters<typeof rewriteUrl>[1] = [],
): boolean {
  if (a === b) return true;
  const [x, y] = [remoteManifest(a), remoteManifest(b)];
  if (!x || !y || !sameManifestPath(x, y)) return false;
  const identity = (spec: string) =>
    repoIdentity(rewriteUrl(gitUrl(spec), rules), rules.length > 0);
  const [rx, ry] = [identity(x.repo), identity(y.repo)];
  return rx !== undefined && rx === ry;
}

function sameManifestPath(left: RemoteManifest, right: RemoteManifest): boolean {
  const file = (path: string) => path.replace(/^\/+|\/+$/g, "");
  return file(left.path) === file(right.path) && left.ref === right.ref;
}

/** Compare online fetch targets, asking Git in each manifest's own cache repository. */
export async function sameManifestHere(
  a: string,
  b: string,
  { signal }: { signal?: AbortSignal } = {},
) {
  if (a === b) return true;
  const [left, right] = [remoteManifest(a), remoteManifest(b)];
  if (!left || !right || !sameManifestPath(left, right)) return false;
  if (left.ref && isCommitRef(left.ref)) return false;
  const target = async (remote: RemoteManifest, repo: string) => {
    const url = gitUrl(remote.repo);
    const exists = existsSync(repo);
    if (exists && !isBareRepository(repo)) return undefined;
    const result = await git(
      [...(exists ? [] : [`--git-dir=${repo}`]), "ls-remote", "--get-url", "--", url],
      { cwd: exists ? repo : tmpdir(), allowFail: true, signal },
    );
    return result.code === 0 ? repoIdentity(result.stdout.replace(/\r?\n$/, ""), true) : undefined;
  };
  const [leftTarget, rightTarget] = await Promise.all([
    target(left, manifestCheckoutRoute(a).repository(left)),
    target(right, manifestCheckoutRoute(b).repository(right)),
  ]);
  return leftTarget !== undefined && leftTarget === rightTarget;
}

/** Hosts where an scp-style `host:owner/repo` and `https://host/owner/repo` are one repository. */
const FORGES = new Set(["github.com", "gitlab.com"]);

/**
 * A repository identity for `sameManifest`. Local bare repositories use their real path. Only
 * known forges normalize repository suffixes or equate different transports.
 */
function repoIdentity(url: string, localUrls: boolean): string | undefined {
  if (isAbsolute(url) || (localUrls && url.startsWith("file://"))) {
    try {
      if (!isAbsolute(url) && /[?#\\]|(?:^|\/)\.{1,2}(?:\/|$)/.test(decodeURIComponent(url)))
        return undefined;
      const path = isAbsolute(url) ? url : fileURLToPath(url);
      return isBareRepository(path) ? `file://${realpathSync.native(path)}` : undefined;
    } catch {
      return undefined;
    }
  }
  const scheme = url.match(/^(https?|ssh|git|git\+ssh|ssh\+git):\/\/(?:([^@/]*)@)?([^/]+)(\/.*)$/i);
  const scp = scheme ? undefined : url.match(/^(?:([^@/:]+)@)?([^/:]+):(?!\/\/)(.+)$/);
  if (!scheme && !scp) return undefined;
  const [, user, authority, path] = scheme ? scheme.slice(1) : scp!;
  const host = authority!.toLowerCase();
  // `https://host:443` and `ssh://host:22` stay apart from the bare host: a port is not guessed.
  const forge = host.replace(/^www\./, "");
  if (FORGES.has(forge)) return `${forge}/${path!.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "")}`;
  return scheme
    ? `${scheme[1]!.toLowerCase()}://${user ?? ""}@${host}${path}`
    : `${user === undefined ? "" : `${user}@`}${host}:${path}`;
}

/** `fetchClone` with fleetrc's places: what fetches a manifest's repository. */
type Checkout = (
  url: string,
  ref: string | undefined,
  root: string,
  options?: Parameters<typeof fetchClone>[4],
) => ReturnType<typeof fetchClone>;

const fetchManifestClone: Checkout = (url, ref, root, options) =>
  fetchClone(places(), url, ref, root, options);

export interface LocateOptions {
  offline?: boolean;
  readOnly?: boolean;
  cacheRoot?: string;
  base?: string;
  checkout?: Checkout;
}

export function checkoutUrls(url: string): string[] {
  if (!/^https:\/\/(?:github\.com|gitlab\.com)\/(?:[\w.-]+\/)+[\w.-]+$/.test(url)) return [url];
  const page = url.replace(/\.git$/, "");
  return [url, url === page ? `${page}.git` : page];
}

export function policyCacheRoots(spec: string, base?: string): string[] {
  const remote = remoteManifest(spec, base);
  const identities = remote
    ? checkoutUrls(gitUrl(remote.repo)).map((url) => [url, remote.path, remote.ref])
    : [[spec]];
  return identities.map((identity) =>
    join(paths.cache(), "tailnet-manifests", sha256(JSON.stringify(identity)).slice(0, 32)),
  );
}

export function policyCacheRoot(spec: string, savedSpec?: string, base?: string): string {
  const roots = policyCacheRoots(spec, base).sort();
  const savedRoot = savedSpec && policyCacheRoots(savedSpec)[0];
  return (
    roots.find((root) => {
      const marker = readJsonOrNothing(join(root, "validated.json"));
      return isRecord(marker) && marker.preferred === true;
    }) ??
    roots.find((root) => root === savedRoot && existsSync(join(root, "validated.json"))) ??
    roots.find((root) => existsSync(join(root, "validated.json"))) ??
    roots.find((root) => existsSync(join(root, "a"))) ??
    roots[0]!
  );
}

type CacheSlot = "a" | "b" | "flat" | "shared";

export function validatedSlots(root: string): Map<string, CacheSlot> {
  const marker = readJsonOrNothing(join(root, "validated.json"));
  if (!isRecord(marker)) return new Map();
  if (isRecord(marker.slots))
    return new Map(
      Object.entries(marker.slots).filter(
        (entry): entry is [string, CacheSlot] =>
          entry[1] === "a" || entry[1] === "b" || entry[1] === "flat" || entry[1] === "shared",
      ),
    );
  const slot = marker.slot;
  if (slot === "a" || slot === "b") return new Map([["*", slot]]);
  return typeof marker.spec === "string" ? new Map([["*", "flat"]]) : new Map();
}

export const checkoutKey = (url: string, ref: string | undefined) => sha256(`${url}#${ref ?? ""}`);

export function slotRoot(root: string, slot: CacheSlot): string {
  if (slot === "shared") return join(paths.cache(), "manifests");
  return slot === "flat" ? root : join(root, slot);
}

export function checkoutRoute(
  urls: string[],
  ref: string | undefined,
  root: string,
  slots: Map<string, CacheSlot>,
  fallback?: CacheSlot,
) {
  for (const cacheUrl of urls) {
    const slot = slots.get(checkoutKey(cacheUrl, ref));
    if (slot) return { slot, cacheUrl };
  }
  const slot = slots.get("*") ?? fallback;
  if (!slot) return undefined;
  return { slot, cacheUrl: cachedUrl(urls, ref, slotRoot(root, slot)) };
}

export function cachedUrl(urls: string[], ref: string | undefined, root: string) {
  return urls.find((url) => hasCachedClone(url, ref, root)) ?? urls[0]!;
}

export function saveCheckoutSlots(root: string, slots: Map<string, CacheSlot>) {
  writeJson(join(root, "validated.json"), { preferred: true, slots: Object.fromEntries(slots) });
}

export function manifestCheckoutRoute(spec: string, base?: string) {
  const config = readJsonOrNothing(paths.config());
  const savedSpec =
    isRecord(config) && typeof config.manifest === "string" ? config.manifest : undefined;
  const root = policyCacheRoot(spec, savedSpec, base);
  const slots = validatedSlots(root);
  const isolated =
    savedSpec !== undefined &&
    isRecord(config) &&
    config.tailscale === true &&
    !policyCacheRoots(savedSpec).includes(root);
  const fallback = slots.get("*") ?? (slots.size || isolated ? "a" : "shared");
  const route = (url: string, ref?: string) => {
    const { slot, cacheUrl } = checkoutRoute(checkoutUrls(url), ref, root, slots, fallback)!;
    return { cacheUrl, root: slotRoot(root, slot) };
  };
  const checkout: Checkout = (url, ref, _cacheRoot, options) => {
    const { cacheUrl, root } = route(url, ref);
    return fetchClone(places(), url, ref, root, { ...options, cacheUrl });
  };
  return {
    checkout,
    repository: ({ repo, ref }: RemoteManifest) => {
      const { cacheUrl, root } = route(gitUrl(repo), ref);
      return join(root, `${cloneKey(cacheUrl, ref)}.git`);
    },
    retain: () => {
      if (isolated && slots.size === 0 && remoteManifest(spec, base))
        saveCheckoutSlots(root, new Map([["*", "a"]]));
    },
  };
}

/** Where a manifest spec lives on disk, fetching it when it is in a remote repository. */
export async function locateManifest(
  spec: string,
  { base, cacheRoot, checkout, ...options }: LocateOptions = {},
) {
  return (
    await locate(spec, {
      ...options,
      base,
      cacheRoot,
      checkout:
        checkout ??
        (cacheRoot === undefined ? manifestCheckoutRoute(spec, base).checkout : undefined),
    })
  ).file;
}

/**
 * A manifest file and the folder it came in: the repository's checkout, or the file's own folder.
 * With `team`, the spec comes from an extended manifest, which names only a remote repository on
 * another machine or a file inside `team.within`, the folder that manifest came in.
 */
export async function locate(
  spec: string,
  {
    offline = false,
    readOnly = false,
    cacheRoot = join(paths.cache(), "manifests"),
    base = process.cwd(),
    checkout = fetchManifestClone,
    team,
  }: LocateOptions & { team?: { within: string } } = {},
): Promise<{ file: string; root: string }> {
  const remote = remoteManifest(spec, base);
  if (!remote) {
    // A folder, such as a clone of the manifest's repository, means its .fleetrc/manifest.json.
    const path = expandPath(spec, base);
    const info = statSync(path, { throwIfNoEntry: false });
    const folder = info?.isDirectory() === true;
    const traversesParent = path.split(sep === "\\" ? /[\\/]/ : "/").includes("..");
    const file = folder
      ? join(path, DEFAULT_MANIFEST)
      : info && !traversesParent
        ? normalize(path)
        : path;
    if (folder && !existsSync(file))
      throw new ManifestError(
        `${tildify(path)} has no ${DEFAULT_MANIFEST}; name the manifest file as ${join(tildify(path), "<file>")}`,
      );
    if (team) within(team.within, file, spec);
    // Naming a folder, as a repository's checkout is, makes the whole folder the manifest's; a
    // file named on its own, even one in a .fleetrc/ folder, has only its own folder.
    return { file, root: team?.within ?? (folder ? path : dirname(file)) };
  }
  const url = gitUrl(remote.repo);
  const check = team ? teamGitProblem : undefined;
  if (check) {
    const problem = await check(remote.repo);
    if (problem) throw new ManifestError(problem);
  }
  const clone = await checkout(url, remote.ref, cacheRoot, { offline, readOnly, check });
  const file = join(clone.dir, remote.path);
  if (!existsSync(file))
    throw new ManifestError(
      `${url} has no ${remote.path}; name the manifest file as ${remote.repo}//<file>`,
    );
  if (team) within(clone.dir, file, spec);
  return { file, root: clone.dir };
}

/** Throws unless `file`, links followed, is inside `root`. */
function within(root: string, file: string, spec: string) {
  if (!existsSync(file)) return;
  if (!inside(realpathSync(root), realpathSync(file)))
    throw new ManifestBoundaryError(
      `a team manifest names only manifests in its own repository or in a remote repository, not ${spec}, which is outside it`,
    );
}
