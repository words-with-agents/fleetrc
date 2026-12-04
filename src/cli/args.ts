import { parseArgs } from "node:util";
import { readConfig } from "../manifest/config.ts";
import { cliName } from "../name.ts";
import { messageOf } from "../error-message.ts";

const OPTIONS = {
  offline: { type: "boolean", help: "Use what is already fetched" },
  "dry-run": { type: "boolean", help: "Print what would change and change nothing" },
  json: { type: "boolean", help: "Print one JSON document on stdout; messages go to stderr" },
  copy: {
    type: "boolean",
    help: "Copy skill folders instead of linking them, on this run and every later one",
  },
  "no-copy": { type: "boolean", help: "Link skill folders again after --copy" },
  manifest: { type: "string", help: "<m>  Use this manifest instead of the configured one" },
  timeout: {
    type: "string",
    help: "<s>  Seconds to wait for each host (default 30; 120 for fleet init)",
  },
  timer: { type: "boolean", help: "Install the timer too, for a machine where no agent runs" },
  mcp: { type: "boolean", help: "Also check the tools of each remote MCP server sync wrote" },
  "no-hooks": { type: "boolean", help: "Do not install the session hooks" },
  force: { type: "boolean", help: "Go ahead even when skill names would be lost" },
  id: {
    type: "string",
    help: "<id>  The source's id (default: the repository, host or package name)",
  },
  skills: { type: "string", help: "<glob>  Skill folders inside the source, such as skills/*" },
  include: { type: "string", multiple: true, help: "<name>  Only this skill; repeat for more" },
  exclude: { type: "string", multiple: true, help: "<name>  Never this skill; repeat for more" },
  review: { type: "boolean", help: 'Hold the source\'s updates for review ("update": "review")' },
  version: { type: "boolean", short: "v", help: "Print the version" },
  help: { type: "boolean", short: "h", help: "Show help" },
} as const;

export type Option = keyof typeof OPTIONS;

interface Command {
  usage: string;
  summary: string;
  /** More on what it does, for `fleetrc <command> --help`. */
  details?: string;
  options: Option[];
}

const SYNC_OPTIONS: Option[] = ["offline", "dry-run", "json", "copy", "no-copy", "manifest"];
/** Commands that change the manifest or move a skill, then sync. */
const EDIT_OPTIONS: Option[] = ["dry-run", "json", "manifest", "offline", "copy", "no-copy"];

