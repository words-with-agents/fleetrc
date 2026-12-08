import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { binProblems } from "../src/bins.ts";
import { loadManifest } from "../src/manifest/load.ts";
import { parseManifest } from "../src/manifest/parse.ts";
import { isWindows, machine } from "./fixture.ts";

const dir = mkdtempSync(join(tmpdir(), "fleetrc-bins-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A PATH folder with `fj`, a link `heavy` to a script that is gone, and no `rg`. */
function binFolder(): string {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "fj"), "#!/bin/sh\n");
  chmodSync(join(bin, "fj"), 0o755);
  symlinkSync(join(dir, "gone", "heavy.sh"), join(bin, "heavy"));
  symlinkSync(join(bin, "fj"), join(bin, "linked"));
  mkdirSync(join(bin, "queue"));
  writeFileSync(join(bin, "script"), "#!/bin/sh\n", { mode: 0o644 });
  return bin;
}

describe.skipIf(isWindows)("bins", () => {
  // Windows makes no symlink without developer mode.
  const bin = isWindows ? "" : binFolder();

  it("says nothing of a command on PATH, and names one that is not, with its fix", () => {
    expect(binProblems([{ name: "fj" }], bin)).toEqual([]);
    expect(binProblems([{ name: "rg", fix: "run `apt install ripgrep`" }], bin)).toEqual([
      "`rg` is not on PATH, and the synced instructions tell agents to run it; run `apt install ripgrep`",
    ]);
  });

  it("names a link to a file that is gone", () => {
    expect(binProblems([{ name: "heavy" }], bin)).toEqual([
      `\`heavy\` is ${join(bin, "heavy")}, a link to a file that is gone, and the synced instructions tell agents to run it`,
    ]);
  });

  it("requires a runnable file and follows symlinks", () => {
    expect(binProblems([{ name: "queue" }, { name: "script" }, { name: "linked" }], bin)).toEqual([
      "`queue` is not on PATH, and the synced instructions tell agents to run it",
      "`script` is not on PATH, and the synced instructions tell agents to run it",
    ]);
  });

  it("takes a later runnable command over an earlier unusable candidate", () => {
    const later = join(dir, "later");
    mkdirSync(later);
    const bins = [{ name: "heavy" }, { name: "queue" }, { name: "script" }];
    for (const { name } of bins) {
      writeFileSync(join(later, name), "#!/bin/sh\n");
      chmodSync(join(later, name), 0o755);
    }
    expect(binProblems(bins, [bin, later].join(delimiter))).toEqual([]);
  });

  it("is listed by doctor and noted by each sync", async () => {
    const m = machine({ scheduler: "empty" });
    const manifest = m.manifest({
      sources: [],
      bins: ["fj", { name: "heavy", fix: "run `npm i -g heavy`" }],
    });
    const env = { PATH: `${bin}:${m.env.PATH}` };
    for (const flags of [[], ["--dry-run"]]) {
      const sync = await m.runWith({ env }, "sync", "--manifest", manifest, ...flags);
      expect(sync.stderr + sync.stdout).toContain("`heavy` is");
      expect(sync.stderr + sync.stdout).not.toContain("`fj`");
    }
    const doctor = await m.runWith({ env }, "doctor", "--manifest", manifest, "--json");
    const checks = JSON.parse(doctor.stdout) as { name: string; ok: boolean; detail: string }[];
    expect(checks.find((check) => check.name === "bins")).toEqual({
      name: "bins",
      ok: false,
      detail: `\`heavy\` is ${join(bin, "heavy")}, a link to a file that is gone, and the synced instructions tell agents to run it; run \`npm i -g heavy\``,
    });
  });
});

describe("the bins field", () => {
  it("takes command names exactly when schema.json does", () => {
    const schema = JSON.parse(readFileSync("schema.json", "utf8")) as {
      $defs: { binName: { pattern: string } };
    };
    for (const name of ["fj", "node.exe", "git-lfs", "", "a b", "./fj", "bin/fj", "a\\b"]) {
      const parserTakes = (() => {
        try {
          parseManifest("m.json", { bins: [name] });
          return true;
        } catch {
          return false;
        }
      })();
      expect(new RegExp(schema.$defs.binName.pattern).test(name), name).toBe(parserTakes);
    }
    expect(() => parseManifest("m.json", { bins: [{ name: "fj", run: "x" }] })).toThrow(
      "bins[0].run is not a bins field",
    );
  });

  it.each([
    { validity: "valid", bins: [{ name: "heavy", fix: "Install heavy" }] },
    { validity: "invalid", bins: ["./queue"] },
  ])("ignores $validity extended bins without dropping the team's sources", async ({ bins }) => {
    const team = mkdtempSync(join(dir, "team-"));
    const root = join(team, "root.json");
    writeFileSync(root, JSON.stringify({ extends: ["./team.json"], bins: ["fj"] }));
    writeFileSync(
      join(team, "team.json"),
      JSON.stringify({ bins, sources: [{ id: "team", npm: "team-skills" }] }),
    );
    const loaded = await loadManifest(root, { offline: true });
    expect(loaded.root.bins).toEqual([{ name: "fj" }]);
    expect(loaded.sources.map(({ id }) => id)).toEqual(["team"]);
    expect(loaded.warnings).toEqual([expect.stringContaining("ignored bins")]);
  });
});
