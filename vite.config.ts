import { createHash } from "node:crypto";
import { cpSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defineConfig } from "vite-plus";

/**
 * Facts from the agent table of `skills` that its public API leaves out, read at build time so a
 * new agent in `skills` needs no change here. `skills` is a dependency of @loadsheet/fleet, so it
 * resolves from there: the copy the build bundles. A `skills` whose table this can't find fails the
 * build.
 * - `__SKILLS_AGENT_ENV__`: the environment variables that place agents' folders, such as
 *   CODEX_HOME and GROK_HOME. The timer passes them on, so a scheduled sync links the folders the
 *   installing shell would.
 * - `__SKILLS_OWN_GLOBAL_FOLDER__`: universal agents that read only their own folder globally, not
 *   ~/.agents/skills (`globalReadsCanonical: false`), such as Antigravity.
 */
function skillsAgentTable() {
  const core = createRequire(import.meta.url).resolve("@loadsheet/fleet/package.json");
  const dist = dirname(createRequire(core).resolve("skills"));
  const files = [dist, join(dist, "_chunks")].flatMap((dir) =>
    readdirSync(dir)
      .filter((name) => name.endsWith(".mjs"))
      .map((name) => readFileSync(join(dir, name), "utf8")),
  );
  for (const code of files) {
    const start = code.indexOf("const home = homedir();");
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
    "vite.config.ts: no agent table in the dist of skills; update skillsAgentTable()",
  );
}

const define = skillsAgentTable();

/**
 * `skills` has no fetch option, so the core scopes its checks (size caps, digests, a team manifest's
 * host rules, the sync's signal) to one source through `skillsFetch`. This points the `fetch(` calls
 * of the bundled `skills` at it. Left out, `skills` would read indexes through the global fetch,
 * outside those checks.
 */
/**
 * The bundle carries code @loadsheet/fleet vendors, so the package ships the licenses and notices
 * the core ships for it, in dist/third-party.
 */
function coreNotices() {
  const core = dirname(createRequire(import.meta.url).resolve("@loadsheet/fleet/package.json"));
  const notices = join(core, "dist", "third-party");
  if (!existsSync(notices))
    throw new Error("vite.config.ts: no dist/third-party in @loadsheet/fleet");
  return {
    name: "fleetrc-core-notices",
    writeBundle(options: { dir?: string }) {
      cpSync(notices, join(options.dir ?? "dist", "third-party"), { recursive: true });
    },
  };
}

