---
title: Add MCP servers and hooks
navigation.title: MCP servers and hooks
description: Sync MCP servers with environment-variable secrets, distribute agent hook files, and run post-sync manifest hooks from your root manifest.
navigation.order: 6
navigation.group: Guides
icon: i-lucide-plug
---

Only the root manifest sets `mcp`, `agentHooks`, and `hooks` ([Extend a team manifest](/guide/team)).

| Kind | Set up with | What it does |
| --- | --- | --- |
| [Session hook](/guide/sync#session-hooks) | `fleetrc hook install` | Starts a background sync when a Claude Code or Codex session opens. |
| [Agent hook](#agent-hooks) | `sources[].agentHooks` | Syncs hook definition files into each agent in its own format. |
| [Manifest hook](#manifest-hooks) | Root `hooks` | Runs a shell command after a sync that changed matching files. |

## MCP servers

Set `sources[].mcp` to a file in Claude Code's `mcpServers` format. Sync writes each server into selected agents and removes dropped ones.

```json [mcp.json]
{
  "mcpServers": {
    "docs": {
      "type": "http",
      "url": "https://mcp.example.com/mcp"
    },
    "search": {
      "command": "npx",
      "args": ["-y", "search-mcp"],
      "env": { "SEARCH_TOKEN": "${SEARCH_TOKEN}" }
    }
  }
}
```

```json [.fleetrc/manifest.json]
{
  "sources": [{ "id": "team", "git": "my-team/agents", "mcp": "mcp.json" }]
}
```

fleetrc writes `docs` into Claude Code and Codex like this.

```json [~/.claude.json]
{
  "mcpServers": {
    "docs": {
      "type": "http",
      "url": "https://mcp.example.com/mcp"
    }
  }
}
```

```toml [~/.codex/config.toml]
[mcp_servers.docs]
url = "https://mcp.example.com/mcp"
```

Servers are local (`command`, `args`, `env`, `cwd`) or remote (`url`, `headers`, `type` of `http` or `sse`). Set `"agents"` on a server to limit it ([Agents](/guide/agents)).

Write secrets as `${VAR}` and set `VAR` where agents start. References translate per agent (`${env:VAR}` for Cursor, `{env:VAR}` for OpenCode). A literal in a header or an `env` key holding `TOKEN`, `KEY`, `SECRET`, `PASSWORD`, or `AUTH` is refused with a warning: that server stays as last synced, and the others sync. Unsupported servers skip with a reason. Codex takes variables only as whole values, so `"Authorization": "Bearer ${SEARCH_TOKEN}"` works while `"--token=${TOKEN}"` fails.

An entry you edit by hand is **held**: sync leaves it as it is until you delete it from the agent's config, and `fleetrc diff mcp/claude-code/docs` shows the difference. A server of the same name that fleetrc did not write is **foreign**, and sync leaves it as it is.

## Agent hooks

An **agent hook** (`sources[].agentHooks`) syncs hook files in each agent's format without translation. A string targets Claude Code; an object maps agent ids ([Agents](/guide/agents)).

```json [.fleetrc/manifest.json]
{
  "sources": [
    {
      "id": "personal",
      "git": "me/agent-config",
      "agentHooks": { "claude-code": "hooks/claude.json", "codex": "hooks/codex.json" }
    }
  ]
}
```

Claude Code uses a plugin at `~/.claude/skills/fleetrc` (refusing a skill named `fleetrc`). Codex and Cursor use `hooks.json`, Grok `~/.grok/hooks`, and Gemini CLI `settings.json`, beside your own. Hand-edited entries stay held. Codex waits for `/hooks` approval (`review:`).

## Manifest hooks

A **manifest hook** runs a root `hooks` command when matching files change ([Manifest and config fields](/reference/schema) lists its fields, variables, and 5-minute limit). Text reports show the last five output lines, and a nonzero exit fails the sync.

After `init my-team/hooked`, a second commit adds `hooks` and updates skills.

```json [.fleetrc/manifest.json]
{
  "sources": [{ "id": "team", "git": "my-team/hooked", "skills": "skills/*" }],
  "hooks": [
    { "name": "say", "run": "echo \"$FLEETRC_HOOK saw: $FLEETRC_CHANGED\"" },
    { "name": "fail", "run": "exit 3" }
  ]
}
```

```sh
fleetrc sync; echo "exit code of sync: $?"
```

```text [Output]
fleetrc: linked 3 skills into 2 folders
  + added: changelog
  ~ updated: code-review
  team: eb7ed1f -> e7012c9
  ~/.agents/skills: 1 new
  ~/.claude/skills: 1 new
  hook say: ran
    say saw: team:skills/changelog/SKILL.md
    team:skills/code-review/SKILL.md
  hook fail: failed (exit 3)
  error: hook fail exited with 3
exit code of sync: 1
```

## Next

- [How a sync works](/guide/sync#session-hooks), session hooks.
- [Extend a team manifest](/guide/team), root-only rules.
- [Manifest and config fields](/reference/schema), hook and MCP fields.
