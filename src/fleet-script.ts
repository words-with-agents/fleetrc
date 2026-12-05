import { shQuote } from "./sh.ts";

export type FleetAction = "status" | "sync" | "upgrade" | "init";

const STATE = '"${XDG_STATE_HOME:-$HOME/.local/state}/fleetrc"';

/** What a host prints, instead of a report, when it cannot give one. */
export const NOTE = "fleetrc-fleet:";
export const HOST_NOTES = {
  "never-synced": undefined,
  "not-installed": "fleetrc is not installed there; run `npx fleetrc init <manifest>` on it",
  "node-gone":
    "fleetrc is installed there, but the node its launcher and timer run is gone, as after a Node.js upgrade; run `npx fleetrc@latest self-install` on it",
  "no-node":
    "fleetrc is not installed there, and node is not on the PATH ssh commands get; install Node.js 22.12 or newer, then run `npx fleetrc init <manifest>` on it",
  "no-npx":
    "node is there, but npx is not on the PATH ssh commands get; install Node.js 22.12 or newer with npm, then run `fleetrc fleet init` again",
  "init-no-node":
    "node is not on the PATH ssh commands get; install Node.js 22.12 or newer, then run `fleetrc fleet init` again",
  /** `fleet init` says which manifest, from the host's `has` line. */
  "other-manifest": "it has another manifest; pass --force to set it up with this one",
  "unreadable-config": "could not read the host's fleetrc config; check config.json there",
  "local-manifest": "the requested manifest resolves to a local path on the host",
} as const;

/**
 * Told to stderr first, so a timeout can tell a host that answered and was slow from one that never
 * answered.
 */
const ANSWERED = `echo "${NOTE} answered" >&2`;
/** The version the installed launcher runs, told to stderr before `fleet upgrade` replaces it. */
const WAS = `if [ -x "$l" ]; then echo "${NOTE} was $("$l" --version </dev/null 2>/dev/null)" >&2; fi`;
/** The version the launcher runs once `fleet upgrade` installed it, told before the sync that follows, which may fail. */
const NOW = `echo "${NOTE} now $("$l" --version </dev/null 2>/dev/null)" >&2`;

/**
 * Runs `command`, a simple command, so that it stops when the connection drops. Without a tty sshd
 * sends no SIGHUP, and a sync prints nothing until it ends, so it would run on, holding the sync
 * lock, after fleet's timeout killed ssh. fleet writes a line to stdin and holds it open; sshd closes
 * it when the connection goes, and the watcher then kills the command. A stdin that ends before any
 * line, as with `ssh -n`, leaves the command alone. A background list reads /dev/null unless told
 * otherwise, hence fd 3.
 */
const watched = (command: string) =>
  `{ exec 3<&0; ${command} </dev/null 3<&- & p=$!; { read -r _ && { while read -r _; do :; done; kill $p; }; } <&3 >/dev/null 2>&1 & w=$!; exec 3<&-; wait $p; s=$?; kill $w 2>/dev/null; exit $s; }`;

/** Finds fleetrc on the host: the installed launcher, else a `fleetrc` on PATH. */
const FIND = `f=${STATE}/bin/fleetrc; [ -x "$f" ] || f=$(command -v fleetrc) || f=`;
/**
 * The node the installed launcher runs, in `n` when it is still there. ssh runs commands in a
 * non-interactive shell, without what ~/.zprofile or ~/.bashrc add to PATH (on macOS PATH is
 * /usr/bin:/bin:/usr/sbin:/sbin), so the launcher's node is the one to trust. The launcher's line is
 * `exec "<node>" "<cli>" "$@"`, with `\`, `"`, `$` and a backtick escaped by a backslash. A node
 * the launcher names that is gone, as after a Node.js upgrade, is in `g`.
 */
const LAUNCHER_NODE = `l=${STATE}/bin/fleetrc; n=; g=; if [ -f "$l" ]; then n=$(sed -n 's/^exec "\\([^"]*\\)" .*/\\1/p' "$l" | sed 's/\\\\\\(.\\)/\\1/g'); if [ -n "$n" ] && [ ! -x "$n" ]; then g=$n; n=; fi; fi`;
/**
 * npx in `x`: the one next to the launcher's node, with that node first on PATH for npx's own
 * `#!/usr/bin/env node`, else the one on PATH.
 */
