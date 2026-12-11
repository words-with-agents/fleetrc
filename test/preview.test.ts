// `fleetrc/manifest`: validating and previewing a manifest nobody saved, in this process, with
// this machine's folders and no config.json or state.json.
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  cli,
  clone,
  http,
  machine,
  publishNpm,
  remote,
  serveIndexV2,
  skillMd,
  skills,
  snapshot,
  writeFiles,
} from "./fixture.ts";

type Preview = typeof import("../src/preview.ts");
const preview = (): Promise<Preview> =>
  import(pathToFileURL(join(dirname(cli), "manifest.mjs")).href);

let restore: () => void;
beforeEach(() => {
  restore = () => {};
});
afterEach(() => restore());

/** Runs this process as `m`'s user, so the library sees the machine the CLI tests use. */
function as(m: ReturnType<typeof machine>) {
  const before = { ...process.env };
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, m.env);
  restore = () => {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, before);
  };
}

describe("fleetrc/manifest", () => {
  it("validates every kind of source with the parser the sync uses", async () => {
    const { validateManifest } = await preview();
    const ok = validateManifest({
      sources: [
        { id: "a", git: "https://example.com/a.git", ref: "main" },
        { id: "b", git: "https://example.com/b.git", path: "~/b" },
        { id: "c", npm: "@scope/pkg", registry: "https://registry.example.com" },
        { id: "d", index: "https://example.com" },
        { id: "e", local: "./skills" },
      ],
    });
    expect(ok.ok && ok.manifest.sources.map((source) => source.kind)).toEqual([
      "git",
      "clone",
      "npm",
      "index",
      "local",
    ]);
    for (const [raw, error] of [
      [{ sources: [{ id: "a", git: "x", npm: "y" }] }, "sources[0]"],
      [{ sources: [{ id: "a" }] }, "sources[0]"],
      [{ sources: [{ git: "x" }, { git: "x" }] }, "sources"],
      [
        {
          sources: [
            { id: "a", local: "." },
            { id: "A", local: "." },
          ],
        },
        "differ only by case",
      ],
      [{ sources: [{ id: "a", index: "x", path: "p" }] }, "sources[0]"],
      [{ colour: 1 }, "not a manifest field"],
    ] as const) {
      const result = validateManifest(raw);
      expect(result.ok).toBe(false);
      expect(!result.ok && result.error).toContain(error);
    }
  });

  it("previews every source kind without installing skills or changing the manifest", async () => {
    const m = machine();
    as(m);
    const git = remote(m, "git", skills("skills/", "from-git", "shared"));
    const work = remote(m, "work", skills("skills/", "from-clone"));
    clone(m, work, "work");
    const local = join(m.root, "local");
    writeFiles(local, { ...skills("", "from-local", "shared") });
    const site = await http();
    publishNpm(site, "test-skills", { "1.0.0": skills("skills/", "from-npm") }, "1.0.0");
    serveIndexV2(site, [{ name: "from-index", files: { "SKILL.md": skillMd("from-index") } }]);
    const before = snapshot(m.root);
    const { previewManifest } = await preview();
    const report = await previewManifest(
      {
        agents: ["claude-code"],
        sources: [
          { id: "git", git: git.url },
          { id: "work", git: work.url, path: m.at("work") },
          { id: "local", local, skills: "*" },
          { id: "pkg", npm: "test-skills", registry: site.url },
          { id: "site", index: site.url },
        ],
      },
      { base: m.root },
    );
    expect(report.errors).toEqual([]);
    expect(report.skills.added.sort()).toEqual([
      "from-clone",
      "from-git",
      "from-index",
      "from-local",
      "from-npm",
      "shared",
    ]);
    expect(report.shadowed).toEqual([{ skill: "shared", winner: "git", loser: "local" }]);
    expect(report.sources.map((source) => source.id)).toEqual([
      "git",
      "work",
      "local",
      "pkg",
      "site",
    ]);
    expect(snapshot(m.root)).toEqual(before);
    expect(existsSync(m.stateDir)).toBe(false);
    expect(existsSync(m.at(".claude", "skills", "from-git"))).toBe(false);
  });

  it("keeps the extended manifest trust boundary and throws on an invalid manifest", async () => {
    const m = machine();
    as(m);
    const team = join(m.root, "team", "manifest.json");
    mkdirSync(dirname(team), { recursive: true });
    writeFiles(dirname(team), {
      "manifest.json": JSON.stringify({
        hooks: [{ run: "touch pwned" }],
        sources: [{ id: "folder", local: "." }],
      }),
    });
    const { previewManifest } = await preview();
    const report = await previewManifest(
      { agents: ["claude-code"], extends: [{ manifest: team }] },
      { base: m.root },
    );
    expect(report.hooks).toEqual([]);
    expect(report.warnings.join("\n")).toContain("only the root manifest");
    await expect(previewManifest({ sources: [{ id: "a" }] })).rejects.toThrow("sources[0]");
  });
});
