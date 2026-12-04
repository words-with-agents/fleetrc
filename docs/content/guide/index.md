---
title: Introduction to fleetrc
description: Keep the same agent skills, instruction files, MCP servers and hooks on every agent and every machine from one manifest in git.
navigation.order: 1
navigation.title: Introduction
icon: i-lucide-book-open
---

fleetrc keeps the same agent skills, instruction files, subagents, commands, MCP servers and agent hooks on every machine you use. One manifest in a git repository lists where they come from. `fleetrc init` points a machine at it and links each skill into every installed agent, such as Claude Code, Codex, Gemini CLI, OpenCode, Cursor and GitHub Copilot. An active fleetrc session hook in Claude Code or Codex can start a background sync. For automatic sync on machines without one of those hooks, use the [timer](../guide/timer.md). From one machine, `fleetrc fleet` sets up and syncs the rest over SSH or Tailscale.

```json [.fleetrc/manifest.json]
{
  "$schema": "https://unpkg.com/fleetrc/schema.json",
  "sources": [
    { "id": "nuxt", "git": "onmax/nuxt-skills", "include": ["nuxt", "nuxt-ui"] }
  ],
  "fleet": ["laptop", "tag:servers"]
}
```

Run `npx fleetrc init me/skills` on each machine, where `me/skills` is the repository that holds the manifest. When two sources have a skill with the same name, the first one wins.

::card-group
:::card{title="Manifest" icon="i-lucide-file-json" to="/guide/manifest"}
Sources, agents, extends and forks
:::

:::card{title="Sync" icon="i-lucide-refresh-cw" to="/guide/sync"}
What a sync does, and when it runs
:::

:::card{title="Hooks and MCP" icon="i-lucide-plug" to="/guide/hooks-and-mcp"}
Session hooks, MCP servers and agent hooks
:::

:::card{title="Fleet" icon="i-lucide-server" to="/guide/fleet"}
Set up and sync other machines
:::
::
