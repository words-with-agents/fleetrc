# fleetrc

fleetrc keeps the same agent skills, instruction files, subagents, commands, MCP servers and agent hooks on every machine, synced when an agent session starts or on a timer. This repository holds the manifest format (`src/manifest/`, `schema.json`), `config.json`, the CLI (`src/cli.ts`, `src/cli/`), the session hook (`src/hook.ts`, `src/agenthooks.ts`), `init` (`src/init/`), the timer (`src/timer.ts`), `fleet` (`src/fleet.ts`, `src/fleet-script.ts`, `src/fleet-report.ts`) and `doctor` (`src/doctor.ts`). The sync engine, file I/O and the vendored `skills` package live in [skillrc](https://github.com/words-with-agents/skillrc) (`skillrc/io`, `skillrc/definitions`, `skillrc/sync`), and ssh hosts, `exec` and the state folders in [fleethosts](https://github.com/words-with-agents/fleethosts) (`fleethosts`, `fleethosts/exec`, `fleethosts/places`). Both are bundled into `dist/` at build time. An engine change lands in that repository first, then here by updating the dependency. `docs/` is the docs site at fleetrc.wordswithagents.com, a Nuxt app (`fleetrc-docs`) on ViteHub Docs with its pages in `docs/content/`; `docs/agent-setup.md`, the guide agents follow from the README's prompt, stays at that path.

## Rules

- The session hook (`src/hook.ts`, reached through `entry.ts` and `run` in `index.ts`) loads only small modules, makes no network call and always exits 0. It prints nothing. Anything that syncs is imported with `import()` once a sync starts.
- On Linux the launcher (`idleHook` in `selfinstall.ts`) ends a hook with nothing to do before node starts. It skips only what `runHook` would skip, and hands anything unclear to node. Change the stamps in both, in the same commit.
- `src/entry.ts` stays readable by old Node: no top-level await, and its version check matches `engines.node` in `package.json`.
- Only the root manifest runs commands, names machines or names local folders. `loadManifest` drops an extended manifest's `hooks`, `report`, `fleet` and `hub`, its sources' `ROOT_ONLY_SOURCE_KEYS`, and its `path` and `local` sources. A new field that runs code or reads files on the machine joins that list.
- A user's own skill folders are moved, never deleted. `init` adopts a hand-made skill into the working clone or moves it to the backup folder, replaces a link only when the manifest provides that skill, and leaves anything else with a warning. Each migration shows in `init --dry-run`.
- `config.json` is written through `writeConfig` and `updateConfig` in `manifest/config.ts`; `updateConfig` never creates one. The manifest is changed through `editManifest`, which validates with `parseManifest` before it writes and edits the file's text in place, writing the whole file only when the text edit can't follow the change.
- The parser enforces the manifest and `schema.json` documents it; `test/schema.test.ts` holds them together. Change both.
- One timer, `fleetrc-sync`, through `@vite-hub/schedule/os`: a systemd user timer on Linux, launchd on macOS, Task Scheduler on Windows. Windows links skills with junctions, or copies with `--copy`.
- `docs/` is a separate Nuxt app with its own style, on Node 24. The root lint and format skip it; CI checks it with `pnpm --filter fleetrc-docs check:doctor`. Its pages describe the current CLI and `schema.json`. `docs/STRUCTURE.md` lists every docs page with its kind, its word budget and what it holds. Read it before you add or move a page, and keep a fact on the one page that holds it.
- A disabled Codex hook stays byte for byte as written (`DISABLED_POSIX`, `DISABLED_WINDOWS` in `agenthooks.ts`): Codex trusts a hook by its hash.

## Easy to break

- **Bumping `skillrc`.** `skillsAgentTable` in `vite.config.ts` reads the agent table of the `skills` copy skillrc vendors in `dist/vendor` and fails the build when its shape changes. `test/core-exec.ts` fakes `exec` by mocking `fleethosts/exec`, which works only while every caller imports exec from that file.
- **A static import in the hook path.** One new import in `hook.ts`, `index.ts`, `paths.ts`, `kinds.ts` or `name.ts` can pull git, npm and tar into every session start. `test/hook-weight.test.ts` lists the modules a hook may load.
- **The hook command fleetrc writes.** `OWN_COMMAND` in `agenthooks.ts` matches exactly what `shellCommand` writes. Change both in the same commit.
- **Fleet host scripts.** `fleet-script.ts` builds POSIX sh strings that run on the remote host over ssh, with escaping for both TypeScript and sh. Read the produced string, not the template.
- **Doctor and the CLI.** `doctor.ts` reports from the same helpers the CLI acts on (`manifestSpec` in `run-sync.ts`, hook detection in `agenthooks.ts`, timer state in `timer.ts`). Change the policy in that helper, so `doctor` and the command agree.
- **Docs that quote the CLI.** `docs/content/reference/cli.md`, `reference/schema.md` and `reference/doctor.md` list commands, flags, fields and checks by hand. A change to `src/cli/args.ts`, `schema.json` or `doctor.ts` changes those pages in the same PR.
- **Tests run `dist/cli.mjs`** (`cli` in `test/fixture.ts`), and the OS scheduler is faked by `test/guard/scheduler-guard.mjs`. Build before testing, or the tests check the previous build.

## Quick checks

| Change                                    | Narrowest check                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------- |
| Types only                                | `pnpm typecheck`                                                          |
| Formatting or lint                        | `pnpm check`                                                              |
| One area of `src/`                        | `pnpm build && pnpm test test/<area>.test.ts`                             |
| Imports in the hook path                  | `pnpm build && pnpm test test/hook-weight.test.ts`                        |
| Session hooks (`agenthooks.ts`)           | `pnpm build && pnpm test test/hooks.test.ts test/agenthooks-sync.test.ts` |
| Manifest fields or `schema.json`          | `pnpm test test/schema.test.ts`                                           |
| Timer (`timer.ts`)                        | `pnpm build && pnpm test test/timer.test.ts`                              |
| Links, junctions or `--copy`              | `pnpm build && pnpm test test/platform.test.ts test/windows.test.ts`      |
| Fleet (`fleet*.ts`)                       | `pnpm build && pnpm test test/fleet.test.ts test/fleet-run.test.ts`       |
| `package.json` exports, files or bundling | `pnpm build` (runs publint), then `pnpm test test/pack.test.ts`           |
| Docs site (`docs/`)                       | `pnpm --filter fleetrc-docs build`, then `check:doctor`                   |
| Unused files, exports or dependencies     | `pnpm knip`                                                               |
| Before a PR                               | `pnpm ready`                                                              |

## Conventions

- Comments say why, never what.
- A `catch` that swallows an error says why in one line.
- A fallback needs a caller that produces that input.
- **No backwards compatibility.** When a format, flag, name or behaviour changes, delete the old one in the same change: no alias, fallback, migration, redirect or deprecation period, and no comment, test or doc about what it used to be. Code that reads the user's installed framework version or another tool's current format is not compatibility code.
- `src/` has no `any`; lint fails on one.
- If a change contradicts a statement in a doc, fix that statement in the same commit. Docs describe the current state.
