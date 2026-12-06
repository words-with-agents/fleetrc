// `fleetrc hook install` and `hook remove`: fleetrc's entry in Claude Code's settings.json and
// in Codex's hooks.json, which runs `fleetrc hook run <agent>` when a session starts, and on
// nothing else. Both files take Claude Code's hook format:
//   { "hooks": { "SessionStart": [{ "hooks": [{ "type": "command", "command": "…" }] }], … } }
// Codex reads $CODEX_HOME/hooks.json, which may hold only "description" and "hooks" (openai/codex,
// codex-rs/hooks/src/engine/discovery.rs and codex-rs/config/src/hook_config.rs). On Windows,
// Claude Code's entry is in exec form, `"command"` and `"args"`, which Claude Code starts with no
// shell (code.claude.com/docs/en/hooks, "Exec form and shell form").
import { existsSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  editJsonText,
  isRecord,
  JsonFileError,
  lstat,
  readJson,
  readText,
  replaceIfUnchanged,
  tildify,
} from "skillrc/io";
import { HOOK_AGENTS, type HookAgent } from "./hook.ts";
import { AGENT_KINDS } from "./kinds.ts";
import { installedCli, launcherPath, linkedNode, stableNode } from "./selfinstall.ts";
import { places } from "./paths.ts";
import { messageOf } from "./error-message.ts";

/** The events fleetrc's hook runs on. */
const EVENTS = ["SessionStart"] as const;

export const AGENT_NAMES: Record<HookAgent, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
};

/** The agent's config folder, whose presence means the agent is installed here. */
const agentHome = (agent: HookAgent): string => AGENT_KINDS[agent]!.home();

/** The file that holds the agent's hooks. */
const hookFile = (agent: HookAgent) =>
  join(agentHome(agent), agent === "claude-code" ? "settings.json" : "hooks.json");

/** A hook entry in an event's matcher group: shell form, or with `args`, exec form. */
interface HookHandler {
  type: "command";
  command: string;
  args?: string[];
}

/** What the shell-form command runs after the launcher. */
const RUN = (agent: HookAgent) => `hook run ${agent}`;

/** The launcher in double quotes, for sh, bash, zsh and fish: `"`, `$`, `` ` `` and `\` escaped. */
const dq = (text: string) => `"${text.replace(/[$`"\\]/g, "\\$&")}"`;

/**
 * The launcher in a shell command, by its absolute path so the agent's PATH does not matter.
 * Claude Code runs shell form with sh on macOS and Linux, and Codex with `$SHELL -lc` (sh, bash,
 * zsh or fish 3+) or `cmd /C` on Windows.
 *
 * On macOS and Linux a launcher under HOME is written as `"$HOME/…"`, so a settings file shared
 * between machines through dotfiles works on each; and a launcher or node that is gone exits 0
 * quietly instead of failing every session start: `test -x <launcher> && <launcher> hook run <agent>
 * 2>/dev/null; true`. It reads the same in those four shells. `<launcher> … || true` does not:
 * fish stops at a command it can't find, before `|| true`, says so and exits 127.
 *
 * On Windows cmd expands `%NAME%` even inside quotes, so a path that holds a `%` goes through
 * `%USERPROFILE%`, which cmd expands once, without expanding the result. Known limit: a `%` in a
 * custom XDG_STATE_HOME outside the profile is written as it is, and cmd may expand it.
 */
function shellCommand(
  agent: HookAgent,
  launcher: string,
  platform: NodeJS.Platform,
  profile = process.env.USERPROFILE,
  home = homedir(),
): string {
  if (platform === "win32") {
    const rest =
      profile && launcher.toLowerCase().startsWith(`${profile.toLowerCase()}\\`)
        ? launcher.slice(profile.length)
        : undefined;
    const path =
      launcher.includes("%") && rest !== undefined && !rest.includes("%")
        ? `%USERPROFILE%${rest}`
        : launcher;
    return `"${path}" ${RUN(agent)}`;
  }
  const path = launcher.startsWith(`${home}/`)
    ? `"$HOME${dq(launcher.slice(home.length)).slice(1)}`
    : dq(launcher);
  return `test -x ${path} && ${path} ${RUN(agent)} 2>/dev/null; true`;
}

