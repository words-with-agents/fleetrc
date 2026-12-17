---
title: JavaScript API
description: Use fleetrc from Node.js scripts with run, runOnFleet, validateManifest, previewManifest, and the packaged JSON schema.
navigation.order: 4
icon: i-lucide-code
---

The `fleetrc` package exports four entries.

| Entry | Exports |
| --- | --- |
| `fleetrc` | `run`, `runOnFleet`, type `RunResult` |
| `fleetrc/manifest` | `validateManifest`, `previewManifest`, types `Manifest`, `Report`, `Source`, `PreviewOptions`, `Validation` |
| `fleetrc/schema.json` | JSON Schema for `.fleetrc/manifest.json` |
| `fleetrc/package.json` | Package metadata |

## `run`

```ts
function run(argv: readonly string[], name: string): Promise<void>
```

Runs the CLI on `argv`, printing `name` in help and error text, writing to stdout/stderr, and setting `process.exitCode`. Invalid command lines exit with `2`, so call it once per process.

```ts [run.mjs]
import { run } from "fleetrc";

const value = await run(["status"], "mytool fleet");
console.log(JSON.stringify(value), process.exitCode);
```

<!-- prettier-ignore -->
```text [Output]
manifest: my-team/agents//.fleetrc/manifest.json
last run: 2026-12-17T13:59:04.490Z
fleetrc: linked 5 skills into 2 folders and 4 files, with 2 MCP server and hook entries
syncs start from: the session hooks of Claude Code and Codex (configured; requires approval in /hooks)
undefined 0
```

## `runOnFleet`

```ts
function runOnFleet(
  argv: readonly [string, ...string[]],
  options: { timeoutMs: number },
): Promise<RunResult[] | undefined>
```

Runs `argv` over SSH on the last fetched `fleet`, skipping empty entries and this machine. Returns `undefined` without `config.json` or hosts. Throws if `config.json` or the manifest fails to read.

| Field (`RunResult`) | Type | Meaning |
| --- | --- | --- |
| `host` | `string` | Host entry reached |
| `reachable` | `boolean` | Whether SSH connected |
| `exitCode` | `number \| null` | Remote exit code |
| `stdout`, `stderr` | `string` | Captured output |
| `error` | `string?` | Set when no exit code was returned |

```ts [on-fleet.mjs]
import { runOnFleet } from "fleetrc";

const results = await runOnFleet(["node", "--version"], { timeoutMs: 30_000 });
console.log(JSON.stringify(results, null, 2));
```

```json [Output]
[
  {
    "host": "web-1",
    "reachable": true,
    "exitCode": 0,
    "stdout": "v24.21.0\n",
    "stderr": ""
  },
  {
    "host": "web-2",
    "reachable": true,
    "exitCode": 0,
    "stdout": "v24.21.0\n",
    "stderr": ""
  }
]
```

## `validateManifest`

The `fleetrc/manifest` entry reads no `config.json` or `state.json`, runs no hooks, and deletes its temporary folder.

```ts
function validateManifest(raw: unknown, options?: { base?: string }): Validation
```

Validates `raw` without throwing, returning `{ ok: true, manifest }` or `{ ok: false, error }`. Option `base` resolves relative `path` or `local` fields (default: cwd).

<!-- prettier-ignore -->
```ts [validate.mjs]
import { validateManifest } from "fleetrc/manifest";

const good = validateManifest({ agents: "all", sources: [{ id: "team", git: "my-team/agents" }] }, { base: "/home/you/mytool" });
const bad = validateManifest({ sources: [{ id: "team" }] }, { base: "/home/you/mytool" });
console.log(JSON.stringify({ good, bad }, null, 2));
```

<!-- prettier-ignore -->
```json [Output]
{
  "good": {
    "ok": true,
    "manifest": {
      "file": "/home/you/mytool/manifest.json",
      "extends": [],
      "agents": "all",
      "sources": [
        {
          "id": "team",
          "update": "auto",
          "origin": "/home/you/mytool/manifest.json",
          "kind": "git",
          "git": "my-team/agents"
        }
      ],
      "forks": {},
      "hooks": [],
      "fleet": [],
      "timer": {
        "cron": "*/30 * * * *"
      },
      "bins": []
    }
  },
  "bad": {
    "ok": false,
    "error": "/home/you/mytool/manifest.json: sources[0] needs exactly one of git, index, npm or local"
  }
}
```

## `previewManifest`

```ts
function previewManifest(raw: unknown, options?: PreviewOptions): Promise<Report>
```

Returns a fresh dry-run report and throws on invalid manifests. Extended manifests keep root-only rules. Check `report.errors` and `report.previewLimitations`.

| Option (`PreviewOptions`) | Type | Default | Meaning |
| --- | --- | --- | --- |
| `base` | `string` | cwd | Resolves relative `path` or `local` |
| `offline` | `boolean` | `false` | Skips remote fetches (no cached copies exist) |

<!-- prettier-ignore -->
```ts [preview.mjs]
import { previewManifest } from "fleetrc/manifest";

const report = await previewManifest({ sources: [{ id: "nuxt", git: "onmax/nuxt-skills", include: ["nuxt"] }] }, { base: "/home/you/mytool", offline: false });
console.log(JSON.stringify(report, null, 2));
```

```json [Output]
{
  "version": 1,
  "host": "laptop",
  "program": {
    "name": "fleetrc",
    "version": "0.2.0"
  },
  "manifest": "/home/you/mytool/manifest.json",
  "startedAt": "2026-12-17T13:59:57.134Z",
  "finishedAt": "2026-12-17T13:59:57.304Z",
  "dryRun": true,
  "offline": false,
  "ok": true,
  "previewLimitations": [],
  "sources": [
    {
      "id": "nuxt",
      "kind": "git",
      "status": "installed",
      "changed": [
        "skills/nuxt/SKILL.md"
      ],
      "pending": [],
      "edited": [],
      "added": [
        "nuxt"
      ],
      "updated": [],
      "removed": [],
      "warnings": [],
      "to": "48e8f7a822e0b06de6b2e080f8ea76ea1c18e6c0"
    }
  ],
  "skills": {
    "total": 1,
    "names": [
      "nuxt"
    ],
    "added": [],
    "removed": [
      "changelog",
      "code-review",
      "nuxt-ui",
      "release-notes"
    ],
    "updated": []
  },
  "files": {
    "total": 0,
    "links": [],
    "added": [],
    "updated": [],
    "removed": [],
    "replaced": [],
    "adopted": [],
    "foreign": []
  },
  "entries": {
    "total": 0,
    "added": [],
    "updated": [],
    "removed": [],
    "adopted": [],
    "held": [],
    "foreign": [],
    "review": [],
    "skipped": []
  },
  "shadowed": [],
  "renamed": [],
  "edited": [],
  "held": [],
  "pending": [],
  "targets": [
    {
      "dir": "/home/you/.agents/skills",
      "created": [],
      "replaced": [
        "nuxt"
      ],
      "removed": [
        "code-review",
        "release-notes",
        "nuxt-ui",
        "changelog"
      ],
      "foreign": [],
      "warnings": [],
      "errors": []
    },
    {
      "dir": "/home/you/.claude/skills",
      "created": [],
      "replaced": [
        "nuxt"
      ],
      "removed": [
        "code-review",
        "release-notes",
        "nuxt-ui",
        "changelog"
      ],
      "foreign": [],
      "warnings": [],
      "errors": []
    }
  ],
  "hooks": [],
  "warnings": [],
  "errors": []
}
```

## `fleetrc/schema.json`

```ts
import schema from "fleetrc/schema.json" with { type: "json" };
```
