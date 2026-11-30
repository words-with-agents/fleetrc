import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defineConfig } from "vite-plus";

/**
 * Facts from the agent table of `skills` that its public API leaves out, read at build time so a
 * new agent in `skills` needs no change here. `skills` comes bundled in @loadsheet/fleet's sync
 * entry, so the table is read from that build: the copy fleetrc runs. A build whose table this can't
 * find fails.
 * - `__SKILLS_AGENT_ENV__`: the environment variables that place agents' folders, such as
 *   CODEX_HOME and GROK_HOME. The timer passes them on, so a scheduled sync links the folders the
 *   installing shell would.
 * - `__SKILLS_OWN_GLOBAL_FOLDER__`: universal agents that read only their own folder globally, not
 *   ~/.agents/skills (`globalReadsCanonical: false`), such as Antigravity.
 */
function skillsAgentTable() {
  const dist = dirname(createRequire(import.meta.url).resolve("@loadsheet/fleet/sync"));
  const files = readdirSync(dist)
    .filter((name) => name.endsWith(".mjs"))
    .map((name) => readFileSync(join(dist, name), "utf8"));
  for (const code of files) {
    // The bundler may rename homedir to homedir$1.
    const start = code.search(/\nconst home = homedir(?:\$\d+)?\(\);/);
    const table = code.indexOf("\nconst agents = {", start);
    const end = code.indexOf("\n};\n", table);
    if (start === -1 || table === -1 || end === -1) continue;
    const env = [...code.slice(start, end).matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)].map(
      (match) => match[1]!,
    );
    const entries = [
      ...code.slice(table, end).matchAll(/\n\t\tname: "([^"]+)"([\s\S]*?)(?=\n\t\tname: "|$)/g),
    ];
    const own = entries
      .filter((entry) => entry[2]!.includes("globalReadsCanonical: false"))
      .map((entry) => entry[1]!);
    if (!env.includes("CODEX_HOME") || !entries.some((entry) => entry[1] === "codex")) break;
    return {
      __SKILLS_AGENT_ENV__: JSON.stringify([...new Set(env)].sort()),
      __SKILLS_OWN_GLOBAL_FOLDER__: JSON.stringify(own.sort()),
    };
  }
  throw new Error(
    "vite.config.ts: no agent table of `skills` in @loadsheet/fleet's dist; update skillsAgentTable()",
  );
}

const define = skillsAgentTable();

export default defineConfig({
  define,
  // ESM only, for Node, and publint fails the build on a broken package.json.
  // Every dependency is bundled, so dist/cli.mjs runs on its own: the timer runs a copy of it from
  // the state folder, away from node_modules. dist/index.mjs, the library, shares its chunks.
  pack: {
    noExternal: ["@vite-hub/schedule", "@loadsheet/fleet", "@loadsheet/harnesses"],
    deps: {
      onlyBundle: [
        "@loadsheet/fleet",
        "@loadsheet/harnesses",
        "nostics",
        "@vite-hub/schedule",
        "@vite-hub/runtime",
        "cron-schedule",
        "fastest-levenshtein",
      ],
    },
    define,
    // The core comes from @loadsheet/fleet's io, definitions, hosts and sync entries, each a barrel
    // of chunks that run nothing when loaded; `skills` comes bundled in the sync entry. Its
    // package.json doesn't say so, and without this a module that imports one name from a barrel
    // loads every chunk the barrel names: the session hook would load the sync engine, tar, git and
    // npm (test/hook-weight.test.ts).
    treeshake: {
      moduleSideEffects: [
        { test: /[\\/]@loadsheet[\\/]fleet[\\/]dist[\\/][^\\/]+\.mjs$/, sideEffects: false },
      ],
    },
    // index is the library (src/index.ts), with types; cli is the bin.
    entry: { index: "src/index.ts", cli: "src/entry.ts" },
    dts: { entry: "src/index.ts" },
    format: ["esm"],
    platform: "node",
    fixedExtension: true,
    clean: true,
    publint: true,
  },
  test: {
    include: ["test/**/*.test.ts"],
    // Scheduler commands that tests run in-process go to a fake too (test/guard).
    setupFiles: ["test/guard/scheduler-guard.mjs"],
    // Through Vite, so a test can mock a chunk inside the core's build (test/core-exec.ts).
    server: { deps: { inline: ["@loadsheet/fleet"] } },
    // End-to-end tests run the built CLI against real git and HTTP.
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // On shared CI runners a test that races a detached sync, a timeout or a filesystem watcher
    // can lose to a slow disk now and then. A retry sets up a new machine in a fresh temp folder.
    retry: process.env.CI ? 2 : 0,
  },
  staged: {
    "*": "vp check --fix",
  },
  fmt: { ignorePatterns: ["**/dist/**"] },
  lint: {
    ignorePatterns: ["**/dist/**"],
    options: { typeAware: true, typeCheck: false },
  },
});