/**
 * What the agent runs. Claude Code on Windows gets exec form: in shell form it uses Git Bash, or
 * PowerShell without it, which refuses a quoted path followed by arguments; and exec form needs a
 * real executable, not the .cmd launcher. So it runs node, through the node link in bin/ that
 * `self-install` points at each new node, with the installed copy's entry, as the launcher does.
 * @internal Exported for the tests.
 */
export function hookHandler(
  agent: HookAgent,
  options: {
    platform?: NodeJS.Platform;
    launcher?: string;
    node?: string;
    cli?: string;
    profile?: string;
    home?: string;
  } = {},
): HookHandler {
  const platform = options.platform ?? process.platform;
  if (agent === "claude-code" && platform === "win32")
    return {
      type: "command",
      command: options.node ?? linkedNode(stableNode()),
      args: [options.cli ?? installedCli(), "hook", "run", agent],
    };
  return {
    type: "command",
    command: shellCommand(
      agent,
      options.launcher ?? launcherPath(),
      platform,
      options.profile,
      options.home,
    ),
  };
}

const NAME = "fleetrc";

/** A launcher path as fleetrc writes it: double-quoted (escapes allowed) or bare, ending in fleetrc. */
const LAUNCHER = String.raw`(?:"(?:[^"\\]|\\.)*[\\/]${NAME}(?:\.cmd)?"|[^\s"'\`;&|<>()$]*[\\/]${NAME}(?:\.cmd)?)`;

/**
 * The commands fleetrc writes, by this install or another one: `test -x <launcher> &&
 * <launcher> hook run <agent> 2>/dev/null; true`, one launcher (any path, also `"$HOME/…"`) named
 * twice; on Windows the launcher (also `"%USERPROFILE%\…"`) with `hook run <agent>`. Nothing else:
 * a user's command that only mentions them is not fleetrc's.
 */
const OWN_COMMAND = new RegExp(
  String.raw`^(?:test -x (${LAUNCHER}) && \1 hook run (?:claude-code|codex) 2>/dev/null; true|${LAUNCHER} hook run (?:claude-code|codex))$`,
);

const DISABLED_POSIX = "exit 0 # fleetrc: disabled legacy hook";
const DISABLED_WINDOWS = "exit /b 0 & rem fleetrc: disabled legacy hook";
const isDisabledCommand = (command: unknown) =>
  command === DISABLED_POSIX || command === DISABLED_WINDOWS;

/**
 * A matcher group that runs on every event of its kind in `agent`: no matcher, or one that matches
 * all. Codex also accepts null and the regex `.*` as catch-alls.
 */
const catchAll = (group: Record<string, unknown>, agent: HookAgent) =>
  group.matcher === undefined ||
  (agent === "codex" && (group.matcher === null || group.matcher === ".*")) ||
  group.matcher === "" ||
  group.matcher === "*";

/** One of the no-ops fleetrc leaves in place of a Codex entry it removed. */
const isDisabled = (hook: unknown) =>
  isRecord(hook) &&
  hook.type === "command" &&
  hook.args === undefined &&
  isDisabledCommand(hook.command);

const isOwnCommand = (command: unknown) =>
  typeof command === "string" && OWN_COMMAND.test(command.trim());

/**
 * An entry fleetrc wrote: a command above, a disabled placeholder, or exec form, node with
 * fleetrc's installed copy (`…/fleetrc/app/cli.mjs`) and `hook run <agent>`.
 * @internal Exported for the tests.
 */
