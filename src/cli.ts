import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { doctor, formatChecks } from "./doctor.ts";
import {
  adoptSkill,
  diffEntry,
  diffPending,
  diffSkill,
  forkSkill,
  isMcpEntryId,
  mergeSkill,
  withSyncLock,
} from "skillrc/sync";
import { copiedFiles, errorText, gitUrl, JsonFileError, UserError, tildify } from "skillrc/io";
import { GitError } from "fleethosts/exec";
import { loadManifest } from "./manifest/load.ts";
import { closest, ManifestError } from "./manifest/parse.ts";
import { places } from "./paths.ts";
import { manifestForkEdits } from "./forks.ts";
import { AGENT_KINDS } from "./kinds.ts";
import { commandOnPath, launcherNode, launcherPath, selfInstall } from "./selfinstall.ts";
import { manifestSpec } from "./run-sync.ts";
import { cliName } from "./name.ts";
import { TimerError } from "./timer.ts";
import { version } from "./version.ts";
import {
  COMMANDS,
  type Option,
  READ_ONLY,
  command,
  commandHelp,
  dryRun,
  emit,
  json,
  one,
  positionals,
  readCommandLine,
  rest,
  say,
  usage,
  usageError,
  usageText,
  values,
} from "./cli/args.ts";
import { checkFleetArgs, fleetCommand } from "./cli/fleet.ts";
import { hookCommand, init, moveHookEnvNode } from "./cli/init.ts";
import { add, agents, list, remove, status, syncAfter } from "./cli/skills.ts";
import { runSync } from "./cli/sync.ts";
import { followLauncherNode, timer } from "./cli/timer.ts";

/** For tests: with FLEETRC_DEBUG_COPIES, the number of files this run copied goes to that file at exit. */
const copiesLog = process.env.FLEETRC_DEBUG_COPIES;
if (copiesLog) process.on("exit", () => appendFileSync(copiesLog, `${copiedFiles()}\n`));

/**
 * Runs a command that changes state.json, the store or the manifest under the sync lock, so it
 * never runs while a sync does; a dry run changes nothing and takes no lock.
 */
const locked = (command: string, work: () => Promise<number>) =>
  dryRun ? work() : withSyncLock(places(), command, work);

