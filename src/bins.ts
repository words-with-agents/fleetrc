import { accessSync, constants, lstatSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/** A command the synced instructions tell agents to run, from the manifest's `bins`. */
export interface Bin {
  name: string;
  /** What installs it, shown when it is missing. */
  fix?: string;
}

/** The first runnable file on `path` called `name`, or a link there that leads nowhere. */
function lookup(
  name: string,
  path: string,
  extensions: readonly string[],
  requireExecute: boolean,
): { found: string } | { dangling: string } | undefined {
  let dangling: string | undefined;
  for (const dir of path.split(delimiter)) {
    if (!dir) continue;
    for (const ext of extensions) {
      const file = join(dir, name + ext);
      try {
        const stats = statSync(file, { throwIfNoEntry: false });
        if (stats === undefined) {
          if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) dangling ??= file;
        } else if (stats.isFile()) {
          if (requireExecute) accessSync(file, constants.X_OK);
          return { found: file };
        }
      } catch {
        // An inaccessible candidate doesn't rule out a runnable command later on PATH.
      }
    }
  }
  return dangling === undefined ? undefined : { dangling };
}

/** One line for each bin without a runnable match on `path`. */
export function binProblems(
  bins: readonly Bin[],
  path = process.env.PATH ?? "",
  platform: NodeJS.Platform = process.platform,
): string[] {
  const extensions =
    platform === "win32" ? ["", ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")] : [""];
  return bins.flatMap(({ name, fix }) => {
    const at = lookup(name, path, extensions, platform !== "win32");
    if (at && "found" in at) return [];
    const why = at
      ? `\`${name}\` is ${at.dangling}, a link to a file that is gone`
      : `\`${name}\` is not on PATH`;
    return [`${why}, and the synced instructions tell agents to run it${fix ? `; ${fix}` : ""}`];
  });
}