export function isOwnHandler(hook: unknown): boolean {
  if (!isRecord(hook)) return false;
  if (hook.args === undefined)
    return (
      isOwnCommand(hook.command) || (hook.type === "command" && isDisabledCommand(hook.command))
    );
  const args = hook.args;
  return (
    typeof hook.command === "string" &&
    // node: any program in fleetrc's bin/node-dir (it keeps node's own name, which may be
    // renamed, such as node-v24.exe), or any node by name.
    (new RegExp(String.raw`[\\/]${NAME}[\\/]bin[\\/]node-dir[\\/][^\\/]+$`, "i").test(
      hook.command,
    ) ||
      /^node(?:\.exe)?$/i.test(hook.command.split(/[\\/]/).at(-1)!)) &&
    Array.isArray(args) &&
    args.length === 4 &&
    typeof args[0] === "string" &&
    new RegExp(String.raw`[\\/]${NAME}[\\/]app[\\/]cli\.mjs$`, "i").test(args[0]) &&
    args[1] === "hook" &&
    args[2] === "run" &&
    (args[3] === "claude-code" || args[3] === "codex")
  );
}

const sameHandler = (a: Record<string, unknown>, b: HookHandler) =>
  a.command === b.command && JSON.stringify(a.args) === JSON.stringify(b.args);

type Json = Record<string, unknown>;

/** Removes fleetrc's handlers, leaving no-ops where removal would shift Codex approvals. */
function withoutOwn(
  groups: unknown,
  preserveIndices = false,
  keep?: unknown,
  match: (hook: unknown) => boolean = isOwnHandler,
): { groups: unknown[]; changed: boolean } {
  const isOwn = (hook: unknown) => hook !== keep && match(hook);
  if (!Array.isArray(groups)) return { groups: [], changed: false };
  const lastOtherGroup = preserveIndices
    ? groups.findLastIndex(
        (group: unknown) =>
          isRecord(group) &&
          Array.isArray(group.hooks) &&
          group.hooks.some((hook: unknown) => !isOwn(hook)),
      )
    : -1;
  const disabled: HookHandler = {
    type: "command",
    command: process.platform === "win32" ? DISABLED_WINDOWS : DISABLED_POSIX,
  };
  let changed = false;
  const kept = groups.flatMap((group: unknown, index) => {
    if (!isRecord(group) || !Array.isArray(group.hooks)) return [group];
    const lastOther = preserveIndices
      ? group.hooks.findLastIndex((hook: unknown) => !isOwn(hook))
      : -1;
    const keepGroup = index < lastOtherGroup && lastOther === -1;
    const touched = { group: false };
    const hooks = group.hooks.flatMap((hook: unknown, position: number) => {
      if (!isRecord(hook) || !isOwn(hook)) return [hook];
      if (keepGroup || position < lastOther) {
        // A placeholder stays as it is: Codex trusts it by its hash.
        if (isDisabled(hook)) return [hook];
        touched.group = true;
        return [disabled];
      }
      touched.group = true;
      return [];
    });
    if (!touched.group) return [group];
    changed = true;
    // A group that held only fleetrc's handler goes with it.
    return hooks.length === 0 ? [] : [{ ...group, hooks }];
  });
  return { groups: kept, changed };
}

/** The events and handler entries that belong to fleetrc. */
function ownHandlers(
  raw: unknown,
  match: (hook: unknown) => boolean = isOwnHandler,
): { event: string; handler: Record<string, unknown> }[] {
  if (!isRecord(raw) || !isRecord(raw.hooks)) return [];
  return Object.entries(raw.hooks).flatMap(([event, groups]) =>
    Array.isArray(groups)
      ? groups.flatMap((group: unknown) =>
          isRecord(group) && Array.isArray(group.hooks)
            ? group.hooks.flatMap((hook: unknown) =>
                isRecord(hook) && match(hook) ? [{ event, handler: hook }] : [],
              )
            : [],
        )
      : [],
  );
}

export interface HookChange {
  agent: HookAgent;
  file: string;
  /** The file changed, or would in a dry run. */
  changed: boolean;
  /** Not done: the agent's folder is missing, or the file does not read. */
  skipped?: string;
  error?: string;
  /** The commands of fleetrc 0.1/0.2 entries taken out. */
  old?: string[];
  /** Only those old entries changed: fleetrc's own hook was already as the command leaves it. */
  onlyOld?: true;
}

