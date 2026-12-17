---
title: Quick start
description: Set up fleetrc on one machine from a git repository, preview changes with a dry run, and verify your first sync.
navigation.order: 2
icon: i-lucide-download
---

Requires Node.js 22.12 or newer, plus `git` for git sources. Nothing has to be installed first because `npx fleetrc init` installs fleetrc itself.

To let an agent set up every machine, paste this prompt (every page is also served as Markdown at `/raw/<page>.md` and indexed at `/llms.txt`).

```md
Set up fleetrc on all my machines by following https://raw.githubusercontent.com/words-with-agents/fleetrc/main/docs/agent-setup.md. If you can't read it, stop and ask me.
```

## First setup

::steps
### Create a manifest and a skill

Put `.fleetrc/manifest.json` and one skill in a git repository (here `me/agents`) and push it.

```json [.fleetrc/manifest.json]
{
  "sources": [
    { "id": "mine", "git": "me/agents", "skills": "skills/*" }
  ]
}
```

```md [skills/code-review/SKILL.md]
---
name: code-review
description: Review a diff before it merges
---
code-review body
```

### Preview the setup

Pass the repository to `init --dry-run`. It shows what would move and change without writing anything.

```sh
npx fleetrc init me/agents --dry-run
```

<!-- prettier-ignore -->
```text [Output]
fleetrc init: manifest me/agents//.fleetrc/manifest.json
  link 1 skills into 2 agent folders: ~/.agents/skills, ~/.claude/skills
  skill names: 0 before, 1 after; none lost
  names after: code-review
  would install ~/.local/state/fleetrc/bin/fleetrc, the copy new shells, the hooks, the timer and `fleet` run (node /usr/local/bin/node)
  Claude Code: would add fleetrc's hook to ~/.claude/settings.json, run when a session starts
  Codex: would add fleetrc's hook to ~/.codex/hooks.json, run when a session starts; Codex asks you to trust a new hook: open /hooks in Codex and approve it
```

### Run init

```sh
npx fleetrc init me/agents
```

<!-- prettier-ignore -->
```text [Output]
fleetrc init: manifest me/agents//.fleetrc/manifest.json
  link 1 skills into 2 agent folders: ~/.agents/skills, ~/.claude/skills
  skill names: 0 before, 1 after; none lost
  names after: code-review
fleetrc: linked 1 skills into 2 folders
  + added: code-review
  ~/.agents/skills: 1 new
  ~/.claude/skills: 1 new
`fleetrc` runs ~/.local/state/fleetrc/bin/fleetrc, through ~/.local/bin/fleetrc
Claude Code: added fleetrc's hook to ~/.claude/settings.json, run when a session starts
Codex: added fleetrc's hook to ~/.codex/hooks.json, run when a session starts; Codex asks you to trust a new hook: open /hooks in Codex and approve it
```

Running `init` writes **`config.json`**, this machine's settings file in `~/.config/fleetrc` (`%APPDATA%\fleetrc` on Windows). It copies fleetrc under `app/` in `~/.local/state/fleetrc` (`%LOCALAPPDATA%\fleetrc` on Windows) with a **`launcher`** under `bin/` that shells, hooks, and the timer run.

On macOS and Linux, it links `~/.local/bin/fleetrc` when `~/.local/bin` is on `PATH` (here or in your login shell) and no `fleetrc` is already on `PATH`. It installs a **`session hook`** (`SessionStart`) in Claude Code and Codex where each folder exists. In Codex, open `/hooks` once and approve it.

### Check the sync

Verify the linked folders, run `sync`, and check `status`.

```sh
ls -A ~/.claude/skills ~/.agents/skills
```

```text [Output]
/home/you/.agents/skills:
.fleetrc-manifest.json
code-review

/home/you/.claude/skills:
.fleetrc-manifest.json
code-review
```

```sh
fleetrc sync
```

```text [Output]
fleetrc: linked 1 skills into 2 folders
```

```sh
fleetrc status
```

<!-- prettier-ignore -->
```text [Output]
manifest: me/agents//.fleetrc/manifest.json
last run: 2026-12-17T14:00:32.599Z
fleetrc: linked 1 skills into 2 folders
syncs start from: the session hooks of Claude Code and Codex (configured; requires approval in /hooks)
```

After you push a second skill (`changelog`) to `me/agents`, the next sync links it.

```sh
fleetrc sync
```

```text [Output]
fleetrc: linked 2 skills into 2 folders
  + added: changelog
  mine: 59e4963 -> dab7160
  ~/.agents/skills: 1 new
  ~/.claude/skills: 1 new
```
::

Without an active fleetrc session hook in Claude Code or Codex, pass `--timer` to `init` or run `fleetrc timer install`. See [Sync on a timer](/guide/timer).

## Next

- [Write the manifest](/guide/manifest), add sources, files, and your own skills.
- [Add MCP servers and hooks](/guide/hooks-and-mcp), sync MCP servers and hooks.
- [Sync your other machines](/guide/fleet), manage SSH hosts and Tailscale peers.
