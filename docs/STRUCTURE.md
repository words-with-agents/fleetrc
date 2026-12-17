# Structure of the docs

Each page under `docs/content/` has one job and a budget. Keep a page to both when you edit it, and add a row here before you add a page.

## The reader

A developer who runs coding agents (Claude Code, Codex and others) on a laptop and at least one more machine, or the agent that developer asked to set fleetrc up. In the first hour they want the skills they already have to appear on one machine from one manifest, and to see what `init` will change before it changes it. In the first week they add sources, MCP servers and a second machine, and they come back when a sync prints a line they do not know (`edited`, `held`, `review`, `shadowed`).

## Pages

Budget is the page's prose words, outside code blocks and tables. A quick start or a guide shows its first code within 150 words. A fact is stated on one page, and the other pages link to it. Output on a page is output of a real run.

Site total: at most 6,800 words of prose and tables. Code blocks and output are outside it. A new row or sentence takes the place of one that leaves.

The sidebar has two sections, the folders `guide/` and `reference/`, in that order. The docs layer shows the first page of a section as the section's own row: "Guide" opens `guide/index.md` and "Reference" opens `reference/cli.md`. The two start pages of `guide/` carry no group label; the others carry `navigation.group`, in this order: Guides, Concepts. A page keeps its path: the repository allows no redirect, so a moved page is a dead link for every reader who holds the old one.

| Page | Kind | Group | Title | Budget | Holds |
| --- | --- | --- | --- | --- | --- |
| `index.md` | home | | fleetrc | 80 | The hero with the setup prompt and `npx fleetrc init me/agents --dry-run`, the manifest that command reads (the same one the quick start uses), and four cards: Quick start, Write the manifest, Add MCP servers and hooks, Sync your other machines. No output block. |
| `guide/index.md` | entry | | Introduction | 150 | What fleetrc is, the six kinds it syncs, one-sentence definitions of manifest, source, sync and agent, the first command in a code block, when to use something else, and three links. |
| `guide/installation.md` | quick start | | Quick start | 300 | Node 22.12 and git, then four steps on a repository with one source and one skill: put the manifest in the repository, preview with `--dry-run`, run `init`, check with `sync` and `status`. Every line of output comes from a file the page shows. Defines session hook, launcher and `config.json` at first use. The one prompt for an agent. Ends with three links. |
| `guide/manifest.md` | guide | Guides | Write the manifest | 490 | Where the file lives and how `init` names it, one source of each kind by example, the first source wins and what `shadowed` means, your own skills in a working clone with `adopt`, instruction files, subagents and commands, `bins` with a `fix`, and changing the manifest with `add` and `remove` in the order that works. One manifest through the whole page, with no `extends`. |
| `guide/team.md` | guide | Guides | Extend a team manifest | 160 | `extends`, where an extended manifest's sources fall in the order, and one table of everything only the root manifest may set, with the warning a sync prints. Precedence itself is on `guide/manifest.md`. |
| `guide/updates.md` | guide | Guides | Review updates and keep your edits | 300 | `update: review` with `diff` and `update`, what a sync does with a skill you edited (one four-row table: upstream changed or not, edited or not), `merge` and a conflict, and `fork` to own a skill. |
| `guide/hooks-and-mcp.md` | guide | Guides | Add MCP servers and hooks | 340 | A three-row table that tells the three hooks apart (session hook, agent hook, manifest hook), then MCP servers (the `mcp` file, `${VAR}` for secrets, what each agent's config receives, `held` and `foreign` entries), agent hooks, and manifest hooks with one that runs and one that fails. |
| `guide/fleet.md` | guide | Guides | Sync your other machines | 410 | Name hosts in `fleet`, set one up, sync all, check all and what `behind` means, upgrade all, run a command on all, what a host needs, and a last section on Tailscale with no output. |
| `guide/timer.md` | guide | Guides | Sync on a timer | 160 | When a timer is the right trigger, install, the schedule keys, linger on Linux, the crontab fallback where there is no systemd, remove and what it answers on Linux and on macOS, and a three-row table of where the timer lives per system. `timer status` is a link to `reference/cli.md`. |
| `guide/sync.md` | concept | Concepts | How a sync works | 460 | The steps of one sync, what starts one (session hooks with the 15-minute rule, `hook install` and `hook remove`, the timer by link), link or copy, the state folder as a table, the lock, and what a failed source or hook leaves behind. |
| `guide/agents.md` | concept | Concepts | Agents | 130 | Which agents fleetrc knows, how it finds them, why several agents can share one skills folder, which kind each receives (one table), and the `agents` field. |
| `reference/cli.md` | reference | | Commands | 170 | The one list of commands: a table with a row for every command and every subcommand of `fleet`, `timer` and `hook`, with arguments, `--dry-run` and exit codes; a table of flags; the top-level keys of each `--json` document; environment variables. No prose per command. |
| `reference/schema.md` | reference | | Manifest and config fields | 110 | The one list of fields: the manifest (top level, a source, an `extends` object, a fork, a hook, `bins`, `timer`, `report` and `hub` with their limits) and, as a last section, the keys of `config.json` on this machine. One rule for validation messages at the top, with one captured example. |
| `reference/doctor.md` | reference | | Doctor checks | 100 | The one list of checks: the four statuses (`ok`, `warn`, `FAIL`, `skip`) and the exit code once at the top, then one row per check with what it verifies and when it appears, and the results of `--mcp` as a short table. |
| `reference/api.md` | reference | | JavaScript API | 165 | The package entries for a script: `run`, `runOnFleet` and `RunResult` from `fleetrc`, `validateManifest` and `previewManifest` from `fleetrc/manifest`, and `fleetrc/schema.json`, each function with its signature, what it throws and one captured return value. |
| `reference/troubleshooting.md` | reference | | Troubleshooting | 275 | Five literal lines that do not state their own fix, each as a heading with the cause and the fix: `no source or linked skill named` after `add`, a skill that `stays` because no source provides it, `shadowed`, `error: hook <name> exited with <n>`, and `fetch failed` on a source. |

## What the docs leave out

| Kind of fact | Why |
| --- | --- |
| A second copy of a fact | Each fact has one page and the others link to it. |
| Messages that state their own fix | The reader has the message. Troubleshooting holds the ones that do not. |
| Usage errors and validation messages | The message names the field or the argument and the rule. `reference/cli.md` and `reference/schema.md` state the form once. |
| Files inside the state folder that a user neither sets nor reads | The state folder table names the files a user opens. |
| Environment variables the code marks as for tests | Setting one changes behaviour the docs promise. |
| What `fleet` sends over `ssh` | `fleet init --dry-run` prints the command. |
| Nested shapes of `--json` documents | `reference/cli.md` lists the top-level keys; a script author prints the document to see the rest. |
| Edge conditions of a doctor check | The check's line says what it found. |
| Contributor and package facts | `README.md` and `AGENTS.md` hold them. |
