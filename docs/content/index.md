---
title: fleetrc
description: One manifest in git for your agent skills, instruction files, MCP servers and hooks, synced by session hooks or a timer.
layout: home
seo.title: fleetrc · The same agent skills on every machine
---

::fleetrc-hero
# The same agent skills on every machine

One manifest in git lists your skills, instruction files, MCP servers, and hooks. It links them into each installed agent and syncs on session start or on a timer.

#agents
```md
Set up fleetrc on all my machines by following https://raw.githubusercontent.com/words-with-agents/fleetrc/main/docs/agent-setup.md. If you can't read it, stop and ask me.
```

#humans
```sh
npx fleetrc init me/agents --dry-run
```
::

## One manifest, every agent

Every machine syncs from `.fleetrc/manifest.json` in a git repository.

```json [.fleetrc/manifest.json]
{
  "sources": [
    { "id": "mine", "git": "me/agents", "skills": "skills/*" }
  ]
}
```

::card-group
:::card{title="Quick start" icon="i-lucide-download" to="/guide/installation"}
Set up one machine in four steps
:::

:::card{title="Write the manifest" icon="i-lucide-file-json" to="/guide/manifest"}
Sources, files, and your skills
:::

:::card{title="Add MCP servers and hooks" icon="i-lucide-plug" to="/guide/hooks-and-mcp"}
MCP servers and hooks
:::

:::card{title="Sync your other machines" icon="i-lucide-server" to="/guide/fleet"}
SSH hosts and Tailscale tags
:::
::