const NPX = `x=; if [ -n "$n" ] && [ -x "\${n%/*}/npx" ]; then x="\${n%/*}/npx"; PATH="\${n%/*}:$PATH"; export PATH; elif command -v npx >/dev/null 2>&1; then x=npx; fi`;
/**
 * Read the host's config into `m` with the launcher's Node or the one on PATH. Only a missing
 * config or one without a manifest is treated as unconfigured.
 */
const CONFIGURED = `case "\${XDG_CONFIG_HOME:-}" in /*) c="$XDG_CONFIG_HOME";; *) c="$HOME/.config";; esac; cf="$c/fleetrc/config.json"; k=\${n:-node}; m=$("$k" -e '
  let text;
  try { text = require("node:fs").readFileSync(process.argv[1], "utf8"); }
  catch (error) { if (error.code === "ENOENT") process.exit(0); throw error; }
  const config = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!config || typeof config !== "object" || Array.isArray(config)) process.exit(1);
  const spec = config.manifest;
  if (spec !== undefined) {
    if (typeof spec !== "string" || !spec || /[\\r\\n\\0]/.test(spec)) process.exit(1);
    process.stdout.write(spec);
  }
' "$cf" </dev/null 2>/dev/null)`;

const NOT_SHADOWED = `const {statSync}=require("node:fs");
const {join,resolve}=require("node:path");
const {homedir}=require("node:os");
const spec=process.argv[1];
const local=(value)=>value==="~"?homedir():/^~[/\\\\]/.test(value)?join(homedir(),value.slice(2)):resolve(value);
const stat=(path)=>{try{return statSync(path)}catch(error){if(!["ENOENT","ENOTDIR"].includes(error.code))throw error}};
if(stat(local(spec)))process.exit(1);
const scheme=spec.indexOf("://");
const separator=spec.indexOf("//",scheme<0?0:scheme+3);
if(separator>=0){const repo=local(spec.slice(0,separator));if(stat(repo)?.isDirectory() && stat(join(repo,"HEAD"))?.isFile() && stat(join(repo,"objects")) && stat(join(repo,"refs")))process.exit(1)}`;
/** Prints why there is no fleetrc to run. */
const MISSING = `if command -v node >/dev/null 2>&1; then echo "${NOTE} not-installed"; else echo "${NOTE} no-node"; fi`;

/** What `fleet init` sets a host up with. */
export interface InitSetup {
  /** The manifest spec, as this machine's config.json keeps it. */
  spec: string;
  /** Options for the host's `init`: --copy, --no-copy, --timer, --no-hooks, --force. */
  flags: readonly string[];
  /** Set the host up even when its config.json names another manifest. */
  force: boolean;
  /** Whether a manifest spec a host's config.json names is `spec` in another spelling. */
  same: (configured: string) => boolean;
  /** An equivalent spelling already read from the host; it must still match on retry. */
  expectedConfig?: string;
}

/**
 * The npx arguments that run `fleetrc init` on a host: this version from npm, or the package
 * FLEETRC_PACKAGE names (a tarball, a URL or a pkg.pr.new preview).
 */
export function initArgs(version: string, { spec, flags }: InitSetup): string[] {
  const pkg = process.env.FLEETRC_PACKAGE || `fleetrc@${version}`;
  return ["-y", "--package", pkg, "--", "fleetrc", "init", spec, ...flags];
}

/** The npx arguments that run `fleetrc self-install` on a host, from the package `initArgs` names. */
function upgradeArgs(version: string): string[] {
  const pkg = process.env.FLEETRC_PACKAGE || `fleetrc@${version}`;
  return ["-y", "--package", pkg, "--", "fleetrc", "self-install"];
}

/** `npx <args>` as a person would type it, quoting only the words a shell would split. */
export const commandLine = (args: readonly string[]) =>
  ["npx", ...args.map((arg) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : shQuote(arg)))].join(" ");

/**
 * The POSIX sh script each action runs on a host. A dry run asks the host's sync for one too.
 * `init` needs `setup`.
 * @internal Exported for the tests.
 */
