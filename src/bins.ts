import { existsSync, lstatSync } from "node:fs";
import { delimiter, join } from "node:path";

/** A command the synced instructions tell agents to run, from the manifest's `bins`. */
export interface Bin {
  name: string;
  /** What installs it, shown when it is missing. */
  fix?: string;
}

/** The first file on `path` called `name`, as `found`, or a link there that leads nowhere. */
function lookup(
  name: string,
  path: string,
  extensions: readonly string[],
): { found: string } | { dangling: string } | undefined {
  let dangling: string | undefined;
  for (const dir of path.split(delimiter)) {
    if (!dir) continue;
    for (const ext of extensions) {
      const file = join(dir, name + ext);
      if (existsSync(file)) return { found: file };
      try {
        if (lstatSync(file).isSymbolicLink()) dangling ??= file;
      } catch {
        // No such file: the next folder may have it.
      }
    }
  }
  return dangling === undefined ? undefined : { dangling };
}

/** One line for each of `bins` that is not on `path`, or is a link to a file that is gone. */
export function binProblems(
  bins: readonly Bin[],
  path = process.env.PATH ?? "",
  platform: NodeJS.Platform = process.platform,
): string[] {
  const extensions =
    platform === "win32" ? ["", ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")] : [""];
  return bins.flatMap(({ name, fix }) => {
    const at = lookup(name, path, extensions);
    if (at && "found" in at) return [];
    const why = at
      ? `\`${name}\` is ${at.dangling}, a link to a file that is gone`
      : `\`${name}\` is not on PATH`;
    return [`${why}, and the synced instructions tell agents to run it${fix ? `; ${fix}` : ""}`];
  });
}
