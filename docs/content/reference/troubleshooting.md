---
title: Troubleshooting
description: Causes and fixes for five fleetrc warnings and errors that do not print their own fix during init, sync, or remove.
navigation.order: 5
icon: i-lucide-wrench
---

## `fleetrc: no source or linked skill named "nuxt"`

`fleetrc remove` knows only sources from the last sync. After `fleetrc add`, the edit sits uncommitted in your working clone.

Commit and push the clone, run `fleetrc sync`, then run `fleetrc remove nuxt`.

## `warning: ~/.claude/skills/notes stays: no source provides it and there is no adopt source`

`fleetrc init` moves hand-made skills that no source provides only into a source marked `"adopt": true`. Without one, those skills stay untouched.

Run `fleetrc adopt ~/.claude/skills/notes` to move the folder into the source marked `"adopt": true`, or into the first `git` source with `path` when none is marked. A `local` source takes it only when marked; if the manifest has neither, add one first or `fleetrc adopt` fails. Add `"adopt": true` to a `local` source or a `git` source with `path` so `fleetrc init` moves such folders itself on the next machine or the next `init`.

## `shadowed: nuxt from nuxt (mine wins)`

Two sources provide the same skill name. The earlier source in your manifest or `extends` order wins, and the later copy is skipped.

Reorder `sources`, exclude the skill from the winner, or leave it if intended.

## `error: hook fail exited with 3`

A root manifest `hooks` command exited nonzero after matching files changed. Linked skills stay updated, while `sync` exits `1`.

Read the output in `fleetrc status` (last five lines) or `last-run.json`, fix the command, and run `fleetrc sync`.

## `error: acme-skills: fetch failed`

The source could not be reached (offline, host failure, or missing credentials). The last good copy stays linked and `sync` exits `1`.

Check network, `NPM_TOKEN`, or git auth with `fleetrc doctor`, or run `fleetrc sync --offline`.
