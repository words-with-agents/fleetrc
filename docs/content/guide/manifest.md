---
title: Write the manifest
description: Write .fleetrc/manifest.json with git, npm, index, and local sources, adopt existing skills, link files, and edit sources.
navigation.order: 3
navigation.group: Guides
icon: i-lucide-file-json
---

The manifest is `.fleetrc/manifest.json`, usually inside the repository holding your skills. Init saves its location in `config.json`.

## Where it lives

| You pass to `init` | fleetrc reads |
| --- | --- |
| `me/skills`, `github:me/skills`, `gitlab:group/repo` | `.fleetrc/manifest.json` in that repository |
| `https://host/team/agents.git`, `git@host:team/agents.git` | `.fleetrc/manifest.json` in any `.git` URL |
| `github:my-team/agents//team.json` | The file after `//` in that repository |
| `https://github.com/me/skills/blob/dev/team.json` | That file on branch `dev` (saved with its branch) |
| `https://github.com/me/skills/tree/dev/teams/web` | `teams/web/.fleetrc/manifest.json` on branch `dev` |
| `./manifest.json`, `~/agents` | A local file, or a folder's `.fleetrc/manifest.json` |

A local path wins over a repository of the same shape. Without `.fleetrc/manifest.json`, `init` asks for `<repo>//<file>` for a repository or `<path>/<file>` for a folder. Folder manifests show `manifest: /home/you/agents` in `status` and cannot be read by other machines (`fleet init` requires a repository).

## Sources and precedence

Each source sets one of `git`, `npm`, `index`, or `local` ([Manifest and config fields](/reference/schema)). Add `$schema` for editor checks.

```json [.fleetrc/manifest.json]
{
  "$schema": "https://unpkg.com/fleetrc/schema.json",
  "sources": [
    { "id": "mine", "git": "me/skills", "path": "~/code/skills", "skills": "skills/*", "adopt": true },
    { "id": "nuxt", "git": "onmax/nuxt-skills", "include": ["nuxt", "nuxt-ui"] },
    { "npm": "@acme/skills@2", "skills": "skills/*" },
    { "index": "https://acme.dev" },
    { "id": "scratch", "local": "~/scratch/skills" }
  ]
}
```

Without `skills`, fleetrc discovers skills like the `skills` package. Missing `include` names warn rather than fail. When two sources share a skill name, the first wins. Later copies are **`shadowed`**, skipped as `shadowed: nuxt from nuxt (mine wins)`.

## Working clones and adopt

A `git` source with `path` is a **`working clone`** you edit whose skills link in place. Sync clones it when missing, fast-forwards it, and holds it back on unpushed commits or conflicting edits. A commit `ref` pins it.

Setting **`adopt`** (`"adopt": true`) on a working clone or `local` source marks where hand-made skills move. Without one, `init` leaves hand-made skills that no source provides in place with a warning. Otherwise, `fleetrc adopt` and `fleetrc fork` use the first `git` source with `path`; a `local` source takes skills only when marked.

Start with `me/skills` in `~/code/skills` (`standup`), `~/.claude/skills/notes`, and `~/drafts/retro`.

```json [~/code/skills/.fleetrc/manifest.json]
{
  "$schema": "https://unpkg.com/fleetrc/schema.json",
  "sources": [
    { "id": "mine", "git": "me/skills", "path": "~/code/skills", "skills": "skills/*", "adopt": true }
  ]
}
```

```sh
npx fleetrc init me/skills; ls -A ~/.claude/skills ~/code/skills/skills
```

<!-- prettier-ignore -->
```text [Output]
fleetrc init: manifest me/skills//.fleetrc/manifest.json
  adopt ~/.claude/skills/notes into ~/code/skills/skills/notes
  link 1 skills into 2 agent folders: ~/.agents/skills, ~/.claude/skills
  skill names: 1 before, 2 after; none lost
  names after: notes, standup
  adopted ~/.claude/skills/notes into ~/code/skills/skills/notes; commit it there
fleetrc: linked 2 skills into 2 folders
  + added: notes, standup
  ~/.agents/skills: 2 new
  ~/.claude/skills: 2 new
`fleetrc` runs ~/.local/state/fleetrc/bin/fleetrc, through ~/.local/bin/fleetrc
Claude Code: added fleetrc's hook to ~/.claude/settings.json, run when a session starts
Codex: added fleetrc's hook to ~/.codex/hooks.json, run when a session starts; Codex asks you to trust a new hook: open /hooks in Codex and approve it
/home/you/.claude/skills:
.fleetrc-manifest.json
notes
standup

/home/you/code/skills/skills:
notes
standup
```

