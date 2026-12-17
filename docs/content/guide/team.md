---
title: Extend a team manifest
description: Inherit shared sources from a team manifest with extends while keeping commands, hooks, MCP servers, and local paths in your root manifest.
navigation.order: 4
navigation.group: Guides
icon: i-lucide-users
---

Your **root manifest** (the file `config.json` names) inherits sources from each **team manifest** in `extends`.

```json [.fleetrc/manifest.json]
{
  "extends": [
    "my-team/agents",
    { "manifest": "other-team/skills", "exclude": ["legacy-deploy"], "excludeSources": ["old-vendor"] }
  ],
  "sources": []
}
```

Entries take a location string or an object with `manifest`, `exclude`, and `excludeSources` (`fleetrc remove` writes both). Relative paths resolve against the declaring manifest.

Your `sources` come first, then `extends` in order, with each team manifest's `extends` right after it ([Write the manifest](/guide/manifest)). Duplicate source ids are skipped with a warning. When a team manifest fails to load, fleetrc warns, keeps its previous skills, and continues.

## Root-only fields

Only the root manifest may run commands, name machines, or read local folders. Extended manifests lose these fields with warnings.

| Dropped from a team manifest | Reason |
| --- | --- |
| `hooks`, `report`, `fleet`, `hub`, `bins` | Only the root manifest runs commands, names machines, or says what to install. |
| Source `mcp`, `agentHooks`, `followLinks` | Only the root manifest adds MCP servers, adds agent hooks, or follows links out of a source. |
| `git` sources with `path`, and `local` sources | Only the root manifest names folders on this machine. |
| Sources fetching from this machine (`localhost`, local git path) | Team manifests name only remote repositories (`http`, `https`, `git`, `ssh`, `owner/repo`). |

Extending a team manifest that sets those fields triggers the warnings below.

```json [root-extends-all.json]
{
  "extends": [
    "~/bad/team-all"
  ],
  "sources": []
}
```

```json [team-all/.fleetrc/manifest.json]
{
  "sources": [
    {
      "id": "a",
      "git": "my-team/agents",
      "mcp": "mcp.json",
      "agentHooks": "hooks.json"
    },
    {
      "id": "b",
      "git": "my-team/agents",
      "path": "~/clone",
      "followLinks": true
    },
    {
      "id": "c",
      "local": "~/local-skills"
    }
  ],
  "hooks": [
    {
      "run": "echo hi"
    }
  ],
  "report": {
    "run": "cat >/dev/null"
  },
  "fleet": [
    "web-1"
  ],
  "hub": "https://hub.example.com",
  "bins": [
    "fj"
  ]
}
```

<!-- prettier-ignore -->
```text
warning: extends ~/bad/team-all: ignored "mcp" of source "a"; only the root manifest can add MCP servers, since each one runs a command
warning: extends ~/bad/team-all: ignored "agentHooks" of source "a"; only the root manifest can add hooks, since each one runs a command
warning: extends ~/bad/team-all: ignored "followLinks" of source "b"; only the root manifest can follow links out of a source
warning: extends ~/bad/team-all: ignored hooks, fleet, hub, report, bins; only the root manifest can run commands, name machines or say what to install
warning: extends ~/bad/team-all: ignored source "b"; only the root manifest can name a folder on this machine (path)
warning: extends ~/bad/team-all: ignored source "c"; only the root manifest can name a folder on this machine (local)
```

## Next

- [Write the manifest](/guide/manifest), source precedence and `add` / `remove`.
- [Manifest and config fields](/reference/schema), every field of `extends`.