async function adopt() {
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

async function fork() {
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

async function merge() {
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

async function main(): Promise<number> {
  if (values.version) {
    console.log(version);
    return 0;
  }
  if (positionals.length === 0 && values.help) {
    console.log(usageText());
    return 0;
  }
  const entry = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (!entry) {
    const near = closest(command, Object.keys(COMMANDS));
    usageError(
      `unknown command "${command}"${near ? `; did you mean "${near}"?` : "."} \`${cliName()} --help\` lists the commands`,
    );
  }
  if (values.help) {
    console.log(commandHelp(command));
    return 0;
  }
  // The hooks the agents run take no options.
  const allowed =
    command === "hook" && rest[0] !== "install" && rest[0] !== "remove" ? [] : entry.options;
  // SAFETY: parseArgs fills `values` only with the options it was given, so each key is an Option.
  for (const name of Object.keys(values) as Option[])
    if (!allowed.includes(name) && name !== "help")
      usageError(
        name !== "dry-run"
          ? `${command} does not take --${name}; see \`${cliName()} ${command} --help\``
          : READ_ONLY.has(command)
            ? `${command} changes nothing, so it has no --dry-run`
            : `${command} has no --dry-run`,
      );
  if (command === "fleet") checkFleetArgs(rest[0]);
  switch (command) {
    case "sync":
      if (rest.length > 1) usage("sync takes at most one source");
      return runSync({ only: rest[0] });
    case "update": {
      const id = one("source");
      return runSync({ only: id, apply: id });
    }
    case "init":
      return init();
    case "status":
      return status();
    case "list":
      return list();
    case "agents":
      return agents();
    case "doctor": {
      const checks = await doctor(values.manifest, values.mcp);
      if (json) emit(checks);
      else say(formatChecks(checks));
      return checks.every((check) => check.ok) ? 0 : 1;
    }
    case "add":
      return locked("add", add);
    case "remove":
      return locked("remove", remove);
    case "adopt":
      return locked("adopt", adopt);
    case "fork":
      return locked("fork", fork);
    case "diff": {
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
    case "merge":
      return locked("merge", merge);
    case "timer":
      return timer(rest[0]);
    case "fleet":
      // SAFETY: checkFleetArgs has rejected any other action.
      return fleetCommand(rest[0] as Parameters<typeof fleetCommand>[0]);
    case "hook":
      return hookCommand(rest[0]);
    case "self-install": {
      const before = existsSync(launcherPath())
        ? launcherNode(readFileSync(launcherPath(), "utf8"))
        : undefined;
      const result = selfInstall();
      moveHookEnvNode(before, result.node);
      say(
        `installed ${tildify(result.launcher)} (node ${result.node})`,
        commandOnPath(result.launcher),
        ...result.notes,
        ...(await followLauncherNode(result.node)),
      );
      return 0;
    }
    default:
      return usage(`unknown command "${command}"`);
  }
}

/**
 * What to tell the user about an error, in one line. Mistakes and failures they can act on (a
 * wrong name, a repository git can't read, a bad manifest) never print a stack; an error fleetrc
 * did not expect does, with FLEETRC_DEBUG=1.
 */
function explain(error: unknown): { message: string; expected: boolean } {
  if (
    error instanceof UserError ||
    error instanceof ManifestError ||
    error instanceof JsonFileError ||
    error instanceof TimerError
  )
    return { message: error.message, expected: true };
  if (error instanceof GitError) return { message: gitProblem(error), expected: true };
  // doctor-disable-next-line typescript/boundaries/no-cross-realm-builtin-instanceof -- errors come from this process's own realm
  if (error instanceof Error && "code" in error && "path" in error)
    return { message: `${errorText(error)}: ${String(error.path)}`, expected: true };
  return { message: error instanceof Error ? error.message : String(error), expected: false };
}

/** A git failure in words: the repository it could not read, and what to check. */
export function gitProblem(error: GitError): string {
  if (error.result.spawnError === "ENOENT") return error.message;
  // The subcommand: the first argument that is not an option or the value of -c.
  const verb = error.args.find((arg, i) => !arg.startsWith("-") && error.args[i - 1] !== "-c");
  // clone, fetch and ls-remote name the repository right after "--", unless it is a remote's name.
  const at = error.args.indexOf("--");
  const named = at >= 0 ? error.args[at + 1] : undefined;
  const repo =
    named && named !== "origin" && ["clone", "fetch", "ls-remote"].includes(verb ?? "")
      ? named
      : undefined;
  const said = (error.result.stderr || error.result.stdout)
    .split("\n")
    .map((line) => line.replace(/^(fatal|error):\s*/, "").trim())
    .filter(Boolean);
  const text = said.join(" ");
  const what = repo ? `the repository ${gitUrl(repo)}` : "the repository";
  if (
    /could not read (Username|Password)|Authentication failed|Repository not found|repository .* (not found|does not exist)|does not appear to be a git repository|Permission denied \(publickey|Could not read from remote repository/i.test(
      text,
    )
  )
    return `cannot read ${what}: it does not exist, or it is private and git has no credentials for it. Check the name, or your git credentials (git said: ${said[0]})`;
  if (/Could not resolve host|unable to access|Connection (refused|timed out)/i.test(text))
    return `cannot reach ${what}: check the network (git said: ${said[0]})`;
  return `git ${verb ?? ""} failed: ${said.at(-1) ?? `exit ${error.result.code}`}`;
}

/**
 * Runs the command line `args` (the arguments after the program name) and sets process.exitCode;
 * a command line it can't run exits with code 2.
 */
export async function cli(args: readonly string[]): Promise<void> {
  readCommandLine(args);

  process.env.DO_NOT_TRACK ??= "1";

  await main().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      const { message, expected } = explain(error);
      // Under --json, a failure is a document too.
      if (json) emit({ ok: false, error: message });
      const at = process.env.FLEETRC_TIMER ? `${new Date().toISOString()} ` : "";
      if (expected) console.error(`${at}${cliName()}: ${message}`);
      else if (process.env.FLEETRC_DEBUG) console.error(error);
      else
        console.error(
          `${at}${cliName()}: unexpected error: ${message}\n  run again with FLEETRC_DEBUG=1 for the stack trace, and report it at https://github.com/words-with-agents/fleetrc/issues`,
        );
      process.exitCode = 1;
    },
  );
}
