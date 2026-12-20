---
title: Doctor checks
description: Every check fleetrc doctor runs on this machine, what ok, warn, FAIL, and skip mean, and what doctor --mcp tests and skips.
navigation.order: 3
icon: i-lucide-stethoscope
---

`fleetrc doctor` checks this machine (`--manifest <m>` checks another manifest offline from its fetched copy). It exits `0` unless any check prints `FAIL` (`1`).

| Status | Meaning | Exit |
| --- | --- | --- |
| `ok` | Check passed. | `0` |
| `warn` | Worth fixing; nothing is broken. | `0` |
| `FAIL` | Stops syncs or hides skills. | `1` |
| `skip` | Check could not run for this entry. | `0` |

```sh
fleetrc doctor
```

<!-- prettier-ignore -->
```text [Output]
ok   node: ~/.local/state/fleetrc/bin/fleetrc runs /usr/local/bin/node
ok   git: git version 2.53.0
ok   sync trigger: the session hooks of Claude Code and Codex (configured; requires approval in /hooks)
warn session hooks: Claude Code's has not run yet, so no sync started from it; Codex's has not run yet, so no sync started from it; the likely cause is a hook not yet approved: open /hooks in Codex and approve fleetrc's
ok   last sync: ran 2026-12-17T13:58:56.528Z, no warnings
ok   manifest: my-team/agents//.fleetrc/manifest.json, 2 sources
ok   git auth team: https://github.com/my-team/agents.git
ok   git auth nuxt: https://github.com/onmax/nuxt-skills.git
ok   duplicate skills: no skill is in two folders one agent reads
ok   file links: 4 files linked as the last sync left them
ok   merge conflicts: no skill has unresolved merge conflicts
ok   agents agree: 2 agent folders show the same skills
```

## Checks

| Check | When it runs | What it verifies | Fix |
| --- | --- | --- | --- |
| `node` | Always | `FAIL` if the launcher's Node.js or installed copy is gone. | `npx fleetrc@latest self-install` |
| `git` | Always | `FAIL` if `git` is not on `PATH`. | Install git. |
| `sync trigger` | Always | `warn` if nothing starts syncs or the sole Codex trigger has not run in 24 hours. `FAIL` if installed hooks lack a launcher. | `hook install`, `timer install`, or `self-install`. |
| `session hooks` | With session hooks | `warn` if the last run is missing, a day old or in the future, or the last 20 runs have median > 1 s or slowest > 5 s. | Check the clock or load, open a session, or approve Codex in `/hooks`. |
| `timer` | `config.json` has `timer: true` | `FAIL` if OS has none, wrong state folder, unreadable status, missing launcher/`node`, or failed last run. | `fleetrc timer install`, or read the log named. |
| `systemd linger` | Linux with timer | `FAIL` when linger is off. | `loginctl enable-linger <user>` |
| `launchd PATH` | macOS with timer | `FAIL` when launchd's `PATH` lacks `git`. | Add git's folder to launchd's `PATH`. |
| `last sync` | Always | `warn` on warnings (first 5 distinct); `FAIL` on error; `skip` without a usable report. | Fix the warning, then `fleetrc sync`. |
| `manifest` | Always | `FAIL` if missing or invalid; stops later checks. | `fleetrc init <manifest>`, or fix error. |
| `timer time zone` | macOS/Windows with timer and `timer.timeZone` | `warn` when `timer.timeZone` differs from machine's zone. | `fleetrc timer install`, or drop `timer.timeZone`. |
| `timer schedule` | With timer | `warn` when manifest `timer` differs from installed timer. | `fleetrc timer install` |
| `bins` | Manifest has `bins` | `FAIL` when a command is missing from `PATH` or is a dangling link. | Run the entry's `fix` or install it. |
| `git auth <id>` | Per git source | `FAIL` when `git ls-remote` cannot reach the repository. | Fix URL, credentials, or SSH key. |
| `duplicate skills` | Always | `FAIL` when Codex reads a skill from both `~/.agents/skills` and `~/.codex/skills`. | `fleetrc init` empties the second. |
| `file links` | When sync linked files | `FAIL` when a linked instruction file, subagent, or command is gone or changed. | `fleetrc sync` |
| `Claude Code hooks` | Plugin exists | `FAIL` if `claude plugin list` omits `fleetrc@skills-dir`; `warn` if `claude` missing or fails. | Check plugin settings and restart Claude Code. |
| `Grok hooks` | With Grok hooks | `warn` when `~/.claude/settings.json` also runs a hook given to Grok. | Remove it from one of the two. |
| `merge conflicts` | Always | `FAIL` when a skill has unresolved conflict markers. | Resolve markers, then `fleetrc merge <skill>`. |
| `agents agree` | Always | `FAIL` when agent folders point a skill to different copies or a broken link. | `fleetrc init` |

## MCP checks (`--mcp`)

Without `--mcp`, doctor probes no MCP server. Passing `--mcp` lists tools on synced Streamable HTTP servers without calling them. Local stdio servers are skipped, and compatibility checks run only for agents `is-mcp-ok` supports.

| Result | Status | When |
| --- | --- | --- |
| `<n> tools, no findings` | `ok` | Server initialized and passed checks. |
| `asks for sign-in (HTTP <n>), so its tools were not checked` | `warn` | Server returned HTTP `401` or `403`. |
| `URL has a variable; not checked` | `skip` | Server URL contains an environment variable. |
| `legacy SSE (<agents>) not checked` | `skip` | Legacy SSE config, or Cursor/SSE-only endpoint that tried Streamable HTTP, returned `400`/`404`/`405`, and answered SSE handshake. |
| Probe or compatibility error | `FAIL` | Connection failed or `is-mcp-ok` reported an error. |

With `--json`, a warning sets `warn: true` alongside `ok: true` (`session hooks` and `Grok hooks` always carry the key and set `warn: false` when passing). Any `"ok": false` exits `1`.
