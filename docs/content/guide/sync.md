---
title: How a sync works
description: Understand the steps of a sync, how session hooks trigger background runs, how links and copy mode work, and what the state folder and lock hold.
navigation.order: 9
navigation.group: Concepts
icon: i-lucide-refresh-cw
---

Running `fleetrc` alone previews the configured sync offline. Run `fleetrc sync` to apply the changes.

## Steps of a sync

1. Take the sync lock.
2. Load the manifest from `config.json` (asking the tailnet policy if `tailscale: true`).
3. Fetch `git`, `npm`, and `index` sources; link `local` and `git` `path` sources in place.
4. Resolve duplicate skill names so the first source wins (`shadowed` for later copies).
5. Link skills, files, MCP servers, and agent hooks; unlink dropped items.
6. Save state, run manifest `hooks`, and write the report.

```sh
fleetrc sync
```

<!-- prettier-ignore -->
```text [Output]
fleetrc: linked 5 skills into 2 folders and 4 files, with 2 MCP server and hook entries
  + added: changelog
  ~ updated: code-review
  team: 7dfa28c -> 4892720
  ~/.agents/skills: 1 new
  ~/.claude/skills: 1 new
```

## Session hooks

Running `init` installs `SessionStart` hooks in `~/.claude/settings.json` (or `CLAUDE_CONFIG_DIR`) and `~/.codex/hooks.json` (or `CODEX_HOME`) where each folder exists. Nothing in the manifest controls them. Manage them with `hook remove` and `hook install` (naming an agent creates its folder).

```sh
fleetrc hook remove
```

```text [Output]
Claude Code: removed fleetrc's hook from ~/.claude/settings.json
Codex: removed fleetrc's hook from ~/.codex/hooks.json
```

```sh
fleetrc hook install
```

<!-- prettier-ignore -->
```text [Output]
Claude Code: added fleetrc's hook to ~/.claude/settings.json, run when a session starts
Codex: added fleetrc's hook to ~/.codex/hooks.json, run when a session starts; Codex asks you to trust a new hook: open /hooks in Codex and approve it
```

Both keep other hooks. Each hook runs `fleetrc hook run <agent>` via the launcher, loading only hook code. It skips syncing only when `hook_event_name` in stdin JSON names another event. Empty stdin, non-JSON, or no event name still triggers it.

When no sync was tried in 15 minutes (from the last attempt, not last success) and none is running, it spawns `fleetrc sync` in the background. That run uses the saved `PATH` and the session's `SSH_AUTH_SOCK`, and logs to `logs/fleetrc-sync.log`. The hook itself makes no network call, prints nothing, and always exits `0`. On Linux, the launcher ends a hook with nothing to do before it starts Node.js.

> [!NOTE]
> Codex runs a hook only after `/hooks` approval. Because Codex hashes each hook, fleetrc updates its entry in place and leaves a no-op when a removed hook precedes others.

Without a session hook, use the [timer](/guide/timer).

## Link or copy

Agent folders hold a **link** (symlink, or Windows junction with copy fallback) so edits appear everywhere. **Copy mode** (`--copy`) copies folders instead. It saves to `config.json` until `--no-copy`, except on dry runs.

```sh
fleetrc sync --copy
```

<!-- prettier-ignore -->
```text [Output]
fleetrc: linked 5 skills into 2 folders and 4 files, with 2 MCP server and hook entries
  ~/.agents/skills: 5 relinked
  ~/.claude/skills: 5 relinked
```

```sh
ls -lA ~/.claude/skills; cat ~/.config/fleetrc/config.json
```

```text [Output]
total 24
-rw-rw-r-- 1 you you 1339 Dec 17 13:58 .fleetrc-manifest.json
drwxrwxr-x 2 you you 4096 Dec 17 13:58 changelog
drwxrwxr-x 2 you you 4096 Dec 17 13:58 code-review
drwxrwxr-x 2 you you 4096 Dec 17 13:58 nuxt
drwxrwxr-x 2 you you 4096 Dec 17 13:58 nuxt-ui
drwxrwxr-x 2 you you 4096 Dec 17 13:58 release-notes
{
  "manifest": "my-team/agents//.fleetrc/manifest.json",
  "copy": true
}
```

Each skills folder holds `.fleetrc-manifest.json` for fleetrc's entries.

## State folder and lock

The **state folder** is `~/.local/state/fleetrc` (`%LOCALAPPDATA%\fleetrc` on Windows; [Environment variables](/reference/cli#environment-variables)).

| Path | Holds |
| --- | --- |
| `state.json` | Linked skills, files, and entries from the last sync |
| `store/<id>/` | Fetched sources (`live`, `base`, and `upstream` copies) |
| `last-run.json` | Report of the last non-dry-run sync |
| `logs/fleetrc-sync.log` | Output of hook and timer syncs |
| `sync.lock` | Process running the current sync |
| `backup/` | Skills moved aside during `init`, by timestamp |

The **lock** (`sync.lock`) blocks concurrent syncs. A second `sync` exits `1`, or skips with exit `0` under `FLEETRC_TIMER`. Edit commands (`add`, `remove`, `adopt`, `fork`, `merge`) wait up to 10 seconds (dry runs take no lock). Killed syncs' locks are moved aside.

## Failures

Failed fetches keep their last good copy with `kept the last good copy`. Failing manifest hooks also add an error. Any error exits `1`, and `status` shows `(with errors)` ([Exit codes](/reference/cli#exit-codes)).

## Related

- [Review updates](/guide/updates), `live` and `base`.
- [Sync on a timer](/guide/timer), scheduled syncs.
- [Manifest and config fields](/reference/schema), `report`, `hub`, and `config.json`.