/** A hooks file's text as a JSON object. */
function parseObject(text: string, file: string): Json {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch (error) {
    throw new JsonFileError(`${file} is not valid JSON: ${messageOf(error)}`);
  }
  if (!isRecord(raw)) throw new JsonFileError(`${file} is not a JSON object`);
  return raw;
}

const copy = (value: Json): Json => structuredClone(value);

/**
 * Changes a hooks file with `change`, keeping its layout and mode, through a link to its target.
 * The edit comes from one read of the file, and is written only if the file still holds what was
 * read: the agent or the user may write it meanwhile. Then it tries once more, and after that
 * reports a conflict and writes nothing. A link to a file that does not exist is left alone. `step`
 * runs before that last check, for tests.
 * @internal Exported for the tests.
 */
export function editHooksFile(
  file: string,
  change: (raw: Json) => void,
  options: { dryRun?: boolean; create?: boolean; step?: () => void } = {},
): { changed: boolean; error?: string } {
  let target = file;
  if (lstat(file)?.isSymbolicLink())
    try {
      target = realpathSync(file);
    } catch {
      return {
        changed: false,
        error: `${tildify(file)} is a link to ${readlinkSync(file)}, which does not exist; fleetrc left it alone`,
      };
    }
  for (let attempt = 0; attempt < 2; attempt++) {
    const snapshot = readText(target);
    if (snapshot === undefined && !options.create) return { changed: false };
    let before: Json;
    try {
      before = snapshot === undefined ? {} : parseObject(snapshot, file);
    } catch (error) {
      return { changed: false, error: messageOf(error) };
    }
    const after = copy(before);
    change(after);
    if (JSON.stringify(after) === JSON.stringify(before)) return { changed: false };
    if (options.dryRun) return { changed: true };
    const out =
      (snapshot === undefined ? undefined : editJsonText(snapshot, before, after)) ??
      `${JSON.stringify(after, null, 2)}\n`;
    const mode = snapshot === undefined ? undefined : statSync(target).mode & 0o7777;
    // Claude Code writes settings.json too, without a lock, so a write of its between this read
    // and the rename is lost: a narrow window this check can't close.
    if (!replaceIfUnchanged(places(), target, snapshot, out, mode, options.step)) continue;
    return { changed: true };
  }
  return {
    changed: false,
    error: `${tildify(file)} changed while fleetrc was editing it, so nothing was written; run the command again`,
  };
}

/** Changes the agent's hooks file with `change`; a file that would not change is left alone. */
function changeFile(
  agent: HookAgent,
  change: (raw: Json) => void,
  options: { dryRun: boolean; create: boolean },
): HookChange {
  const file = hookFile(agent);
  // Set by the last attempt of the edit: the old entries it took out, and whether the command's
  // own change did anything after that.
  const edit: { old: string[]; own: boolean } = { old: [], own: false };
  const result = editHooksFile(
    file,
    (raw) => {
      edit.old = withoutOldHooks(raw, agent);
      const before = JSON.stringify(raw);
      change(raw);
      edit.own = JSON.stringify(raw) !== before;
    },
    options,
  );
  const { old, own } = edit;
  if (!result.changed || old.length === 0) return { agent, file, ...result };
  return { agent, file, ...result, old, ...(own ? {} : { onlyOld: true as const }) };
}

/**
 * The agents to act on: those named, else Claude Code and Codex where their folder exists. A named
 * agent whose folder is missing gets one.
 */
function chosen(
  agents: readonly HookAgent[] | undefined,
): { agent: HookAgent; skipped?: string }[] {
  if (agents) return agents.map((agent) => ({ agent }));
  return HOOK_AGENTS.map((agent) =>
    existsSync(agentHome(agent))
      ? { agent }
      : { agent, skipped: `${tildify(agentHome(agent))} does not exist` },
  );
}

/**
 * Puts `handler` in `raw`'s SessionStart, in place of any entry of fleetrc's; an event that
 * already holds it, once, is left alone.
 * @internal Exported for the tests.
 */
