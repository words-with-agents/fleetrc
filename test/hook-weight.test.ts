// A session hook runs at the start of every agent session, so it loads little: the bin, `run` in
// index.ts and hook.ts, which imports the rest only when it starts a sync. The core comes from
// the entries of skillrc (io, definitions, sync) and fleethosts, built one file per module, which the
// bundler splits only at module boundaries: a hook module that imports one name from a chunk loads
// the whole chunk, npm, tar and git included if they share it. vite.config.ts gives each module of
// the core a chunk of its own.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { cli } from "./fixture.ts";

const dist = dirname(cli);

/** Chunks a built file imports statically: what loads with it. */
const staticImports = (file: string) =>
  [
    ...readFileSync(file, "utf8").matchAll(
      /^(?:import|export)\b[^;]*?\bfrom\s*"(\.[^"]+)"|^import\s*"(\.[^"]+)"/gm,
    ),
  ].map((match) => resolve(dirname(file), (match[1] ?? match[2])!));

/** The bin, index.mjs and the chunk it imports for this path. */
function loadedFiles(entry: string): string[] {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const next of staticImports(file)) visit(next);
  };
  visit(cli);
  visit(join(dist, "index.mjs"));
  const index = readFileSync(join(dist, "index.mjs"), "utf8");
  const chunk = [...index.matchAll(/import\("\.\/([^"]+\.mjs)"\)/g)]
    .map((match) => match[1]!)
    .find((file) => file.startsWith(`${entry}-`));
  expect(chunk, `index.mjs imports the ${entry} chunk`).toBeDefined();
  visit(join(dist, chunk!));
  return [...seen];
}

/** fleetrc's own modules a hook run may load, by the region comments the bundler writes. */
const HOOK_MODULES = ["src/entry.ts", "src/index.ts", "src/name.ts", "src/hook.ts", "src/paths.ts"];

/**
 * Functions of the core that fetch or edit what a sync does: git, npm, tar, agent configs, ssh, the
 * sync engine and `skills`'s agent detection.
 */
const SYNC_ONLY = [
  "fetchClone",
  "withGitTree",
  "fetchNpm",
  "readTgz",
  "tarFileSizes",
  "editConfigFile",
  "setTomlTable",
  "editJsonText",
  "parseMcpFile",
  "parseHookFile",
  "sshRun",
  "withSyncLock",
  "confirmCloneSkills",
  "forkSkill",
  "mergeSkill",
  "detectAgents",
];

describe("lightweight CLI paths", () => {
  it.each([
    { entry: "hook", source: "src/hook.ts", allowed: HOOK_MODULES },
    {
      entry: "args",
      source: "src/cli/args.ts",
      allowed: [
        "src/entry.ts",
        "src/index.ts",
        "src/name.ts",
        "src/cli/args.ts",
        "src/version.ts",
        "src/error-message.ts",
      ],
    },
    {
      entry: "cli",
      source: "src/cli.ts",
      allowed: [
        "src/entry.ts",
        "src/index.ts",
        "src/name.ts",
        "src/cli.ts",
        "src/cli/args.ts",
        "src/version.ts",
        "src/error-message.ts",
        "src/errors.ts",
      ],
    },
  ])("loads $entry without the sync engine", ({ entry, source, allowed }) => {
    expect(existsSync(cli), "build first").toBe(true);
    const text = loadedFiles(entry)
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");
    const modules = [...text.matchAll(/^\/\/(?:#region)? (src\/\S+\.ts)$/gm)].map((m) => m[1]!);
    expect(modules).toContain(source);
    expect(modules.filter((module) => !allowed.includes(module))).toEqual([]);
    const declared = SYNC_ONLY.filter((name) =>
      new RegExp(`\\b(?:function\\*?|class|const|let|var)\\s+${name}(?:\\$\\d+)?\\b`).test(text),
    );
    expect(declared).toEqual([]);
  });
});