export const COMMANDS: Record<string, Command> = {
  sync: {
    usage: "sync [source]",
    summary: "Fetch sources and link skills (the default command)",
    details:
      "With a source id, fetch only that source; the others are linked from what is already on disk.",
    options: SYNC_OPTIONS,
  },
  init: {
    usage: "init [manifest]",
    summary: "Point this machine at a manifest, migrate the folders, install the session hooks",
    get details() {
      return `The manifest is a repository (owner/repo, github:owner/repo, gitlab:group/repo or a git URL ending in .git, read for its .fleetrc/manifest.json), <repo>//<file>, or a file or folder on this machine (a folder means its .fleetrc/manifest.json). Without one, init uses the configured manifest again. The session hooks go into Claude Code and Codex where they are installed (see \`${cliName()} hook --help\`); a machine that had the timer keeps it.`;
    },
    options: [...SYNC_OPTIONS, "timer", "no-hooks", "force"],
  },
  status: {
    usage: "status",
    summary: "Last run, held and pending updates, edited skills, sessions to restart",
    options: ["json"],
  },
  list: {
    usage: "list",
    summary: "Linked skills and where each comes from",
    details:
      'With --json it prints {"version": 1, "lastChange", "skills": [{"name", "source", "dir", "changedAt"}]}, sorted by name. It reads only this machine\'s state, with no network. Each dir is a recorded folder; handle a missing or unreadable SKILL.md. The sync-recorded changedAt can advance for unchanged skills in a changed local or clone source. A later version only adds fields.',
    options: ["json"],
  },
  agents: {
    usage: "agents",
    summary: "Agent ids for the manifest's agents, which are installed, and where skills go",
    details:
      '"agents": "all" in the manifest means every agent marked installed here: one whose folder is in your home, such as ~/.claude for Claude Code.',
    options: ["json", "manifest"],
  },
  doctor: {
    usage: "doctor",
    summary: "Check node, git access, the hooks or timer, and duplicate skills",
    details:
      "With --mcp, it also checks the tools of synced Streamable HTTP MCP servers with is-mcp-ok. Entries configured for legacy SSE, servers that ask for sign-in, and URLs with variables are not checked.",
    options: ["json", "manifest", "mcp"],
  },
  add: {
    usage: "add <source>",
    summary: "Add a source: owner/repo, a git or index URL, npm:<package>, or a path",
    details:
      "Adds the source to the manifest and syncs. A manifest kept in a repository is changed in a working clone of it (a source with a path), which you then push.",
    options: [...EDIT_OPTIONS, "id", "skills", "include", "exclude", "review"],
  },
  remove: {
    usage: "remove <source|skill>",
    summary: "Remove a source, or exclude one skill from its source",
    options: EDIT_OPTIONS,
  },
  adopt: {
    usage: "adopt <path>",
    summary: "Move a hand-made skill folder into the personal repository",
    details:
      'The personal repository is the first source marked "adopt": true, else the first git source with a path.',
    options: EDIT_OPTIONS,
  },
  fork: {
    usage: "fork <skill>",
    summary: "Move a vendored skill into the personal repository to edit it",
    details:
      'Records the skill under "forks" in the manifest, with the upstream commit it started from, and excludes it from its source.',
    options: EDIT_OPTIONS,
  },
  diff: {
    usage: "diff [skill | mcp/<agent>/<server>]",
    summary: "Show updates waiting for review, one skill's local edits, or one MCP server's",
    details:
      "Without a skill, shows every update a source is holding: the skills a review-mode source holds, edited copies whose upstream changed, and the commits a review-mode working clone has not merged. With mcp/<agent>/<server>, shows that server in the agent's config against what the manifest gives it, such as a held entry edited by hand.",
    options: ["manifest"],
  },
  merge: {
    usage: "merge <skill>",
    summary: "Merge an upstream update into an edited skill or a fork",
    options: ["dry-run", "json", "manifest"],
  },
  update: {
    usage: "update <source>",
    summary: "Apply the updates a review-mode source is holding",
    options: SYNC_OPTIONS,
  },
  timer: {
    usage: "timer install|remove|status",
    summary: "Install, remove or show the timer that syncs on the manifest's schedule",
    details:
      "The timer is for a machine where no agent runs, such as a server; elsewhere the session hooks start the syncs.",
    options: ["dry-run", "json", "manifest"],
  },
  fleet: {
    usage: "fleet sync|status|upgrade|init|add|run [host|tag:<name>...] [-- <command>...]",
    summary: "Run on the manifest's machines over SSH, or add machines to it",
    details:
      "fleet sync and fleet status take host names to run on fewer machines than the manifest lists. A tag:<name> stands for every machine on your tailnet with that Tailscale tag, as `tailscale status` lists them when the command runs. fleet add with no host suggests machines and tags on your tailnet. fleet upgrade installs this version on every host with npx. fleet init <host|tag:<name>...> sets new machines up from this one: on each, it runs `npx fleetrc init` with this machine's manifest, which must be in a repository, then adds the hosts to the fleet; --copy, --no-copy, --timer, --no-hooks and --force go to each host's init, and --force also sets up a host that has another manifest. fleet run [host|tag:<name>...] -- <command> runs the command on this machine and over ssh on every host, and prints what each one wrote, line by line after its name; --json prints [{host, reachable, exitCode, stdout}] instead. Each host's stderr goes to stderr after its name.",
    options: [
      "dry-run",
      "json",
      "manifest",
      "timeout",
      "copy",
      "no-copy",
      "timer",
      "no-hooks",
      "force",
    ],
  },
  hook: {
    usage: "hook install|remove [agent]",
    summary: "Add or remove the hooks that sync when a Claude Code or Codex session starts",
    details:
      "Without an agent (claude-code or codex), acts on each whose folder exists. The hooks run `fleetrc hook run <agent>` when a session starts: when no sync was started in the last 15 minutes and none is running, it starts one in the background. Nothing runs on each prompt; `hook install` takes out the prompt hooks older versions added.",
    options: ["dry-run", "json"],
  },
  "self-install": {
    usage: "self-install",
    summary:
      "Copy this fleetrc into the state folder for the timer (init and fleet upgrade run it)",
    options: [],
  },
};

const optionLine = (name: Option) => {
  const option = OPTIONS[name];
  const short = "short" in option ? `-${option.short}, ` : "";
  const [arg, text] = option.help.includes("  ")
    ? [` ${option.help.split("  ")[0]!}`, option.help.split("  ").slice(1).join("  ")]
    : ["", option.help];
  return `  ${`${short}--${name}${arg}`.padEnd(18)} ${text}`;
};

