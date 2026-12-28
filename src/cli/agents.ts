import { tildify } from "skillrc/io";
import { agentRows } from "../agents.ts";
import { readConfig } from "../manifest/config.ts";
import { emit, json, say, values } from "./args.ts";

export async function agents() {
  let chosen;
  // Without a manifest the list still shows the ids and what is installed; a manifest named with
  // --manifest or in config.json that does not load is an error.
  const spec = values.manifest ?? readConfig()?.manifest;
  if (spec) {
    const { loadRootManifest } = await import("../manifest/load.ts");
    chosen = (await loadRootManifest(spec, { offline: true })).agents;
  }
  const rows = await agentRows(chosen);
  if (json) {
    emit(rows);
    return 0;
  }
  const width = Math.max(...rows.map((row) => row.id.length));
  say(
    ...rows.map(
      (row) =>
        [
          row.id.padEnd(width),
          row.detected ? "installed" : "         ",
          row.linkedInto
            ? `linked into ${tildify(row.linkedInto)}`
            : row.dir
              ? tildify(row.dir)
              : "(no global skills folder)",
        ].join("  ") +
        (row.kinds && Object.keys(row.kinds).length > 0
          ? `\n${" ".repeat(width + 2)}${Object.entries(row.kinds)
              .map(([kind, path]) => `${kind} ${tildify(path)}`)
              .join(", ")}`
          : ""),
    ),
  );
  return 0;
}
