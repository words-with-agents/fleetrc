import {
  type Hashes,
  type Places,
  type TargetReport,
  errorText,
  hashDir,
  isRecord,
  linkTarget,
  lstat,
  readJsonOrNothing,
  readTargetManifest,
  recordFile,
  recoverRenames,
  removeLink,
  samePath,
  sameTree,
  tildify,
  writeJson,
} from "@loadsheet/fleet/io";
import { mkdtempSync, renameSync, rmSync, rmdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";

class PartialPruneError extends Error {}

function stagedRemovals(file: string) {
  const staged = new Map<string, string>();
  const raw = readJsonOrNothing(file);
  if (!isRecord(raw) || !isRecord(raw.links)) return staged;
  for (const [name, record] of Object.entries(raw.links)) {
    const folder = isRecord(record) ? record.pruneAside : undefined;
    if (typeof folder === "string" && /^\.pruning-[a-zA-Z0-9]+$/.test(folder)) {
      staged.set(name, folder);
    }
  }
  return staged;
}

function removeFormerCopy(
  places: Places,
  path: string,
  hashes: Hashes,
  stage: (folder: string) => void,
) {
  const work = mkdtempSync(join(dirname(path), ".pruning-"));
  const aside = join(work, "copy");
  let whole: number | undefined;
  try {
    stage(basename(work));
    renameSync(path, aside);
    const entries = new Map();
    const same = sameTree(hashDir(places, aside, entries), hashes);
    if (same) {
      whole = entries.size;
      rmSync(aside, { recursive: true, force: true });
    } else renameSync(aside, path);
    return same;
  } catch (error) {
    if (lstat(aside)) {
      try {
        const entries = new Map();
        const intact =
          whole === undefined ||
          (sameTree(hashDir(places, aside, entries), hashes) && entries.size === whole);
        if (!intact || lstat(path)) throw error;
        renameSync(aside, path);
      } catch {
        throw new PartialPruneError(
          `incomplete cleanup: what is left is in ${tildify(aside)} (${errorText(error)})`,
        );
      }
    }
    throw error;
  } finally {
    try {
      rmdirSync(work);
    } catch {}
  }
}

/** Compatibility backport until the pinned sync engine can recover its own former copies. */
export function pruneFormerTarget(
  places: Places,
  dir: string,
  keep: (name: string, stagedCopy?: string) => boolean,
  dryRun: boolean,
): TargetReport & { former: true } {
  const report: TargetReport & { former: true } = {
    dir,
    former: true,
    created: [],
    replaced: [],
    removed: [],
    foreign: [],
    warnings: [],
    errors: [],
  };
  const file = join(dir, recordFile(places));
  try {
    const manifest = readTargetManifest(places, dir, report.warnings);
    const staged = stagedRemovals(file);
    const writeRecord = () =>
      writeJson(file, {
        ...manifest,
        links: Object.fromEntries(
          Object.entries(manifest.links).map(([name, link]) => [
            name,
            staged.has(name) ? { ...link, pruneAside: staged.get(name) } : link,
          ]),
        ),
      });
    if (!dryRun) recoverRenames(dir, new Set(Object.keys(manifest.links)));
    const changed = (path: string) =>
      `${tildify(path)} changed since ${places.program} made it, so it is not removed`;
    let forgot = false;
    for (const [name, link] of Object.entries(manifest.links)) {
      const path = join(dir, name);
      let stagedNow = false;
      try {
        const folder = staged.get(name);
        let finished = false;
        if (folder && link.kind === "copy" && link.hashes) {
          const work = join(dir, folder);
          const aside = join(work, "copy");
          const workStat = lstat(work);
          if (workStat && !workStat.isDirectory()) {
            throw new Error(`expected a staging directory at ${tildify(work)}`);
          }
          const asideStat = lstat(aside);
          if (asideStat) {
            if (!asideStat.isDirectory())
              throw new Error(`expected a staged copy at ${tildify(aside)}`);
            const hashes = hashDir(places, aside);
            const unchanged = Object.entries(hashes).every(
              ([key, hash]) => link.hashes![key] === hash,
            );
            const needed = keep(name, aside);
            if (needed && unchanged && !sameTree(hashes, link.hashes)) {
              throw new Error(
                `${tildify(aside)}: incomplete cleanup; restore the replacement before retrying`,
              );
            }
            if (unchanged && !needed) {
              if (!dryRun) rmSync(aside, { recursive: true, force: true });
              finished = true;
            } else if (lstat(path)) {
              throw new Error(
                `${tildify(aside)}: ${tildify(path)} is in the way of restoring the staged copy`,
              );
            } else if (dryRun) {
              if (!unchanged) report.warnings.push(changed(aside));
              continue;
            } else renameSync(aside, path);
          }
          if (!dryRun) {
            try {
              rmdirSync(work);
            } catch {}
            staged.delete(name);
            forgot = true;
          }
        }
        if (keep(name)) continue;
        const current = lstat(path);
        if (current?.isSymbolicLink() && samePath(linkTarget(path), link.target)) {
          if (!dryRun) removeLink(path);
          report.removed.push(name);
        } else if (
          current?.isDirectory() &&
          link.kind === "copy" &&
          link.hashes &&
          sameTree(hashDir(places, path), link.hashes)
        ) {
          const stage = (folder: string) => {
            staged.set(name, folder);
            stagedNow = true;
            writeRecord();
          };
          if (!dryRun && !removeFormerCopy(places, path, link.hashes, stage)) {
            report.warnings.push(changed(path));
          } else report.removed.push(name);
        } else if (current) report.warnings.push(changed(path));
        else if (finished) report.removed.push(name);
        delete manifest.links[name];
        staged.delete(name);
        forgot = true;
      } catch (error) {
        if (stagedNow && !(error instanceof PartialPruneError)) {
          staged.delete(name);
          forgot = true;
        }
        report.errors.push(`${tildify(path)}: ${errorText(error)}`);
      }
    }
    if (!dryRun) {
      if (Object.keys(manifest.links).length === 0) rmSync(file, { force: true });
      else if (forgot) writeRecord();
    }
  } catch (error) {
    report.errors.push(`${tildify(file)}: ${errorText(error)}`);
  }
  return report;
}
