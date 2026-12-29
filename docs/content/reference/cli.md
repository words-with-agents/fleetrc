---
title: Commands
description: Reference for every fleetrc command, subcommand, flag, exit code, JSON output shape, and environment variable.
navigation.order: 1
icon: i-lucide-terminal
---

`fleetrc` alone previews the configured sync offline or prints the setup command. It exits `1` when setup or a fix is needed. Run `fleetrc <command> --help` for one command's options. Node.js older than 22.12 exits `1` before any command runs.

## Commands

| Command | Dry run | Exit | What it does |
| --- | --- | --- | --- |
| `sync [source]` | yes | `0`, `1` | Fetch all sources, or only `source`, and link skills, files, MCP, and agent hooks. |
| `init [manifest]` | yes | `0`, `1` | Point this machine at a manifest, migrate skills, sync, install launcher and hooks, keep timer; exits `1` unchanged if skills would be lost. |
| `status` | no | `0` | Show manifest, last run, held updates, forks, conflicts, trigger, timer, stale Codex sessions. Offline. |
| `list` | no | `0` | List linked skills, files, and config entries with source and path. Local state only. |
| `agents` | no | `0`, `1` | List agent ids, installed state, and folders. Works without a manifest. Offline. |
| `doctor [--mcp]` | no | `0`, `1` | Run health checks; `--mcp` probes synced Streamable HTTP MCP servers ([Doctor checks](/reference/doctor)). |
| `add <source>` | yes | `0`, `1` | Add a source (`owner/repo`, git/index URL, GitHub/GitLab page, `npm:<pkg>`, or path). |
| `remove <source\|skill>` | yes | `0`, `1` | Delete a root source, exclude a skill, or update `exclude`/`excludeSources` in `extends`. |
| `adopt <path>` | yes | `0`, `1` | Move a hand-made skill into the first `"adopt": true` source, or first `git` `path` source. |
| `fork <skill>` | yes | `0`, `1` | Copy a vendored git skill and record `forks.<skill>`. Add it to the original source's `exclude` only if the root manifest defines that source. |
| `diff [skill\|mcp/<agent>/<server>]` | no | `0`, `1` | Show review updates, one skill's edits/update, or a held MCP entry against the manifest. |
| `merge <skill>` | yes | `0`, `1` | Three-way merge upstream into an edited skill or fork (`1` on conflict; `--dry-run` exits `0`). |
| `update <source>` | yes | `0`, `1` | Sync one `review` source and apply its held updates. |
| `timer install` | yes | `0`, `1` | Install or update `fleetrc-sync` from `timer` schedule (no change if identical). |
| `timer status` | no | `0`, `1` | Show timer state, last/next run, linger, and log (`1` when not installed). |
| `timer remove` | yes | `0`, `1` | Remove `fleetrc-sync`. Prints `no timer installed` and exits `0` when absent (on Linux even if foreign); macOS exits `1` if foreign. |
| `fleet init <host\|tag>...` | yes | `0`, `1` | Run `npx fleetrc init` on hosts with this repo manifest, then add them to `fleet` (`1` on host, tag, or sync error). |
| `fleet add [host\|tag...]` | yes | `0`, `1` | Add hosts to `fleet`; with no host, suggest tailnet machines and tags. |
| `fleet sync [host\|tag...]` | yes | `0`, `1` | Run `sync --json` over SSH on `fleet` hosts or named targets (`1` on host or sync error). |
| `fleet status [host\|tag...]` | no | `0`, `1` | Show each host's last run, skill count, and `behind`. Version is in `--json` only (`lastRun.program.version`). |
| `fleet upgrade [host\|tag...]` | no | `0`, `1` | Install this version on hosts via `npx ... fleetrc self-install`, then sync (`1` on host or sync error). |
| `fleet run [host\|tag...] -- <cmd>` | no | `0`, `1` | Run `<cmd>` only on targets matching a host name or `tag:<name>`. With no targets, run here and on all `fleet` hosts. |
| `hook install [agent]` | yes | `0`, `1` | Install `SessionStart` hook in `claude-code`/`codex` (existing folders, or creates named one). |
| `hook remove [agent]` | yes | `0`, `1` | Remove fleetrc's `SessionStart` hook from `claude-code`/`codex`. |
| `hook run <agent>` | no | `0` | Entry point run by session hooks (`claude-code` or `codex`); loads hook code only. |
| `self-install` | no | `0`, `1` | Copy fleetrc into the state folder (`app/`, launcher `bin/fleetrc`) and, on macOS and Linux, link `~/.local/bin/fleetrc` when that folder is on `PATH` and no `fleetrc` is; reinstalls the timer if `node` changed. |

## Flags

Unsupported flags, `--dry-run` on read-only commands, and `--copy` with `--no-copy` exit `2`. Besides `--help` and `--version`, only `--manifest` works on `diff`, only `--json` works on `status` and `list`, and `hook run` and `self-install` take no flags.