export function remoteScript(
  action: FleetAction,
  version: string,
  { dryRun = false, setup }: { dryRun?: boolean; setup?: InitSetup } = {},
): string {
  switch (action) {
    case "status":
      return `${ANSWERED}; r=${STATE}/last-run.json; if [ -f "$r" ]; then cat "$r"; else ${FIND}; if [ -n "$f" ]; then echo "${NOTE} never-synced"; else ${MISSING}; fi; fi`;
    case "sync":
      return `${ANSWERED}; ${LAUNCHER_NODE}; ${FIND}; if [ -n "$g" ] && [ "$f" = "$l" ]; then echo "${NOTE} node-gone"; elif [ -n "$f" ]; then ${watched(`"$f" sync --json${dryRun ? " --dry-run" : ""}`)}; else ${MISSING}; fi`;
    case "upgrade":
      return `${ANSWERED}; ${LAUNCHER_NODE}; ${WAS}; ${NPX}; if [ -n "$x" ]; then "$x" ${upgradeArgs(version).map(shQuote).join(" ")} </dev/null && l=${STATE}/bin/fleetrc && ${NOW} && ${watched('"$l" sync --json')}; elif [ -n "$g" ]; then echo "${NOTE} node-gone"; else echo "${NOTE} no-node"; fi`;
    case "init": {
      if (!setup) throw new Error("remoteScript: init needs a setup");
      // A relative FLEETRC_PACKAGE is a path from the login folder, which `cd /` leaves.
      const word = (arg: string, i: number) =>
        i === 2 && (/^\.\.?\//.test(arg) || /^[^/:@]*\.(?:tgz|tar\.gz|tar)$/i.test(arg))
          ? `"$o"/${shQuote(arg)}`
          : shQuote(arg);
      const init = ['"$x"', ...initArgs(version, setup).map(word), "--json"].join(" ");
      const expected = shQuote(setup.expectedConfig ?? setup.spec);
      const unshadowed = (spec: string) =>
        `"$k" -e ${shQuote(NOT_SHADOWED)} -- ${spec} </dev/null 2>/dev/null`;
      const already =
        setup.flags.length === 0
          ? `if [ "$m" = ${expected} ] && [ -n "$f" ] && [ -z "$g" ] && [ ! -e ${STATE}/init-pending ]; then echo "${NOTE} already" >&2; ${watched('"$f" sync --json')}; fi;`
          : "";
      const mismatch = `${setup.expectedConfig === undefined ? '[ -n "$m" ] && ' : ""}{ [ "$m" != ${expected} ] || ! ${unshadowed('"$m"')}; }`;
      const other = setup.force
        ? ""
        : `if ${mismatch}; then printf '%s has %s\\n' "${NOTE}" "$m" >&2; echo "${NOTE} other-manifest"; exit; fi;`;
      return `${ANSWERED}; case "\${XDG_STATE_HOME:-}" in /*) ;; *) unset XDG_STATE_HOME;; esac; ${LAUNCHER_NODE}; ${FIND}; ${NPX}; if [ -z "$n" ] && ! command -v node >/dev/null 2>&1; then echo "${NOTE} init-no-node"; exit; fi; if ! { ${CONFIGURED}; }; then echo "${NOTE} unreadable-config"; exit; fi; ${other} ${already} if [ -n "$x" ]; then o=$(pwd) && cd / || exit 1; if ! ${unshadowed(shQuote(setup.spec))}; then echo "${NOTE} local-manifest"; exit; fi; ${watched(init)}; else echo "${NOTE} no-npx"; fi`;
    }
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

/**
 * Why hosts cannot install this version with npx, or undefined when they can or the registry
 * cannot be asked. 0.0.0 is the version in the repository, which development and preview builds
 * carry; any other version is looked up on the registry npm uses.
 */
export async function unpublished(
  version: string,
  command: "upgrade" | "init" = "upgrade",
): Promise<string | undefined> {
  const fix =
    command === "upgrade"
      ? "run the upgrade from a release, such as `npx fleetrc@latest fleet upgrade`"
      : "run it from a release, such as `npx fleetrc@latest fleet init`, or name a package hosts can install in FLEETRC_PACKAGE";
  if (version === "0.0.0")
    return `this fleetrc is a development or preview build (0.0.0), which hosts cannot install from npm; ${fix}`;
  const registry = (process.env.npm_config_registry || "https://registry.npmjs.org").replace(
    /\/+$/,
    "",
  );
  try {
    const response = await fetch(`${registry}/fleetrc/${encodeURIComponent(version)}`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 404) return `fleetrc ${version} is not on ${registry}; ${fix}`;
  } catch {
    // The registry did not answer, which is no sign that the version is missing.
  }
  return undefined;
}

export const isHostNote = (note: string): note is keyof typeof HOST_NOTES =>
  Object.hasOwn(HOST_NOTES, note);