function skillsFetchBinding() {
  const core = dirname(createRequire(import.meta.url).resolve("@loadsheet/fleet/package.json"));
  const adapter = join(core, "dist", "sync", "skills-fetch.mjs");
  if (!existsSync(adapter))
    throw new Error("vite.config.ts: no dist/sync/skills-fetch.mjs in @loadsheet/fleet");
  return {
    name: "fleetrc-skills-fetch",
    transform(code: string, id: string) {
      if (!/[\\/]node_modules[\\/]skills[\\/]dist[\\/].*\.mjs$/.test(id)) return;
      if (!/\bfetch\(/.test(code)) return;
      return `import { skillsFetch as fetch } from ${JSON.stringify(adapter)};\n${code}`;
    },
  };
}

/** Backport the former removal-record write check until @loadsheet/fleet ships it. */
function coreFormerRecordPreview() {
  return {
    name: "fleetrc-core-former-record-preview",
    transform(code: string, id: string) {
      if (!/@loadsheet[\\/]fleet[\\/]dist[\\/]sync[\\/]sync\.mjs$/.test(id)) return;
      if (
        createHash("sha256").update(code).digest("hex") !==
        "bb7c31e28c0367838072e4de76b8c6c1e79b89eb5aebc5f9ee56066838b24f39"
      ) {
        throw new Error("Review or remove the former-record preview backport for the new core");
      }
      return code
        .replace(
          "if (dryRun) wouldRemove(aside);",
          "if (dryRun) { wouldRemove(aside); forgot = true; }",
        )
        .replace(
          "delete record.pruneAside;\n\t\t\t\t\t\tforgot = true;\n\t\t\t\t\t}",
          "delete record.pruneAside;\n\t\t\t\t\t}\n\t\t\t\t\tforgot = true;",
        )
        .replace(
          "if (!dryRun) {\n\t\t\tif (Object.keys(manifest.links).length === 0)",
          "if (dryRun) { if (forgot) wouldWrite(dir); } else {\n\t\t\tif (Object.keys(manifest.links).length === 0)",
        );
    },
  };
}

/** A module of @loadsheet/fleet's build, such as dist/io/lock.mjs, and its path below dist. */
const CORE_MODULE = /@loadsheet[\\/]fleet[\\/]dist[\\/](.+)\.mjs$/;

/** A module of a package @loadsheet/fleet depends on, such as tar, and that package's name. */
const CORE_DEPENDENCY = (() => {
  const manifest = createRequire(import.meta.url).resolve("@loadsheet/fleet/package.json");
  const { dependencies = {} } = JSON.parse(readFileSync(manifest, "utf8")) as {
    dependencies?: Record<string, string>;
  };
  const names = Object.keys(dependencies).map((name) =>
    name.replaceAll(/[.+?^${}()|[\]\\]/g, "\\$&"),
  );
  return new RegExp(`node_modules[\\\\/](${names.join("|")})[\\\\/]`);
})();

export default defineConfig({
  define,
  // ESM only, for Node, and publint fails the build on a broken package.json.
  // Every dependency is bundled, so dist/cli.mjs runs on its own: the timer runs a copy of it from
  // the state folder, away from node_modules. dist/index.mjs, the library, shares its chunks. The
  // core keeps its own dependencies external, so they are bundled here: tar, skills, jsonc-parser
  // and smol-toml from @loadsheet/fleet, and what @loadsheet/harnesses imports.
  pack: {
    noExternal: ["@vite-hub/schedule", "@loadsheet/fleet", "@loadsheet/harnesses"],
    deps: {
      onlyBundle: [
        "@loadsheet/fleet",
        "@loadsheet/harnesses",
        "skills",
        "yaml",
        "nostics",
        "tar",
        "jsonc-parser",
        "smol-toml",
        "@vite-hub/schedule",
        "@vite-hub/runtime",
        "cron-schedule",
        "fastest-levenshtein",
      ],
    },
    define,
    plugins: [skillsFetchBinding(), coreNotices(), coreFormerRecordPreview()],
    // jsonc-parser's `main` is a UMD build that requires its own files at runtime, which the bundle
    // leaves out; its ESM build bundles.
    alias: { "jsonc-parser": "jsonc-parser/lib/esm/main.js" },
    // Each module of the core gets a chunk of its own, as in the core's build. Left to itself, the
    // bundler puts every module that an entry's barrel imports in one chunk with what the hook
    // imports statically, so a session hook would load the lock and linker it imports only when it
    // starts a sync (test/hook-weight.test.ts). The packages the core depends on get a chunk each,
    // with what they import: in a chunk that also imports the core's modules, such as tar beside
    // the manifest code, a module like dist/io/tar.mjs would run before the package it reads.
    outputOptions: {
      codeSplitting: {
        groups: [
          {
            test: CORE_MODULE,
            name: (id) => CORE_MODULE.exec(id)![1]!.replaceAll(/[\\/]/g, "-"),
            includeDependenciesRecursively: false,
          },
          { test: CORE_DEPENDENCY, name: (id) => CORE_DEPENDENCY.exec(id)![1]! },
        ],
      },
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
    overrides: [
      {
        files: ["src/**"],
        rules: {
          "typescript/no-explicit-any": "error",
          "typescript/no-unnecessary-type-assertion": "error",
        },
      },
    ],
  },
});
