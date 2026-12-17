---
title: Agents
description: See which agents fleetrc detects, how shared skills folders avoid duplicates, what each agent receives, and how to limit targets with agents.
navigation.order: 10
navigation.group: Concepts
icon: i-lucide-bot
---

Agent ids and skills folders come from the `skills` package. An agent is installed when its folder exists in your home or via [environment variables](/reference/cli#environment-variables).

Claude Code reads `~/.claude/skills` and Antigravity keeps its own folder. Codex and other universal agents share `~/.agents/skills`. When `~/.agents/skills` is a target, fleetrc links skills there once and skips those agents' own folders.

| Kind | Agents |
| --- | --- |
| Skills | Every agent the `skills` package knows |
| Instruction files | Claude Code, Codex, Grok, Gemini CLI, OpenCode, GitHub Copilot |
| Subagents | The six above and Cursor |
| Commands | Claude Code, Gemini CLI, OpenCode |
| MCP servers | Claude Code, Codex, Grok, Gemini CLI, OpenCode, Cursor, GitHub Copilot |
| Agent hooks | Claude Code, Codex, Grok, Gemini CLI, Cursor |

Set `agents` (default `"all"`) to an array of ids to limit targets. Unknown ids fail and suggest the closest match.

```json [.fleetrc/manifest.json]
{ "agents": ["claude-code", "codex"] }
```

Run `fleetrc agents` (or `--json`), with or without a manifest, to list ids, install status, and paths.

## Related

- [Write the manifest](/guide/manifest#instructions-subagents-and-commands), globs by agent id.
- [Add MCP servers and hooks](/guide/hooks-and-mcp), MCP and agent hook destinations.