| Flag | Commands | Meaning |
| --- | --- | --- |
| `--dry-run` | Commands marked yes | Preview changes without writing; never saves `--copy`. |
| `--json` | All except `diff`, `hook run`, `self-install` | Print one JSON document on stdout; messages go to stderr. |
| `--offline` | `sync`, `init`, `update`, `add`, `remove`, `adopt`, `fork` | Link what is already fetched; no network. |
| `--copy`, `--no-copy` | `sync`, `init`, `update`, `add`, `remove`, `adopt`, `fork`, `fleet init` | Copy skill folders instead of linking, or link again (`config.json`). |
| `--manifest <m>` | All except `status`, `list`, `hook`, `self-install` | Use `<m>` instead of the configured manifest. |
| `-v`, `--version` | Any command (fast path alone) | Print version and exit. |
| `-h`, `--help` | Any command | Print usage and flags. |
| `--timer` | `init`, `fleet init` | Install the OS timer during setup. |
| `--no-hooks` | `init`, `fleet init` | Skip installing session hooks. |
| `--force` | `init`, `fleet init` | Proceed if skills would be lost or a host has another manifest. |
| `--timeout <s>` | `fleet` | Seconds per host (default `30`; `120` for `fleet init`). |
| `--mcp` | `doctor` | Also probe synced Streamable HTTP MCP servers. |
| `--id <id>` | `add` | Source id (default: repo, host, or package name). |
| `--skills <glob>` | `add` | Skill folders glob inside the source. |
| `--include <name>` | `add` | Only this skill (repeatable). |
| `--exclude <name>` | `add` | Never this skill (repeatable). |
| `--review` | `add` | Set `"update": "review"` on the source. |

## Exit codes

Errors print `fleetrc: <message>` on stderr (`FLEETRC_DEBUG` adds a stack). Under `--json`, errors also print `{ "ok": false, "error": "<message>" }` on stdout.

| Code | Meaning |
| --- | --- |
| `0` | Command succeeded. |
| `1` | Runtime failure: sync errors, `doctor` `FAIL`, merge conflicts, missing timer, host failure, bad manifest, or unreadable repo. |
| `2` | Invalid command line: unknown command/flag, missing or extra argument, unsupported `--dry-run`, or contradicting flags. |

## JSON output

`list --json` reads `state.json` directly without loading the CLI. Future versions only add fields or bump `version`. Check that a skill's `dir` has a readable `SKILL.md`.

| Command | Top-level keys |
| --- | --- |
| `sync`, `update` | `version`, `host`, `program` (`version`), `manifest`, `startedAt`, `finishedAt`, `dryRun`, `offline`, `ok`, `previewLimitations?`, `sources`, `skills`, `files`, `entries`, `shadowed`, `renamed`, `edited`, `held`, `pending`, `targets`, `hooks`, `warnings`, `errors`. |
| `init` | `{ plan, applied, sync, installed, hooks?, timer? }`; `--dry-run`: plan plus `launcher`, `hooks?`, `timer`. |
| `status` | `manifest`, `lastRun`, `lastChange`, `files` (count), `entries` (count), `forks`, `staleSessions`, `trigger`, `timer`, `timerSchedule?`. |
| `list` | `version` (`1`), `lastChange`, `skills`, `files`, `entries`. |
| `agents` | `[{ id, name, dir?, detected, linkedInto?, kinds? }]`. |
| `doctor` | `[{ name, ok, detail, skipped?, warn? }]`. |
| `add`, `remove` | Change keys plus `file`, `push`, `dryRun`, `sync?`. |
| `adopt` | `{ name, to, dryRun, sync? }`. |
| `fork` | `{ name, from, to, fork, manifest: { file, push }, dryRun, sync? }`. |
| `merge` | `{ merged, conflicts, into, dryRun, resolved?, markers?, manifest? }`. |
| `fleet sync\|status\|upgrade\|init` | One result per host (`init --dry-run`: `{ host, via?, command?, error? }`; edit error: `{ hosts, error }`). |
| `fleet add` | `{ suggestions, tags }` (no host); `{ added, file, push, dryRun }` (with hosts). |
| `fleet run` | `[{ host, reachable, exitCode, stdout, error? }]`. |
| `timer`, `hook` | Timer spec/status (`remove --dry-run`: `{ dryRun, existed }`), or hook change array. |

## Environment variables

| Variable | Effect |
| --- | --- |
| `XDG_CONFIG_HOME`, `XDG_STATE_HOME` | Move config and state to `<dir>/fleetrc` (relative values ignored). `XDG_CONFIG_HOME` also moves OpenCode. |
| `APPDATA`, `LOCALAPPDATA` | Windows config (`%APPDATA%\fleetrc`) and state (`%LOCALAPPDATA%\fleetrc`) when XDG unset. |
| `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME`, `COPILOT_HOME`, `PI_CODING_AGENT_DIR` | Move each agent's home directory; detected there. |
| `FLEETRC_PACKAGE` | `npx` package for `fleet init`/`upgrade` (tarball, URL, preview); skips release check. |
| `FLEETRC_DEBUG` | Print stack trace on unexpected errors. |
| `NPM_TOKEN` | Bearer token for `npm` sources. Sent to the configured registry origin and registry origins named in the root manifest. |
| `npm_config_registry` | Registry for `npm` sources without `registry` and `fleet` release check (15 s timeout, default `https://registry.npmjs.org`). |
| `SSH_AUTH_SOCK` | Forwarded from agent to hook-started syncs. |
| `PATHEXT` | Extensions for Windows `bins` lookup (default `.EXE;.CMD;.BAT`). |
| `FLEETRC_TIMER` | Set by hooks/timer: adds timestamps and exits `0` on lock contention. |
| `FLEETRC_HOOK`, `FLEETRC_CHANGED` | Set by fleetrc for manifest `hooks` commands. |
| `DO_NOT_TRACK` | Set to `1` unless already set. |