export function withHook(raw: Json, handler: HookHandler, agent: HookAgent) {
  const hooks: Json = isRecord(raw.hooks) ? raw.hooks : {};
  for (const event of EVENTS) {
    const existing: unknown = hooks[event];
    const own = ownHandlers({ hooks: { [event]: existing } });
    // Already there once, in a group that runs for every session start: nothing to do.
    const holder = Array.isArray(existing)
      ? existing.find(
          (group: unknown) =>
            isRecord(group) && Array.isArray(group.hooks) && group.hooks.includes(own[0]?.handler),
        )
      : undefined;
    if (
      own.length === 1 &&
      sameHandler(own[0]!.handler, handler) &&
      isRecord(holder) &&
      catchAll(holder, agent)
    )
      continue;
    if (Array.isArray(existing)) {
      // Codex keys a hook's approval to its place, so an older entry of fleetrc's is replaced
      // where it stands, and any others become no-ops where a hook after them would move. Claude
      // Code's is replaced where it stands too, and its others removed.
      // SAFETY: Typed by assertion: the callback below sets it, which a plain `undefined` would hide.
      let placed = undefined as HookHandler | undefined;
      const groups = existing.map((group: unknown) =>
        isRecord(group) && Array.isArray(group.hooks)
          ? {
              ...group,
              hooks: group.hooks.map((hook: unknown) => {
                // Only a group that runs for every session start may hold it.
                if (placed || !catchAll(group, agent) || !isOwnHandler(hook) || isDisabled(hook))
                  return hook;
                placed = { ...handler };
                return placed;
              }),
            }
          : group,
      );
      if (placed) {
        hooks[event] = withoutOwn(groups, agent === "codex", placed).groups;
        continue;
      }
    }
    hooks[event] = [...withoutOwn(hooks[event], agent === "codex").groups, { hooks: [handler] }];
  }
  raw.hooks = hooks;
}

/**
 * Takes every entry of fleetrc's out of `raw`, and the groups and events left empty by it; in
 * Codex, one a hook of the user's follows becomes a no-op instead.
 * @internal Exported for the tests.
 */
export function withoutHooks(raw: Json, agent?: HookAgent, match = isOwnHandler) {
  if (!isRecord(raw.hooks)) return;
  for (const [event, groups] of Object.entries(raw.hooks)) {
    // In Codex, a no-op stays where taking the entry out would move a hook after it.
    const { groups: kept, changed } = withoutOwn(groups, agent === "codex", undefined, match);
    if (!changed) continue;
    if (kept.length > 0) raw.hooks[event] = kept;
    else delete raw.hooks[event];
  }
  if (Object.keys(raw.hooks).length === 0) delete raw.hooks;
}

/**
 * Removes the entries fleetrc 0.1 and 0.2 wrote that this version no longer runs, under any
 * event: the prompt hook, `[npx [-y ]]fleetrc hook prompt` or `<launcher> hook prompt`, and
 * `<launcher> hook run <agent> 2>/dev/null || true`. Left in place, the prompt hook fails on
 * every prompt. Delete this once those installs have run `hook install` or `init` once.
 */
const OLD_COMMANDS = [
  new RegExp(String.raw`^(?:npx (?:-y )?)?${NAME} hook prompt$`),
  new RegExp(String.raw`^${LAUNCHER} hook prompt$`),
  new RegExp(String.raw`^${LAUNCHER} hook run (?:claude-code|codex) 2>/dev/null \|\| true$`),
];

const isOldHandler = (hook: unknown) => {
  const command = isRecord(hook) && hook.args === undefined ? hook.command : undefined;
  return typeof command === "string" && OLD_COMMANDS.some((old) => old.test(command.trim()));
};

/** Takes the old entries out of `raw` and returns their commands. */
function withoutOldHooks(raw: Json, agent: HookAgent): string[] {
  const old = ownHandlers(raw, isOldHandler).map(({ handler }) => String(handler.command));
  if (old.length > 0) withoutHooks(raw, agent, isOldHandler);
  return old;
}

/**
 * Adds fleetrc's hook to each agent's file, replacing an older entry of fleetrc's. `node` is
 * the node the launcher runs (Claude Code on Windows runs it through bin/'s node link).
 */
