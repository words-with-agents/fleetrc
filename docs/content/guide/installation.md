---
title: Installation
description: Run fleetrc init to point a machine at your manifest, preview what changes first, and install the CLI and session hooks.
navigation.order: 2
icon: i-lucide-download
---

fleetrc needs Node.js 22.12 or newer, plus `git` for git sources. There is nothing to install first: `npx fleetrc init` does it.

## First setup

::steps
### Preview

```sh
npx fleetrc init my-team/agents --dry-run
```

The argument is the repository that holds `.fleetrc/manifest.json`, such as `owner/repo`, or a local folder such as `.`. A dry run prints what would move and change, and changes nothing.

### Run init

```sh
npx fleetrc init my-team/agents
```

`init` installs four things:

- A copy of fleetrc in `~/.local/state/fleetrc` (`%LOCALAPPDATA%\fleetrc` on Windows).
- A `fleetrc` link in `~/.local/bin`, when that folder is on your `PATH`.
- `SessionStart` hooks in Claude Code and Codex. Skip them with `--no-hooks`.
- A sync of every source, with your existing skills migrated.

### Approve the Codex hook

In Codex, open `/hooks` once and approve the fleetrc hook.
::

On a machine where no agent runs, add `--timer` to install the [timer](/guide/timer) instead.
