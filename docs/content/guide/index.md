---
title: Introduction
description: Learn what fleetrc syncs across coding agents and machines, how a manifest works, and when to use another tool.
navigation.order: 1
icon: i-lucide-book-open
---

fleetrc keeps skills, instruction files, subagents, commands, MCP servers, and agent hooks the same across machines.

- A **manifest** is `.fleetrc/manifest.json` in a git repository listing what each machine receives.
- A **source** is a git repository, npm package, skill index, or local folder in that manifest.
- A **sync** links those items into each installed **agent**, a coding tool whose folder exists in your home.

Preview setup on this machine:

```sh
npx fleetrc init me/agents --dry-run
```

## When to use something else

- Skills for one project stay in that project's repository, because fleetrc writes only to folders in your home.
- With one agent on one machine and only local skills, keep them directly in that agent's folder.

## Next

- [Quick start](/guide/installation), set up one machine in four steps.
- [Write the manifest](/guide/manifest), add sources, files, and your own skills.
- [Commands](/reference/cli), every command, flag, and exit code.
