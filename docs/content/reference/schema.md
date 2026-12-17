---
title: Manifest and config fields
navigation.title: Manifest and config
description: Reference for every field, type, default, and limit in .fleetrc/manifest.json and ~/.config/fleetrc/config.json, plus validation errors.
navigation.order: 2
icon: i-lucide-braces
---

[`schema.json`](https://github.com/words-with-agents/fleetrc/blob/main/schema.json) documents `.fleetrc/manifest.json` and the parser enforces it ([Write the manifest](/guide/manifest)).

fleetrc validates a manifest on every read and before `add` or `remove` writes it. Unknown keys fail. Errors name the file and field on one line and exit `1`:

```json [~/bad/m-two.json]
{
  "sources": [
    {
      "git": "me/skills",
      "local": "~/skills"
    }
  ]
}
```

<!-- prettier-ignore -->
```text [Output]
fleetrc: /home/you/bad/m-two.json: sources[0] needs exactly one of git, index, npm or local
```

## Top-level fields

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `$schema` | `string` | none | `"https://unpkg.com/fleetrc/schema.json"` for editor checks. |
| `extends` | `array` | `[]` | Team manifests (strings or objects) to inherit ([Extend a team manifest](/guide/team)). |
| `agents` | `"all"` \| `string[]` | `"all"` | Installed agents or explicit ids ([Agents](/guide/agents)). |
| `sources` | `Source[]` | `[]` | Sources in precedence order; first source wins. |
| `forks` | `Record<string, Fork>` | `{}` | Forked skills by name ([Review updates](/guide/updates)). |
| `hooks` | `Hook[]` | `[]` | Post-sync commands on matching changes. Root only. |
| `fleet` | `string[]` | `[]` | SSH hosts and `tag:<name>` Tailscale tags. Root only. |
| `hub` | `string` | none | URL receiving sync report POSTs (failure warns and rewrites `last-run.json` without failing sync). Root only. |
| `report` | `{ run: string }` | none | Command getting report JSON on stdin (2-minute limit; failure warns and rewrites `last-run.json`). Root only. |
| `timer` | `Timer` | see below | Schedule for `fleetrc timer install`. |
| `bins` | `(string \| Bin)[]` | `[]` | Commands (no space or slash) checked on `PATH`. Root only. |

## `extends` object

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `manifest` | `string` | required | Manifest location (`<repo>//<file>`, repo, or path). |
| `exclude` | `string[]` | none | Skill names dropped from that manifest and what it extends. |
| `excludeSources` | `string[]` | none | Source ids dropped from that manifest. |

## Source fields

Each source sets one of `git`, `index`, `npm`, or `local`.

| Field | Type | Applies to | Description |
| --- | --- | --- | --- |
| `git` | `string` | `git` | `owner/repo`, `github:owner/repo`, or git URL (not starting with `-`). |
| `ref` | `string` | `git` | Branch, tag, or commit (not starting with `-`). |
| `path` | `string` | `git` | Working clone path on this machine, linked in place. Root only. |
| `followLinks` | `boolean` | `git` + `path` | Follow symlinks outside the clone (else skipped with a warning). Root only. |
| `npm` | `string` | `npm` | `name`, `name@version`, or `name@tag`. |
| `registry` | `URL` | `npm` | Registry URL for this package. |
| `index` | `URL` | `index` | Site serving `/.well-known/agent-skills/index.json` (v0.2.0) or `/.well-known/skills/index.json` (v0.1). |
| `local` | `string` | `local` | Local folder linked in place. Root only. |
| `adopt` | `boolean` | `git` + `path`, `local` | Destination for hand-made skills (`only applies to git sources with a path, and local sources`). |

Every source also takes the fields below. An `index` source takes only `id`, `include`, `exclude`, and `update`.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` | repo/folder name, npm name without `@` (`/` as `-`), or index host label (fallback `source`/`index`) | `[A-Za-z0-9][A-Za-z0-9._-]*` (max 255), no Windows device names (`con`), unique ignoring case/trailing dots. |
| `skills` | `string` | discovery | Relative glob of skill folders (no leading `/` or `..`). |
| `include` | `string[]` | all | Keep only these skill names (missing names warn). |
| `exclude` | `string[]` | none | Omit these skill names. |
| `update` | `"auto"` \| `"review"` | `"auto"` | `"review"` holds later updates until `fleetrc update <source>`. |
| `instructions` | `string` \| `object` | none | Glob matching one file, or per-agent glob map. |
| `subagents` | `string` \| `object` | none | Glob (Claude Code) or per-agent glob map. |
| `commands` | `string` \| `object` | none | Glob (Claude Code) or per-agent glob map. |
| `mcp` | `string` | none | File holding `{"mcpServers": {...}}`. Root only. |
| `agentHooks` | `string` \| `object` | none | Hook file (Claude Code) or map (`claude-code`, `codex`, `grok`, `gemini-cli`, `cursor`). Root only. |

## `forks`, `hooks`, `timer`, and `bins`

| Block | Field | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `forks.<skill>` | `from` | `string` | required | Upstream repository the skill came from. |
| `forks.<skill>` | `path` | `string` | required | Skill folder inside that repository. |
| `forks.<skill>` | `upstream` | `"git"` \| `"index"` | none | `"git"` checks a standalone repo with ambiguous origin. |
| `forks.<skill>` | `base` | `string` | none | Last merged upstream commit, written by `fork` and `merge`. |
| `hooks[]` | `run` | `string` | required | Shell command (5-minute limit). Gets report JSON, `FLEETRC_HOOK`, `FLEETRC_CHANGED`. |
| `hooks[]` | `name` | `string` | `run` | Name in report and `FLEETRC_HOOK`. |
| `hooks[]` | `on` | `string[]` | `["*:**"]` | `<source id>:<glob>` patterns from source root. |
| `timer` | `cron` | `string` | `"*/30 * * * *"` | Five-field cron (minute, hour, day, month, weekday). |
| `timer` | `timeZone` | `string` | `"local"` | IANA zone (`"Europe/Madrid"`, `"UTC"`) or `"local"`. |
| `bins[]` | `name` | `string` | required | Command name (no space or slash). |
| `bins[]` | `fix` | `string` | none | Install instructions shown when missing. |

## `config.json`

`init` writes this machine's settings to `~/.config/fleetrc/config.json` (`$XDG_CONFIG_HOME/fleetrc`, or `%APPDATA%\fleetrc` on Windows).

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `manifest` | `string` | required | `<repo>//<file>`, branch URL, or absolute path. |
| `copy` | `boolean` | `false` | Copy skills instead of linking (`--copy` / `--no-copy`). |
| `timer` | `boolean` | `false` | `true` after `timer install`; `false` after `timer remove`. |
| `tailscale` | `boolean` | `false` | `true` when manifest came from tailnet policy; re-queried each sync. |
