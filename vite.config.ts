import { cpSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defineConfig } from "vite-plus";

/** The installed folder of a package the core is made of: skillrc or fleethosts. */
const corePackage = (name: "skillrc" | "fleethosts") =>
  dirname(createRequire(import.meta.url).resolve(`${name}/package.json`));

/**
 * Facts from the agent table of `skills` that its public API leaves out, read at build time so a
 * new agent in `skills` needs no change here. It reads the copy skillrc vendors in dist/vendor,
 * with its `fetch(` calls bound to skillrc's checks: the copy the build bundles. A `skills` whose
 * table this can't find fails the build.
 * - `__SKILLS_AGENT_ENV__`: the environment variables that place agents' folders, such as
 *   CODEX_HOME and GROK_HOME. The timer passes them on, so a scheduled sync links the folders the
 *   installing shell would.
 * - `__SKILLS_OWN_GLOBAL_FOLDER__`: universal agents that read only their own folder globally, not
 *   ~/.agents/skills (`globalReadsCanonical: false`), such as Antigravity.
 */
function skillsAgentTable() {
  const dist = join(corePackage("skillrc"), "dist", "vendor", "skills", "dist");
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
 * The bundle carries code skillrc vendors, so the package ships the licenses and notices skillrc
 * ships for it, in dist/third-party.
 */
function coreNotices() {
  const notices = join(corePackage("skillrc"), "dist", "third-party");
  if (!existsSync(notices)) throw new Error("vite.config.ts: no dist/third-party in skillrc");
  return {
    name: "fleetrc-core-notices",
    writeBundle(options: { dir?: string }) {
      cpSync(notices, join(options.dir ?? "dist", "third-party"), { recursive: true });
    },
  };
}

/**
 * skillrc loads tar, smol-toml and jsonc-parser on first use, through a `require` it makes with
 * `createRequire`. The bundler leaves those calls alone, and dist/ runs without node_modules.
 * Rewriting tar and smol-toml to ESM imports avoids bundling their CommonJS copies alongside the
 * ESM copies that skills and doctor-mcp already import.
 */
function bundleLazyRequires() {
  return {
    name: "fleetrc-lazy-requires",
    transform(code: string, id: string) {
      if (!/[\\/]skillrc[\\/]dist[\\/]io[\\/]/.test(id)) return;
      let next = code.replace("const require = createRequire(import.meta.url);", "");
      if (next.includes('require("tar")')) {
        next = 'import * as __tar from "tar";\n' + next.replaceAll('require("tar")', "__tar");
      }
      if (next.includes('require("smol-toml")')) {
        next =
          'import * as __smolToml from "smol-toml";\n' +
          next.replaceAll('require("smol-toml")', "__smolToml");
      }
      return next;
    },
  };
}

/**
 * A module of skillrc's or fleethosts' build, such as skillrc/dist/io/lock.mjs, and its path below
 * dist. Vendored libraries under `skillrc/dist/vendor/` stay grouped per library instead of
 * emitting one chunk per internal file.
 */
const VENDOR_LIBRARY = /[\\/]skillrc[\\/]dist[\\/]vendor[\\/]([^\\/]+)[\\/]/;
const CORE_MODULE = /[\\/](?:skillrc|fleethosts)[\\/]dist[\\/](?!vendor[\\/])(.+)\.mjs$/;

/** A module of a package skillrc or fleethosts depends on, such as tar, and that package's name. */
const CORE_DEPENDENCY = (() => {
  const names = (["skillrc", "fleethosts"] as const)
    .flatMap((name) => {
      // doctor-disable-next-line typescript/boundaries/no-unvalidated-deserialization -- the build trusts the installed skillrc and fleethosts package manifests.
      // SAFETY: installed npm manifests have an optional dependencies map of strings.
      const { dependencies = {} } = JSON.parse(
        readFileSync(join(corePackage(name), "package.json"), "utf8"),
      ) as { dependencies?: Record<string, string> };
      return Object.keys(dependencies);
    })
    .filter((name) => name !== "fleethosts")
    .map((name) => name.replaceAll(/[.+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`node_modules[\\\\/](${[...new Set(names)].join("|")})[\\\\/]`);
})();

export default defineConfig({
  define,
  // ESM only, for Node, and publint fails the build on a broken package.json.
  // Every dependency is bundled, so dist/cli.mjs runs on its own: the timer runs a copy of it from
  // the state folder, away from node_modules. dist/index.mjs, the library, shares its chunks. The
  // core keeps its own dependencies external, so they are bundled here: tar, jsonc-parser and
  // smol-toml from skillrc, skills as skillrc vendors it, and what whohosts imports.
  pack: {
    noExternal: ["@vite-hub/schedule", "skillrc", "fleethosts", "whohosts", "is-mcp-ok"],
    deps: {
      onlyBundle: [
        "skillrc",
        "fleethosts",
        "whohosts",
        "is-mcp-ok",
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
    plugins: [coreNotices(), bundleLazyRequires()],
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
          { test: CORE_DEPENDENCY, name: (id) => CORE_DEPENDENCY.exec(id)![1]! },
          {
            test: VENDOR_LIBRARY,
            name: (id) => `vendor-${VENDOR_LIBRARY.exec(id)![1]!}`,
          },
          {
            test: CORE_MODULE,
            name: (id) => CORE_MODULE.exec(id)![1]!.replaceAll(/[\\/]/g, "-"),
            includeDependenciesRecursively: false,
          },
        ],
      },
    },
    // index is the library (src/index.ts), with types; manifest is its read-only preview
    // (src/preview.ts), apart so the session hook never loads it; cli is the bin.
    entry: { index: "src/index.ts", manifest: "src/preview.ts", cli: "src/entry.ts" },
    dts: { entry: ["src/index.ts", "src/preview.ts"] },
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
    server: { deps: { inline: ["skillrc", "fleethosts"] } },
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
  // docs/ is a Nuxt app with its own style, checked by its build and Vite Doctor.
  fmt: { ignorePatterns: ["**/dist/**", "docs/**"] },
  lint: {
    ignorePatterns: ["**/dist/**", "docs/**"],
    options: { typeAware: true, typeCheck: false },
    overrides: [
      {
        files: ["src/**"],
        rules: {
          "typescript/no-explicit-any": "error",
          "typescript/no-unnecessary-type-assertion": "error",
          "typescript/no-unnecessary-condition": "error",
        },
      },
    ],
  },
});
