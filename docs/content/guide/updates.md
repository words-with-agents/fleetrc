---
title: Review updates and keep your edits
navigation.title: Review updates
description: Hold third-party skill updates for review, keep local edits safe across syncs, resolve merge conflicts, and fork a skill into your repository.
navigation.order: 5
navigation.group: Guides
icon: i-lucide-git-merge
---

Use **review** mode to inspect upstream changes first, keep **edited** skills safe across syncs, or **fork** a skill into your repository.

## Review updates

Set `"update": "review"` (or `add --review`). The first fetch links skills immediately, so inspect third-party sources first. Later syncs hold changes.

```json [.fleetrc/manifest.json]
{
  "sources": [
    { "id": "team", "git": "my-team/reviewed", "skills": "skills/*", "update": "review" }
  ]
}
```

After `init my-team/reviewed` and a new commit, `sync` holds the update.

```sh
fleetrc sync
```

<!-- prettier-ignore -->
```text [Output]
fleetrc: linked 2 skills into 2 folders
  review team: updates for changelog, code-review; see `fleetrc diff <skill>`, apply with `fleetrc update team`
```

Run `fleetrc diff` with no name to print every held change (`no updates are waiting for review` when empty). Pass a name to limit it to one skill, then run `fleetrc update team`.

```sh
fleetrc diff code-review
```

```text [Output]
diff --git local/code-review/SKILL.md upstream/code-review/SKILL.md
index 174cc24..da8e790 100644
--- local/code-review/SKILL.md
+++ upstream/code-review/SKILL.md
@@ -2,4 +2,4 @@
 name: code-review
 description: Review a diff before it merges
 ---
-code-review body
+Read the diff twice. Name the file and the line of each problem.
```

```sh
fleetrc update team
```

```text [Output]
fleetrc: linked 3 skills into 2 folders
  + added: changelog
  ~ updated: code-review
  ~/.agents/skills: 1 new
  ~/.claude/skills: 1 new
```

## Local edits and merge

A **vendored** skill is one fleetrc fetched into `store/<id>/` (from an `npm` or `index` source, or a `git` source without `path`). The agent folder links to its `live` copy and `base` keeps the version that was installed, so an edit in `live` is a local edit. In `--copy` mode, edits in the agent folder count too.

| Local copy | Upstream | What `sync` does |
| --- | --- | --- |
| Unedited | Unchanged | Leaves the skill as it is. |
| Unedited | Changed | Updates the skill (or holds it in `review` mode). |
| Edited | Unchanged | Keeps your edits and prints `edited <skill> (<source>)`. |
| Edited | Changed | Keeps your edits, holds the update, and suggests `diff` or `merge`. |

Run `fleetrc diff <skill>` (`no differences` when clean), preview with `merge --dry-run` (exits `0`), or merge.

```sh
fleetrc diff code-review
fleetrc merge code-review
```

On overlapping changes, `merge` writes conflict markers and exits `1`.

```md [~/.claude/skills/code-review/SKILL.md]
---
name: code-review
description: Review a diff before it merges
---
<<<<<<< local
code-review body
My own line.
=======
Read the diff twice. Name the file and the line of each problem.
>>>>>>> upstream
```

Resolve the markers and run `merge` again. Until then the skill stays held, and `status` and `doctor` list it.

## Fork a skill

A **fork** copies a vendored `git` skill into your adopt source (or first `git` source with `path`; [Write the manifest](/guide/manifest)). It records `forks.<skill>`. Only sources in the root manifest get an `exclude` entry.

This continues [Write the manifest](/guide/manifest#edit-with-add-adopt-and-remove) after `fleetrc adopt` and before `fleetrc remove nuxt`: `~/code/skills` is the working clone and `nuxt` is synced.

```sh
fleetrc fork nuxt --dry-run
```

<!-- prettier-ignore -->
```text [Output]
would copy ~/.local/state/fleetrc/store/nuxt/live/nuxt to ~/code/skills/skills/nuxt, record the fork in ~/code/skills/.fleetrc/manifest.json, and remove fleetrc's copy
```

```sh
fleetrc fork nuxt; cat ~/code/skills/.fleetrc/manifest.json; git -C ~/code/skills status --short
```

<!-- prettier-ignore -->
```text [Output]
forked into ~/code/skills/skills/nuxt; commit it there, then commit and push ~/code/skills/.fleetrc/manifest.json
{
  "$schema": "https://unpkg.com/fleetrc/schema.json",
  "sources": [
    { "id": "mine", "git": "me/skills", "path": "~/code/skills", "skills": "skills/*", "adopt": true },
    { "id": "nuxt", "git": "onmax/nuxt-skills", "include": ["nuxt"], "exclude": ["nuxt"] }
  ],
  "forks": {
    "nuxt": {
      "from": "onmax/nuxt-skills",
      "path": "skills/nuxt",
      "base": "48e8f7a822e0b06de6b2e080f8ea76ea1c18e6c0",
      "upstream": "git"
    }
  }
}
 M .fleetrc/manifest.json
?? skills/notes/
?? skills/nuxt/
?? skills/retro/
```

Later syncs report upstream fork changes. Running `diff` and `merge` compares against `from` at `base`, and `merge` updates `base`.

## Next

- [Write the manifest](/guide/manifest), working clones and `adopt`.
- [How a sync works](/guide/sync), `live`, `base`, and `upstream`.
- [Commands](/reference/cli), `diff`, `merge`, `update`, and `fork`.