## Edit with add, adopt, and remove

Both `add` and `remove` validate edits and keep formatting. Local manifests sync immediately. For a manifest in a repository, they edit the file in your working clone. Without a working clone they change nothing, print the edit to make by hand, and exit `1`, because the manifest on this machine is only a copy of the repository.

```sh
fleetrc add onmax/nuxt-skills --id nuxt --include nuxt
```

<!-- prettier-ignore -->
```text [Output]
add nuxt in ~/code/skills/.fleetrc/manifest.json; commit and push it, and the next sync uses it
```

```sh
cat ~/code/skills/.fleetrc/manifest.json; git -C ~/code/skills status --short
```

<!-- prettier-ignore -->
```text [Output]
{
  "$schema": "https://unpkg.com/fleetrc/schema.json",
  "sources": [
    { "id": "mine", "git": "me/skills", "path": "~/code/skills", "skills": "skills/*", "adopt": true },
    { "id": "nuxt", "git": "onmax/nuxt-skills", "include": ["nuxt"] }
  ]
}
 M .fleetrc/manifest.json
?? skills/notes/
```

Commit, push, and sync before running `remove` on a new source, or it exits `1` ([Troubleshooting](/reference/troubleshooting)). Stage adopted folders with `git add` because `git commit -am` skips untracked files.

```sh
git -C ~/code/skills commit -qam 'add nuxt' && git -C ~/code/skills push -q && fleetrc sync
```

```text [Output]
fleetrc: linked 3 skills into 2 folders
  + added: nuxt
  ~/.agents/skills: 1 new
  ~/.claude/skills: 1 new
```

Adopt a draft folder, or remove a source (a skill name adds it to `exclude`).

```sh
fleetrc adopt ~/drafts/retro; ls -A ~/drafts ~/code/skills/skills
```

```text [Output]
moved retro to ~/code/skills/skills/retro; commit it there
fleetrc: linked 4 skills into 2 folders
  + added: retro
  ~/.agents/skills: 1 new
  ~/.claude/skills: 1 new
/home/you/code/skills/skills:
notes
retro
standup

/home/you/drafts:
```

```sh
fleetrc remove nuxt
```

<!-- prettier-ignore -->
```text [Output]
remove source nuxt in ~/code/skills/.fleetrc/manifest.json; commit and push it, and the next sync uses it
```

## Instructions, subagents, and commands

Sources can set `instructions`, `subagents`, and `commands` as a glob or agent-id map. Files link without conversion ([Agents](/guide/agents)).

- An `instructions` string goes to every agent with an instruction file (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, or `copilot-instructions.md`) and must match one file.
- A `subagents` or `commands` string goes to Claude Code only.

## Check commands in bins

**`bins`** lists commands your instructions tell agents to run, as a name or `{ "name", "fix" }`. Every sync, timer run, and dry run warns and exits `0` when one is missing from `PATH` or is a dangling link. Running `fleetrc doctor` fails its `bins` check and exits `1`.

```json [.fleetrc/manifest.json]
{
  "sources": [
    { "id": "team", "git": "my-team/with-bins", "skills": "skills/*" }
  ],
  "bins": ["git", { "name": "fj", "fix": "run `npm i -g fleetjobs`" }]
}
```

After `init my-team/with-bins`, a dry run warns when `fj` is not on `PATH`.

```sh
fleetrc sync --dry-run
```

<!-- prettier-ignore -->
```text [Output]
fleetrc: would link 2 skills into 2 folders
  warning: `fj` is not on PATH, and the synced instructions tell agents to run it; run `npm i -g fleetjobs`
```

## Next

- [Extend a team manifest](/guide/team), inherit shared sources.
- [Review updates and keep your edits](/guide/updates), review updates and forks.
- [Manifest and config fields](/reference/schema), every field and default.