export const usageText = () =>
  [
    `Usage: ${cliName()} [command] [options]`,
    "",
    "Keeps the same skills in every agent's skills folder, from the sources a manifest lists.",
    "",
    "Commands:",
    ...Object.values(COMMANDS).map((entry) =>
      entry.usage.length < 25
        ? `  ${entry.usage.padEnd(24)} ${entry.summary}`
        : `  ${entry.usage}\n  ${"".padEnd(24)} ${entry.summary}`,
    ),
    "",
    "Options:",
    ...(
      ["offline", "dry-run", "json", "copy", "no-copy", "manifest", "version", "help"] as const
    ).map(optionLine),
    "",
    `\`${cliName()} <command> --help\` shows a command's options.`,
  ].join("\n");

export function commandHelp(name: string): string {
  // doctor-disable-next-line typescript/boundaries/no-inherited-key-lookup -- the caller has already rejected any name that is not a command
  const entry = COMMANDS[name]!;
  return [
    `Usage: ${cliName()} ${entry.usage}${entry.options.length ? " [options]" : ""}`,
    "",
    entry.summary,
    ...(entry.details ? ["", entry.details] : []),
    ...(entry.options.length ? ["", "Options:", ...entry.options.map(optionLine)] : []),
  ].join("\n");
}

/** Commands that only read, where a dry run would be the same as the real thing. */
export const READ_ONLY = new Set(["status", "list", "agents", "doctor", "diff"]);

/** The arguments after the program name, as `cli` got them. */
export let argv: readonly string[] = [];

/** --json on the command line, read before (or without) parsing it. */
const jsonRequested = () => {
  const end = argv.indexOf("--");
  return (end < 0 ? argv : argv.slice(0, end)).includes("--json");
};

/**
 * One line on stderr and exit code 2, for a command line this CLI can't run. Under --json,
 * stdout gets the error as a document too.
 */
export function usageError(message: string): never {
  if (jsonRequested()) console.log(JSON.stringify({ ok: false, error: message }, null, 2));
  console.error(`${cliName()}: ${message}`);
  process.exit(2);
}

const parse = (args: string[]) =>
  parseArgs({
    args,
    allowPositionals: true,
    // SAFETY: Object.fromEntries types its result Record<string, …>; the keys are OPTIONS' own.
    options: Object.fromEntries(
      Object.entries(OPTIONS).map(([name, { help: _help, ...option }]) => [name, option]),
    ) as { [name in Option]: Omit<(typeof OPTIONS)[name], "help"> },
  });

// The command line `cli` runs, parsed.
export let values: ReturnType<typeof parse>["values"];
export let positionals: string[];
export let command: string;
export let rest: string[];
export let dryRun: boolean;
export let json: boolean;

/** Parses the command line `cli` runs into the bindings above; one it can't parse is a usage error. */
export function readCommandLine(args: readonly string[]) {
  argv = args;
  let parsed;
  try {
    parsed = parse([...args]);
  } catch (error) {
    // Node's message goes on about positionals after its first sentence.
    const said = messageOf(error)
      .split("\n")[0]!
      .replace(/(\.) .*/, "$1");
    usageError(`${said} See \`${cliName()} --help\`.`);
  }
  ({ values, positionals } = parsed);
  [command = "sync", ...rest] = positionals;
  dryRun = values["dry-run"] ?? false;
  json = values.json ?? false;
}

/** Human lines: on stdout, or on stderr under --json, so stdout holds only the JSON document. */
export function say(...lines: string[]) {
  if (lines.length > 0) (json ? console.error : console.log)(lines.join("\n"));
}

export const emit = (value: unknown) => console.log(JSON.stringify(value, null, 2));

export function usage(message: string): never {
  usageError(`${message}; see \`${cliName()} ${command} --help\``);
}

export function one(name: string): string {
  if (rest.length !== 1) usage(`${command} takes one ${name}`);
  return rest[0]!;
}

/** --copy and --no-copy for this run, else the choice config.json remembers. */
export function copyMode(): boolean {
  if (values.copy && values["no-copy"]) usageError("--copy and --no-copy contradict each other");
  if (values.copy) return true;
  if (values["no-copy"]) return false;
  try {
    return readConfig()?.copy ?? false;
  } catch {
    return false;
  }
}
