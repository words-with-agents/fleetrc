import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { copiedFiles, errorText, JsonFileError, UserError, tildify } from "skillrc/io";
import { GitError } from "fleethosts/exec";
import { ExpectedTimerError, ManifestError } from "./errors.ts";
import { cliName } from "./name.ts";
import {
  COMMANDS,
  type Option,
  READ_ONLY,
  command,
  emit,
  json,
  one,
  rest,
  say,
  usage,
  usageError,
  values,
} from "./cli/args.ts";

/** For tests: with FLEETRC_DEBUG_COPIES, the number of files this run copied goes to that file at exit. */
const copiesLog = process.env.FLEETRC_DEBUG_COPIES;
if (copiesLog) process.on("exit", () => appendFileSync(copiesLog, `${copiedFiles()}\n`));

const NO_ARGUMENTS = new Set(["status", "list", "agents", "doctor", "self-install"]);

async function main(firstRun: boolean): Promise<number> {
  if (firstRun) {
    const { previewSync } = await import("./cli/sync.ts");
    return previewSync();
  }
  const entry = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (!entry) {
    const { closest } = await import("./manifest/parse.ts");
    const near = closest(command, Object.keys(COMMANDS));
    usageError(
      `unknown command "${command}"${near ? `; did you mean "${near}"?` : "."} \`${cliName()} --help\` lists the commands`,
    );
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
  // Each reads or installs for this machine only, so a stray word such as a host name would look obeyed.
  if (NO_ARGUMENTS.has(command) && rest.length > 0)
    usage(
      command === "status"
        ? `status takes no arguments (\`${cliName()} fleet status <host>\` reads another machine)`
        : `${command} takes no arguments`,
    );
  switch (command) {
    case "sync": {
      if (rest.length > 1) usage("sync takes at most one source");
      const { runSync } = await import("./cli/sync.ts");
      return runSync({ only: rest[0] });
    }
    case "update": {
      const id = one("source");
      const { runSync } = await import("./cli/sync.ts");
      return runSync({ only: id, apply: id });
    }
    case "init": {
      const { init } = await import("./cli/init.ts");
      return init();
    }
    case "status": {
      const { status } = await import("./cli/status.ts");
      return status();
    }
    case "list": {
      const { skillList } = await import("./list.ts");
      const listed = skillList();
      if (json) emit(listed);
      else {
        for (const skill of listed.skills)
          say(`${skill.name}  ${skill.source}  ${tildify(skill.dir)}`);
        for (const file of listed.files) say(`${file.item}  ${file.source}  ${tildify(file.path)}`);
        for (const entry of listed.entries)
          say(
            `${entry.id}  ${entry.source ?? entry.sources?.join(",") ?? ""}  ${tildify(entry.file)}`,
          );
      }
      return 0;
    }
    case "agents": {
      const { agents } = await import("./cli/agents.ts");
      return agents();
    }
    case "doctor": {
      const { doctor, formatChecks } = await import("./doctor.ts");
      const checks = await doctor(values.manifest, values.mcp);
      if (json) emit(checks);
      else say(formatChecks(checks));
      return checks.every((check) => check.ok) ? 0 : 1;
    }
    case "add": {
      const { add, locked } = await import("./cli/skills.ts");
      return locked("add", add);
    }
    case "remove": {
      const { locked, remove } = await import("./cli/skills.ts");
      return locked("remove", remove);
    }
    case "adopt": {
      const { adopt, locked } = await import("./cli/skills.ts");
      return locked("adopt", adopt);
    }
    case "fork": {
      const { fork, locked } = await import("./cli/skills.ts");
      return locked("fork", fork);
    }
    case "diff": {
      const { diff } = await import("./cli/skills.ts");
      return diff();
    }
    case "merge": {
      const { locked, merge } = await import("./cli/skills.ts");
      return locked("merge", merge);
    }
    case "timer": {
      const { timer } = await import("./cli/timer.ts");
      return timer(rest[0]);
    }
    case "fleet": {
      const { checkFleetArgs, fleetCommand } = await import("./cli/fleet.ts");
      checkFleetArgs(rest[0]);
      // SAFETY: checkFleetArgs has rejected any other action.
      return fleetCommand(rest[0] as Parameters<typeof fleetCommand>[0]);
    }
    case "hook": {
      const { hookCommand } = await import("./cli/hook.ts");
      return hookCommand(rest[0]);
    }
    case "self-install": {
      const [
        { commandOnPath, launcherNode, launcherPath, selfInstall },
        { moveHookEnvNode },
        { followLauncherNode },
      ] = await Promise.all([
        import("./selfinstall.ts"),
        import("./cli/hook.ts"),
        import("./cli/timer.ts"),
      ]);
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
async function explain(error: unknown): Promise<{ message: string; expected: boolean }> {
  if (
    error instanceof UserError ||
    error instanceof ManifestError ||
    error instanceof JsonFileError ||
    error instanceof ExpectedTimerError
  )
    return { message: error.message, expected: true };
  if (error instanceof GitError) {
    const { gitProblem } = await import("./git-problem.ts");
    return { message: gitProblem(error), expected: true };
  }
  // doctor-disable-next-line typescript/boundaries/no-cross-realm-builtin-instanceof -- errors come from this process's own realm
  if (error instanceof Error && "code" in error && "path" in error)
    return { message: `${errorText(error)}: ${String(error.path)}`, expected: true };
  return { message: error instanceof Error ? error.message : String(error), expected: false };
}

export async function cli(firstRun: boolean): Promise<void> {
  await main(firstRun).then(
    (code) => {
      process.exitCode = code;
    },
    async (error: unknown) => {
      const { message, expected } = await explain(error);
      // Under --json, a failure is a document too.
      if (json) emit({ ok: false, error: message });
      const at = process.env.FLEETRC_TIMER ? `${new Date().toISOString()} ` : "";
      if (expected) console.error(`${at}${cliName()}: ${message}`);
      else if (process.env.FLEETRC_DEBUG) console.error(error);
      else
        console.error(
          `${at}${cliName()}: unexpected error: ${message}\n  run again with FLEETRC_DEBUG=1 for the stack trace, and report it at https://github.com/words-with-agents/fleetrc/issues`,
        );
      if (firstRun) console.error("After fixing it, run npx fleetrc sync --dry-run.");
      process.exitCode = 1;
    },
  );
}
