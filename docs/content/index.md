---
title: fleetrc
description: One manifest in git for your agent skills, instruction files, MCP servers and hooks, synced by session hooks or a timer.
layout: home
seo.title: fleetrc · The same agent skills on every machine
---

::fleetrc-hero
# The same agent skills on every machine

One manifest in git lists your skills, instruction files, MCP servers and hooks. fleetrc links them into every supported agent and syncs them through Claude Code or Codex session hooks, or on a timer.

#agents
```text
Set up fleetrc on all my machines by following https://raw.githubusercontent.com/words-with-agents/fleetrc/main/docs/agent-setup.md. If you can't read it, stop and ask me.
```

#humans
```sh
npx fleetrc init my-team/agents --dry-run
```
::

## One manifest, every agent

`.fleetrc/manifest.json` lives in a git repository, usually the one that holds your own skills. Every machine points at it.

```json [.fleetrc/manifest.json]
{
  "$schema": "https://unpkg.com/fleetrc/schema.json",
  "extends": ["my-team/agents"],
  "sources": [
    { "id": "mine", "git": "me/skills", "path": "~/code/skills", "adopt": true },
    { "id": "nuxt", "git": "onmax/nuxt-skills", "include": ["nuxt", "nuxt-ui"] }
  ],
  "fleet": ["laptop", "tag:servers"]
}
```

::card-group
:::card{title="Manifest" icon="i-lucide-file-json" to="/guide/manifest"}
Git, npm, index and local sources
:::

:::card{title="Sync" icon="i-lucide-refresh-cw" to="/guide/sync"}
Local edits held, updates reviewed
:::

:::card{title="Hooks and MCP" icon="i-lucide-plug" to="/guide/hooks-and-mcp"}
Session hooks, MCP servers, agent hooks
:::

:::card{title="Fleet" icon="i-lucide-server" to="/guide/fleet"}
SSH hosts and Tailscale tags
:::
::

## When it syncs

- An active fleetrc session hook in Claude Code or Codex starts a background sync when none was tried in the last 15 minutes and none is running.
- For automatic sync on any machine without an active fleetrc session hook, use the [timer](./guide/timer.md): systemd, launchd or Task Scheduler.
- `fleetrc fleet sync` syncs every machine in `fleet` from the one you're on.
