import { existsSync, lstatSync, mkdirSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from "node:path";
import { cloneAt, confine, isFileKind, type SourceResult } from "skillrc/sync";
import {
  errorMessage,
  inside,
  isRecord,
  lstat,
  moveDir,
  nameKey,
  removeLink,
  UserError,
  tildify,
} from "skillrc/io";
import { GitError } from "fleethosts/exec";
import { writeConfig } from "../manifest/config.ts";
import { editManifest, loadManifest } from "../manifest/load.ts";
import { paths, places } from "../paths.ts";
import { syncManifest } from "../run-sync.ts";
import {
  ADOPTED_ELSEWHERE,
  type InitPlan,
  type Migration,
  backupPath,
  treeSignature,
} from "./plan.ts";

/**
 * Makes the clone a plan adopts skills into. When git can't, the plan adopts nothing: the hand-made
 * skills stay where they are, in every agent folder that shows them, and the line says why.
 */
export async function cloneBeforeAdopt(plan: InitPlan): Promise<string[]> {
  const clone = plan.migrations.find(
    (migration): migration is Extract<Migration, { kind: "clone" }> => migration.kind === "clone",
  );
  if (!clone) return [];
  try {
    if (existsSync(clone.path)) throw new Error(`${clone.path} exists and is not a git repository`);
    await cloneAt(clone, clone.path);
    // An occupied folder is only a replacement if source discovery actually provides its name.
    const loaded = await loadManifest(plan.manifestFile, { offline: true });
    const report = await syncManifest({
      loaded,
      dryRun: true,
      offline: true,
    });
    const provided = new Set(report.skills.names);
    const blocked = new Set<string>();
    const messages: string[] = [];
    plan.migrations = plan.migrations.flatMap((migration): Migration[] => {
      if (migration.kind !== "adopt" || !lstat(migration.to)) return [migration];
      const name = basename(migration.to);
      if (provided.has(name))
        return [
          {
            kind: "backup",
            path: migration.path,
            reason: `the cloned repository provides ${name}`,
          },
        ];
      blocked.add(name);
      if (!plan.kept.includes(name)) plan.kept.push(name);
      messages.push(
        `adoption blocked: ${tildify(migration.to)} exists but no source provides ${name}; ${tildify(migration.path)} stays where it is`,
      );
      return [];
    });
    // Other agent copies were to be backed up only because this adoption would preserve the name.
    plan.migrations = plan.migrations.filter(
      (migration) =>
        !(
          migration.kind === "backup" &&
          migration.reason.includes(ADOPTED_ELSEWHERE) &&
          blocked.has(basename(migration.path))
        ),
    );
    plan.warnings.push(...messages);
    return [`cloned ${clone.git} into ${tildify(clone.path)}`, ...messages];
  } catch (error) {
    const stay = plan.migrations.flatMap((migration) =>
      migration.kind === "adopt" ? [tildify(migration.path)] : [],
    );
    plan.migrations = plan.migrations.filter(
      (migration) =>
        migration.kind !== "clone" &&
        migration.kind !== "adopt" &&
        !(migration.kind === "backup" && migration.reason.includes(ADOPTED_ELSEWHERE)),
    );
    const said = error instanceof GitError ? error.message.split("\n")[0] : errorMessage(error);
    return [
      `could not clone ${clone.source} into ${tildify(clone.path)} (${said}), so nothing is adopted: ${stay.join(", ")} stay where they are`,
    ];
  }
}

/**
 * Throws, before anything moves, when a move in the plan would fail: a folder to move that is gone,
 * or an adoption into a name that something else holds now, or that another adoption takes.
 * Moved one by one, a failure halfway would leave some skills adopted and others not.
 */
function checkMoves(migrations: readonly Migration[]) {
  const problems: string[] = [];
  const taken = new Set<string>();
  for (const migration of migrations) {
    if (migration.kind !== "adopt" && migration.kind !== "backup") continue;
    if (!lstat(migration.path)) problems.push(`${tildify(migration.path)} is gone`);
    if (migration.kind === "backup" && migration.within)
      try {
        backupPath(migration.within, migration.path);
      } catch (error) {
        if (!(error instanceof UserError)) throw error;
        problems.push(error.message);
      }
    if (migration.kind !== "adopt") continue;
    // The clone is made after the plan, so what it holds is checked again here.
    if (migration.within)
      try {
        confine(places(), migration.within, migration.to, "adopt into it");
      } catch (error) {
        if (!(error instanceof UserError)) throw error;
        problems.push(error.message);
      }
    const key = nameKey(migration.to);
    if (lstat(migration.to) || taken.has(key))
      problems.push(
        `${tildify(migration.to)} exists, so ${tildify(migration.path)} can't move there`,
      );
    taken.add(key);
  }
  if (problems.length > 0)
    throw new UserError(`init changed nothing: ${problems.join("; ")}; run \`fleetrc init\` again`);
}

function backUp(path: string, backupRoot: string): string {
  const fromHome = relative(homedir(), path);
  const to = join(
    backupRoot,
    fromHome.startsWith("..") || isAbsolute(fromHome) ? basename(path) : fromHome,
  );
  moveDir(places(), path, to);
  return `moved ${tildify(path)} to ${tildify(to)}`;
}

function directoryIdentity(stat: { dev: bigint; ino: bigint }): string | undefined {
  return stat.ino === 0n ? undefined : `${stat.dev}:${stat.ino}`;
}

/** Returns the paths and directory identities visited, not just the final real path. */
function resolutionPaths(path: string): { paths: string[]; directories: Set<string> } | undefined {
  const split = (value: string) =>
    value.split(process.platform === "win32" ? /[\\/]/ : "/").filter(Boolean);
  let current = parse(path).root;
  let pending = split(path.slice(current.length));
  let links = 0;
  const paths = [path];
  const directories = new Set<string>();
  try {
    while (pending.length > 0) {
      const part = pending.shift()!;
      const next = join(current, part);
      paths.push(next);
      const stat = lstatSync(next, { bigint: true, throwIfNoEntry: false });
      if (!stat) return undefined;
      if (stat.isDirectory()) {
        const identity = directoryIdentity(stat);
        if (identity !== undefined) directories.add(identity);
      }
      if (!stat.isSymbolicLink()) {
        current = next;
        continue;
      }
      if (++links > 40) return undefined;
      const target = readlinkSync(next);
      const root = parse(target).root;
      if (root) {
        if (!isAbsolute(target)) return undefined;
        current = root;
      }
      pending = [...split(target.slice(root.length)), ...pending];
    }
    const real = realpathSync.native(path);
    const walked = process.platform === "win32" ? realpathSync.native(current) : current;
    if (relative(walked, real) !== "") return undefined;
    return { paths: [...paths, real], directories };
  } catch {
    return undefined;
  }
}

/**
 * The paths that replacements in use resolve through. POSIX compares paths byte for byte, so each is
 * kept with its parents and one lookup finds what a folder holds. Windows ignores case and has
 * several roots, so there each path is compared.
 */
function protectedPaths() {
  const kept = new Set<string>();
  const windows = process.platform === "win32";
  return {
    add(path: string) {
      if (windows) kept.add(path);
      else for (let at = resolve(path); !kept.has(at); at = dirname(at)) kept.add(at);
    },
    anyInside: (root: string) =>
      windows ? [...kept].some((path) => inside(root, path)) : kept.has(resolve(root)),
  };
}

/** Back up matching copies only when live sync still provides the expected replacement. */
export function applySkillBackups(
  plan: InitPlan,
  results: readonly SourceResult[],
  done: string[],
) {
  const backups = plan.migrations.filter((migration) => migration.kind === "backup");
  if (!backups.some((backup) => backup.replacement)) return false;
  const skills = results.flatMap((result) => result.skills.map((skill) => ({ ...skill, result })));
  const files = results.flatMap((result) =>
    result.files.map((entry) => ({ entry, result, resolution: resolutionPaths(entry.file) })),
  );
  const inUse = protectedPaths();
  const protectedDirectories = new Set<string>();
  let moved = false;
  const backupRoot = join(paths.backup(), new Date().toISOString().replace(/[:.]/g, "-"));
  for (const backup of backups) {
    const replacement = backup.replacement;
    if (!replacement) continue;
    const real = existsSync(backup.path) ? realpathSync(backup.path) : undefined;
    const stat = real && lstatSync(real, { bigint: true, throwIfNoEntry: false });
    const identity = stat ? directoryIdentity(stat) : undefined;
    const winner = skills.find(
      (skill) =>
        nameKey(skill.name) === nameKey(replacement.name) &&
        existsSync(join(skill.dir, "SKILL.md")) &&
        realpathSync(skill.dir) !== real,
    );
    const winnerPaths = winner && resolutionPaths(join(winner.dir, "SKILL.md"));
    const wouldMove = (resolution: ReturnType<typeof resolutionPaths>) =>
      resolution !== undefined &&
      ((identity !== undefined && resolution.directories.has(identity)) ||
        resolution.paths.some((path) => inside(backup.path, path) || (real && inside(real, path))));
    const replacementFiles: NonNullable<ReturnType<typeof resolutionPaths>>[] = [];
    const filesReplaced = files.every(({ entry, resolution }) => {
      if (!existsSync(entry.file) || !wouldMove(resolution)) return true;
      if (!isFileKind(entry.kind)) return false;
      const substitute = files.find(
        (candidate) =>
          candidate.result === winner?.result &&
          candidate.entry.kind === entry.kind &&
          candidate.entry.path === entry.path &&
          entry.agents.every(({ agent, rel }) =>
            candidate.entry.agents.some((target) => target.agent === agent && target.rel === rel),
          ) &&
          candidate.resolution !== undefined &&
          existsSync(candidate.entry.file) &&
          !wouldMove(candidate.resolution),
      )?.resolution;
      if (!substitute) return false;
      replacementFiles.push(substitute);
      return true;
    });
    if (
      winner?.name === replacement.name &&
      !winner.retainedRemoval &&
      winner.result.id === replacement.source &&
      winner.result.to !== undefined &&
      (replacement.commit === undefined
        ? winner.result.kind === "git"
        : winner.result.to === replacement.commit) &&
      winner.result.status !== "error" &&
      winner.result.status !== "offline" &&
      real !== undefined &&
      winnerPaths !== undefined &&
      filesReplaced &&
      (identity === undefined ||
        (!protectedDirectories.has(identity) && !winnerPaths.directories.has(identity))) &&
      !inUse.anyInside(backup.path) &&
      !inUse.anyInside(real) &&
      !winnerPaths.paths.some((path) => inside(backup.path, path) || inside(real, path)) &&
      treeSignature(real) === replacement.localTree
    ) {
      checkMoves([backup]);
      done.push(backUp(backup.path, backupRoot));
      for (const { paths, directories } of [winnerPaths, ...replacementFiles]) {
        for (const path of paths) inUse.add(path);
        for (const directory of directories) protectedDirectories.add(directory);
      }
      moved = true;
    } else {
      plan.migrations = plan.migrations.filter((migration) => migration !== backup);
      plan.imports.unedited = plan.imports.unedited.filter(({ path }) => path !== backup.path);
      const note = `${replacement.name} stays in place: live sync did not provide the expected replacement`;
      plan.warnings.push(note);
      done.push(note);
    }
  }
  return moved;
}

/** Carries out non-deferred moves and writes config and imports. Sync runs after. */
export function applyPlan(plan: InitPlan): string[] {
  checkMoves(plan.migrations);
  const done: string[] = [];
  const backupRoot = join(paths.backup(), new Date().toISOString().replace(/[:.]/g, "-"));
  const unfold: Extract<Migration, { kind: "unfold" }>[] = [];
  for (const migration of plan.migrations) {
    switch (migration.kind) {
      case "clone":
        // cloneBeforeAdopt made it.
        break;
      case "unfold":
        unfold.push(migration);
        break;
      case "unlink":
        removeLink(migration.path);
        done.push(`removed ${tildify(migration.path)}`);
        break;
      case "backup":
        if (!migration.replacement) done.push(backUp(migration.path, backupRoot));
        break;
      case "adopt":
        moveDir(places(), migration.path, migration.to);
        done.push(
          `adopted ${tildify(migration.path)} into ${tildify(migration.to)}; commit it there`,
        );
        break;
      default: {
        const exhaustive: never = migration;
        return exhaustive;
      }
    }
  }
  for (const migration of unfold) {
    removeLink(migration.dir);
    mkdirSync(migration.dir, { recursive: true });
    done.push(`${tildify(migration.dir)} is now a folder of links`);
  }
  writeConfig({ manifest: plan.manifestSpec });
  const hasImports = plan.imports.sources.length > 0 || Object.keys(plan.imports.forks).length > 0;
  if (hasImports && !plan.editable)
    done.push(
      `the manifest is in a remote repository, so add the imported sources there: ${JSON.stringify(plan.imports)}`,
    );
  else if (hasImports) {
    editManifest(plan.manifestFile, (raw) => {
      raw.sources = [...(Array.isArray(raw.sources) ? raw.sources : []), ...plan.imports.sources];
      raw.forks = { ...(isRecord(raw.forks) ? raw.forks : {}), ...plan.imports.forks };
    });
    done.push(
      `added ${plan.imports.sources.length} sources and ${Object.keys(plan.imports.forks).length} forks from skills-lock.json to ${tildify(plan.manifestFile)}`,
    );
  }
  return done;
}
