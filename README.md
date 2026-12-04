<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/wordmark-dark.svg" />
    <img alt="fleetrc" src=".github/assets/wordmark.svg" height="56" />
  </picture>
</h1>

[![npm version](https://comark-ui.onmax.me/badge.svg?source=npm-version&package=fleetrc&label=fleetrc&icon=npm)](https://www.npmjs.com/package/fleetrc)
[![npm downloads](https://comark-ui.onmax.me/badge.svg?source=npm-downloads&package=fleetrc&period=month&icon=npm)](https://www.npmjs.com/package/fleetrc)
[![CI](https://comark-ui.onmax.me/badge.svg?source=github-actions&repository=words-with-agents%2Ffleetrc&workflow=ci.yml&icon=github)](https://github.com/words-with-agents/fleetrc/actions/workflows/ci.yml)
[![license: MIT](https://comark-ui.onmax.me/badge.svg?label=license&value=MIT)](./LICENSE)

One config for your agent skills across Claude Code, Codex, Gemini CLI, OpenCode, Cursor and GitHub Copilot, synced by Claude Code or Codex session hooks or by a timer. It also syncs user-level instruction files, subagents, commands, MCP servers and agent hooks.

[Installation](#install) · [Manifest](#the-manifest) · [Hooks and MCP](./docs/content/guide/hooks-and-mcp.md) · [Fleet](./docs/content/guide/fleet.md) · [CLI reference](./docs/content/reference/cli.md) · [Schema reference](./docs/content/reference/schema.md) · [npm](https://www.npmjs.com/package/fleetrc)

## Set up with your agent

Paste this into Claude Code, Codex or another agent:

```md
Set up fleetrc on all my machines by following https://raw.githubusercontent.com/words-with-agents/fleetrc/main/docs/agent-setup.md. If you can't read it, stop and ask me.
```

The agent asks which machines to include, looks at what each one has, and shows you what will go into Git and what will change on each machine before it does anything.

https://github.com/user-attachments/assets/d51e096f-9e02-49c3-85d4-9986b0aa1169

## Install

Requires Node.js 22.12 or newer, plus `git` for git sources.

```sh
npx fleetrc init my-team/agents --dry-run
npx fleetrc init my-team/agents
```

`init` reads `.fleetrc/manifest.json` from that repository, copies fleetrc into its state folder, migrates the skills you already have, and installs session-start hooks in Claude Code and Codex. In Codex, open `/hooks` once to approve the hook.

## The manifest

Your config is `.fleetrc/manifest.json` in a git repository, usually the one that holds your own skills:

```json
{
  "$schema": "https://unpkg.com/fleetrc/schema.json",
  "extends": ["my-team/agents"],
  "sources": [
    { "id": "mine", "git": "me/skills", "path": "~/code/skills", "adopt": true },
    { "id": "nuxt", "git": "onmax/nuxt-skills", "include": ["nuxt", "nuxt-ui"] },
    { "id": "ag-grid", "git": "ag-grid/skills", "update": "review" }
  ],
  "fleet": ["laptop", "tag:servers"]
}
```

- **One copy per skill.** fleetrc fetches `git`, `npm`, `index` and `local` sources and links each skill into every installed agent's folder. The first source with a skill name wins.
- **Safe edits.** A skill you edit locally holds upstream changes until you run `diff` and `merge`. `"update": "review"` holds later changes until `fleetrc update`. The first successful fetch can link skills immediately, so inspect third-party sources before adding them.
- **Team configs.** `extends` inherits a team's sources but never its commands, machines or local folders.
- **Every machine.** `fleetrc fleet init <host>` sets up an SSH host or Tailscale peer, and `fleetrc fleet sync` syncs them all. Use the timer for automatic sync on machines without an active fleetrc session hook in Claude Code or Codex.

Run `fleetrc doctor --mcp` to check the tools of synced Streamable HTTP MCP servers. See [Doctor](./docs/content/reference/doctor.md) for what it checks and skips.

## Upgrading from skillfleet

Run `npx fleetrc@0.1.1 self-install` as the user who installed skillfleet on each machine that still uses it, before any newer `init` or `fleet upgrade`. Then move `.skillfleet/manifest.json` to `.fleetrc/manifest.json`, replace `github.com/onmax/skillfleet` with `github.com/onmax/fleetrc` in your tailnet policy, and rename `SKILLFLEET_HOOK` and `SKILLFLEET_CHANGED` in hook scripts to `FLEETRC_HOOK` and `FLEETRC_CHANGED`.

## Develop

Run `pnpm install` and `pnpm ready`. The sync engine comes from [skillrc](https://github.com/words-with-agents/skillrc) and the ssh hosts from [fleethosts](https://github.com/words-with-agents/fleethosts); see [AGENTS.md](./AGENTS.md).

## License

[MIT](./LICENSE)