export function installHooks(
  agents: readonly HookAgent[] | undefined,
  options: { dryRun?: boolean; node?: string } = {},
): HookChange[] {
  const node = options.node === undefined ? undefined : linkedNode(options.node);
  return chosen(agents).map(({ agent, skipped }) => {
    if (skipped) return { agent, file: hookFile(agent), changed: false, skipped };
    const handler = hookHandler(agent, node === undefined ? {} : { node });
    return changeFile(agent, (raw) => withHook(raw, handler, agent), {
      dryRun: options.dryRun ?? false,
      create: true,
    });
  });
}

/** Takes fleetrc's hook out of each agent's file, leaving every other hook and field. */
export function removeHooks(
  agents: readonly HookAgent[] | undefined,
  options: { dryRun?: boolean } = {},
): HookChange[] {
  return chosen(agents).map(({ agent, skipped }) => {
    if (skipped) return { agent, file: hookFile(agent), changed: false, skipped };
    return changeFile(agent, (raw) => withoutHooks(raw, agent), {
      dryRun: options.dryRun ?? false,
      create: false,
    });
  });
}

function hookEntries() {
  return HOOK_AGENTS.map((agent) => {
    const file = hookFile(agent);
    let raw: unknown;
    try {
      raw = readJson(file);
    } catch {
      raw = undefined;
    }
    return { agent, file, handlers: ownHandlers(raw) };
  });
}

/**
 * The agents whose hooks file runs `fleetrc hook run` on SessionStart: what starts syncs. An
 * entry under another event or an approval placeholder starts none.
 */
export function installedHooks(): { agent: HookAgent; file: string }[] {
  return hookEntries().flatMap(({ agent, file, handlers }) => {
    const starts = handlers.some(
      ({ event, handler }) =>
        EVENTS.some((known) => known === event) && !isDisabledCommand(handler.command),
    );
    return starts ? [{ agent, file }] : [];
  });
}

/** One line for each agent, for `hook install`, `hook remove` and `init`. */
export function formatHookChanges(
  changes: readonly HookChange[],
  action: "install" | "remove",
  dryRun = false,
): string[] {
  const lines = changes.map((change) => {
    const name = AGENT_NAMES[change.agent];
    const where = tildify(change.file);
    if (change.error) return `${name}: ${change.error}`;
    if (change.skipped) return `${name}: skipped, ${change.skipped}`;
    const own = change.changed && change.onlyOld === undefined;
    if (action === "remove")
      return own
        ? `${name}: ${dryRun ? "would remove" : "removed"} fleetrc's hook from ${where}`
        : `${name}: no fleetrc hook in ${where}`;
    if (!own) return `${name}: hook already in ${where}`;
    const done = `${name}: ${dryRun ? "would add" : "added"} fleetrc's hook to ${where}, run when a session starts`;
    // Codex runs a new hook only once the user trusts it.
    return change.agent === "codex"
      ? `${done}; Codex asks you to trust a new hook: open /hooks in Codex and approve it`
      : done;
  });
  const old = changes.flatMap((change) =>
    (change.old ?? []).map(
      (command) =>
        `${AGENT_NAMES[change.agent]}: ${dryRun ? "would remove" : "removed"} the old \`${command}\` entry from ${tildify(change.file)}`,
    ),
  );
  return [...old, ...lines];
}

/** What starts a sync here, in words, for `status` and `doctor`; with neither, how to add one. */
export function describeTrigger(hooks: readonly { agent: HookAgent }[], timer: boolean): string {
  const agents = hooks
    .map(({ agent }) =>
      agent === "codex"
        ? `${AGENT_NAMES[agent]} (configured; requires approval in /hooks)`
        : AGENT_NAMES[agent],
    )
    .join(" and ");
  if (hooks.length > 0 && timer) return `the session hooks of ${agents}, and the timer`;
  if (hooks.length > 0) return `the session hooks of ${agents}`;
  if (timer) return "the timer";
  return "nothing starts a sync on this machine; run `fleetrc hook install` where Claude Code or Codex runs, or `fleetrc timer install` on a machine where no agent runs";
}
