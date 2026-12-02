// Breaks found by running real agents (Claude Code, Codex, Gemini CLI, OpenCode, Copilot CLI, Grok,
// Goose, Amp) against the folders fleetrc links. Each case states what a user should get; they
// fail until the matching fix lands.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  readFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import type { FleetrcReport } from "../src/report-format.ts";
import {
  type Machine,
  isLink,
  isWindows,
  linkOf,
  machine,
  read,
  remote,
  skillMd,
  skills,
  writeFiles,
} from "./fixture.ts";

const names = (dir: string) =>
  existsSync(dir) ? readdirSync(dir).filter((n) => !n.startsWith(".")) : [];

const isFile = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

/**
 * Skills whose SKILL.md is a link, as people keep one text for two skills: `rel` links to a file in
 * its own folder, `shared` to one elsewhere in the repository, `abs` by absolute path.
 */
function linkedSkillMds(m: Machine, dir: string) {
  writeFiles(dir, {
    "skills/rel/body.md": skillMd("rel"),
    "docs/shared.md": skillMd("shared"),
    "skills/plain/SKILL.md": skillMd("plain"),
  });
  mkdirSync(join(dir, "skills/shared"), { recursive: true });
  mkdirSync(join(dir, "skills/abs"), { recursive: true });
  writeFiles(m.root, { "elsewhere/abs.md": skillMd("abs") });
  symlinkSync("body.md", join(dir, "skills/rel/SKILL.md"), "file");
  symlinkSync(join("..", "..", "docs", "shared.md"), join(dir, "skills/shared/SKILL.md"), "file");
  symlinkSync(join(m.root, "elsewhere/abs.md"), join(dir, "skills/abs/SKILL.md"), "file");
}

describe("agents", () => {
  // Gemini CLI 0.68 reads both ~/.gemini/skills and ~/.agents/skills. When a name is in both, it
  // shows "Skill conflict detected: ... is overriding the same skill" once per skill on every start.
  // `npx skills add -g` installs Gemini's skills only into ~/.agents/skills for this reason.
  it("A1. Gemini CLI sees each skill once when Codex is also linked", async () => {
    const m = machine();
    const vendor = remote(m, "vendor", skills("skills/", "alpha", "beta"));
    const manifest = m.manifest({
      agents: ["codex", "gemini-cli"],
      sources: [{ id: "vendor", git: vendor.url }],
    });
    const init = await m.run("init", manifest, "--no-hooks");
    expect(init.code, init.stderr).toBe(0);
    const canonical = names(m.at(".agents/skills"));
    expect(canonical).toEqual(["alpha", "beta"]);
    const both = names(m.at(".gemini/skills")).filter((name) => canonical.includes(name));
    expect(both).toEqual([]);
  });

  // Before 0.0.1, fleetrc linked every skill into Gemini's own folder as well.
  it("A1b. sync removes the links it made in Gemini's own folder once ~/.agents/skills holds them", async () => {
    const m = machine();
    const vendor = remote(m, "vendor", skills("skills/", "alpha", "beta"));
    const sources = [{ id: "vendor", git: vendor.url }];
    const manifest = m.manifest({ agents: ["gemini-cli"], sources });
    expect((await m.run("init", manifest, "--no-hooks")).code).toBe(0);
    expect(names(m.at(".gemini/skills"))).toEqual(["alpha", "beta"]);
    writeFiles(m.at(".gemini/skills"), { "mine/SKILL.md": skillMd("mine") });

    m.manifest({ agents: ["codex", "gemini-cli"], sources });
    const report = await m.json("sync");
    expect(report.ok, report.errors.join("\n")).toBe(true);
    expect(names(m.at(".agents/skills"))).toEqual(["alpha", "beta"]);
    // Gemini's own skill stays; the links and fleetrc's record of them go.
    expect(readdirSync(m.at(".gemini/skills"))).toEqual(["mine"]);
    expect(report.targets.find((t) => t.dir === m.at(".gemini/skills"))?.removed).toEqual([
      "alpha",
      "beta",
    ]);
    expect((await m.run("sync")).stdout).toMatch(/^fleetrc: linked 2 skills into 1 folder$/m);
  });

  it("keeps a skill in the shared folder while Gemini's own folder cannot take it", async () => {
    const m = machine();
    const vendor = remote(m, "vendor", skills("skills/", "blocked", "moved"));
    const sources = [{ id: "vendor", git: vendor.url }];
    const manifest = m.manifest({ agents: ["codex", "gemini-cli"], sources });
    const init = await m.run("init", manifest, "--no-hooks");
    expect(init.code, init.stderr).toBe(0);
    expect(names(m.at(".agents/skills"))).toEqual(["blocked", "moved"]);
    const blocked = m.at(".gemini/skills/blocked");
    mkdirSync(blocked, { recursive: true });

    m.manifest({ agents: ["gemini-cli"], sources });
    await m.json("sync");
    expect(existsSync(m.at(".agents/skills/blocked/SKILL.md"))).toBe(true);
    expect(existsSync(m.at(".agents/skills/moved"))).toBe(false);
    expect(existsSync(m.at(".gemini/skills/moved/SKILL.md"))).toBe(true);

    rmSync(blocked, { recursive: true });
    const retried = await m.json("sync");
    expect(retried.ok, retried.errors.join("\n")).toBe(true);
    expect(existsSync(m.at(".gemini/skills/blocked/SKILL.md"))).toBe(true);
    expect(existsSync(m.at(".agents/skills/blocked"))).toBe(false);
  });

  it("keeps a skill in the folder ~/.agents/skills links to while Gemini's own folder cannot take it", async () => {
    const m = machine();
    const vendor = remote(m, "vendor", skills("skills/", "blocked", "moved"));
    const sources = [{ id: "vendor", git: vendor.url }];
    mkdirSync(m.at(".claude/skills"), { recursive: true });
    mkdirSync(m.at(".agents"), { recursive: true });
    rmSync(m.at(".agents/skills"), { recursive: true, force: true });
    symlinkSync(m.at(".claude/skills"), m.at(".agents/skills"), isWindows ? "junction" : "dir");
    const manifest = m.manifest({ agents: ["codex", "gemini-cli"], sources });
    const init = await m.run("init", manifest, "--no-hooks");
    expect(init.code, init.stderr).toBe(0);
    expect(names(m.at(".claude/skills"))).toEqual(["blocked", "moved"]);
    const blocked = m.at(".gemini/skills/blocked");
    mkdirSync(blocked, { recursive: true });

    m.manifest({ agents: ["gemini-cli"], sources });
    await m.json("sync");
    expect(existsSync(m.at(".claude/skills/blocked/SKILL.md"))).toBe(true);
    expect(existsSync(m.at(".claude/skills/moved"))).toBe(false);
    expect(existsSync(m.at(".gemini/skills/moved/SKILL.md"))).toBe(true);

    rmSync(blocked, { recursive: true });
    const retried = await m.json("sync");
    expect(retried.ok, retried.errors.join("\n")).toBe(true);
    expect(existsSync(m.at(".gemini/skills/blocked/SKILL.md"))).toBe(true);
    expect(existsSync(m.at(".claude/skills/blocked"))).toBe(false);
  });

  it("keeps a skill in the shared folder that a link in another agent's parent folder also reaches", async () => {
    const m = machine();
    const vendor = remote(m, "vendor", skills("skills/", "blocked", "moved"));
    const sources = [{ id: "vendor", git: vendor.url }];
    rmSync(m.at(".config/opencode"), { recursive: true, force: true });
    mkdirSync(m.at(".agents/skills"), { recursive: true });
    mkdirSync(m.at(".config"), { recursive: true });
    symlinkSync(m.at(".agents"), m.at(".config/opencode"), isWindows ? "junction" : "dir");
    const manifest = m.manifest({ agents: ["codex", "gemini-cli"], sources });
    const init = await m.run("init", manifest, "--no-hooks");
    expect(init.code, init.stderr).toBe(0);
    expect(names(m.at(".agents/skills"))).toEqual(["blocked", "moved"]);
    const blocked = m.at(".gemini/skills/blocked");
    mkdirSync(blocked, { recursive: true });

    m.manifest({ agents: ["gemini-cli"], sources });
    await m.json("sync");
    expect(existsSync(m.at(".agents/skills/blocked/SKILL.md"))).toBe(true);
    expect(existsSync(m.at(".agents/skills/moved"))).toBe(false);
    expect(existsSync(m.at(".gemini/skills/moved/SKILL.md"))).toBe(true);

    rmSync(blocked, { recursive: true });
    const retried = await m.json("sync");
    expect(retried.ok, retried.errors.join("\n")).toBe(true);
    expect(existsSync(m.at(".gemini/skills/blocked/SKILL.md"))).toBe(true);
    expect(existsSync(m.at(".agents/skills/blocked"))).toBe(false);
  });

  it.each(["link", "repointed link", "copy"])(
    "keeps Grok's former %s while migration is blocked",
    async (kind) => {
      const m = machine();
      const vendor = remote(m, "vendor", skills("skills/", "blocked", "moved"));
      const sources = [{ id: "vendor", git: vendor.url }];
      const manifest = m.manifest({ agents: ["grok"], sources });
      const init = await m.run(
        "init",
        manifest,
        "--no-hooks",
        ...(kind === "copy" ? ["--copy"] : []),
      );
      expect(init.code, init.stderr).toBe(0);
      expect(names(m.at(".grok/skills"))).toEqual(["blocked", "moved"]);
      const blocked = m.at(".agents/skills/blocked");
      mkdirSync(blocked, { recursive: true });
      const former = m.at(".grok/skills/blocked");
      if (kind === "repointed link") {
        const personal = m.at("personal/blocked");
        writeFiles(personal, { "SKILL.md": skillMd("blocked", "Personal copy") });
        unlinkSync(former);
        symlinkSync(personal, former, isWindows ? "junction" : "dir");
      }
      const target = kind === "copy" ? undefined : linkOf(former);

      m.manifest({ agents: ["codex", "grok"], sources });
      const report = await m.json("sync", "--no-copy");
      expect(report.ok, report.errors.join("\n")).toBe(true);
      expect(existsSync(join(former, "SKILL.md"))).toBe(true);
      if (target === undefined) expect(isLink(former)).toBe(false);
      else expect(linkOf(former)).toBe(target);
      expect(existsSync(m.at(".grok/skills/moved"))).toBe(false);
      expect(existsSync(m.at(".agents/skills/moved/SKILL.md"))).toBe(true);

      rmSync(blocked, { recursive: true });
      const retried = await m.json("sync");
      expect(retried.ok, retried.errors.join("\n")).toBe(true);
      expect(existsSync(m.at(".agents/skills/blocked/SKILL.md"))).toBe(true);
      expect(existsSync(former)).toBe(kind === "repointed link");
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    "leaves a copy in Grok's former folder while the folder is read-only, and removes it after",
    async () => {
      const m = machine();
      const vendor = remote(m, "vendor", skills("skills/", "moved"));
      const sources = [{ id: "vendor", git: vendor.url }];
      const manifest = m.manifest({ agents: ["grok"], sources });
      const init = await m.run("init", manifest, "--no-hooks", "--copy");
      expect(init.code, init.stderr).toBe(0);
      const former = m.at(".grok/skills");
      const record = readdirSync(former).find((name) => name.startsWith("."))!;
      const recorded = read(join(former, record));

      m.manifest({ agents: ["codex", "grok"], sources });
      // Windows ignores a folder's read-only mode; an access list that denies writing and
      // deleting in it makes it read-only there.
      const icacls = (...args: string[]) =>
        execFileSync("icacls", [former, ...args], { stdio: "pipe" });
      if (isWindows) icacls("/deny", "*S-1-1-0:(WD,AD,WEA,WA,DE,DC)");
      else chmodSync(former, 0o555);
      try {
        // A dry run says what the sync is about to say, and lists nothing as removed. On Windows
        // it asks for the read-only attribute alone, which an access list does not set.
        if (!isWindows) {
          const preview = await m.json("sync", "--no-copy", "--dry-run");
          expect(preview.ok).toBe(false);
          expect(preview.errors.join("\n")).toContain(".grok/skills/moved");
          expect(preview.targets.flatMap((target) => target.removed)).toEqual([]);
        }
        const blocked = await m.json("sync", "--no-copy");
        expect(blocked.ok).toBe(false);
        expect(blocked.errors.join("\n")).toMatch(/\.grok[\\/]skills/);
        // The copy's own folder is writable, so removing it would empty it and then fail.
        expect(read(join(former, "moved", "SKILL.md"))).toBe(skillMd("moved"));
        expect(read(join(former, record))).toBe(recorded);
      } finally {
        if (isWindows) icacls("/remove:d", "*S-1-1-0");
        else chmodSync(former, 0o755);
      }

      const retried = await m.json("sync");
      expect(retried.ok, retried.errors.join("\n")).toBe(true);
      expect(names(former)).toEqual([]);
      expect(existsSync(join(former, record))).toBe(false);
    },
  );

  it.skipIf(isWindows || process.getuid?.() === 0)(
    "reports no error for Grok's read-only former folder whose only skill stays",
    async () => {
      const m = machine();
      const vendor = remote(m, "vendor", skills("skills/", "blocked"));
      const sources = [{ id: "vendor", git: vendor.url }];
      const manifest = m.manifest({ agents: ["grok"], sources });
      const init = await m.run("init", manifest, "--no-hooks", "--copy");
      expect(init.code, init.stderr).toBe(0);
      const former = m.at(".grok/skills");
      mkdirSync(m.at(".agents/skills/blocked"), { recursive: true });

      m.manifest({ agents: ["codex", "grok"], sources });
      chmodSync(former, 0o555);
      try {
        for (const flag of ["--dry-run", "--no-copy"]) {
          const report = await m.json("sync", flag);
          expect(report.ok, report.errors.join("\n")).toBe(true);
          expect(read(join(former, "blocked", "SKILL.md"))).toBe(skillMd("blocked"));
        }
      } finally {
        chmodSync(former, 0o755);
      }
    },
  );

  it.skipIf(isWindows || process.getuid?.() === 0)(
    "puts a former Grok copy it cannot delete back under its name",
    async () => {
      const m = machine();
      const vendor = remote(m, "vendor", skills("skills/", "moved"));
      const sources = [{ id: "vendor", git: vendor.url }];
      const manifest = m.manifest({ agents: ["grok"], sources });
      const init = await m.run("init", manifest, "--no-hooks", "--copy");
      expect(init.code, init.stderr).toBe(0);
      const former = m.at(".grok/skills");
      const record = readdirSync(former).find((name) => name.startsWith("."))!;
      const recorded = read(join(former, record));

      m.manifest({ agents: ["codex", "grok"], sources });
      // The folder lets the copy be renamed; the copy does not let its files go.
      chmodSync(join(former, "moved"), 0o555);
      try {
        expect((await m.json("sync", "--no-copy")).ok).toBe(false);
        expect(readdirSync(former).sort()).toEqual([record, "moved"].sort());
        expect(read(join(former, "moved", "SKILL.md"))).toBe(skillMd("moved"));
        expect(read(join(former, record))).toBe(recorded);
      } finally {
        chmodSync(join(former, "moved"), 0o755);
      }

      const retried = await m.json("sync");
      expect(retried.ok, retried.errors.join("\n")).toBe(true);
      expect(readdirSync(former)).toEqual([]);
    },
  );

  it("removes a former Grok copy whose name is as long as a name can be", async () => {
    const m = machine();
    const name = "n".repeat(255);
    const folder = m.at("mine");
    writeFiles(folder, { [`skills/${name}/SKILL.md`]: skillMd(name) });
    const sources = [{ id: "mine", local: folder, skills: "skills/*" }];
    const manifest = m.manifest({ agents: ["grok"], sources });
    const init = await m.run("init", manifest, "--no-hooks", "--copy");
    expect(init.code, init.stdout + init.stderr).toBe(0);
    expect(names(m.at(".grok/skills"))).toEqual([name]);

    m.manifest({ agents: ["codex", "grok"], sources });
    const report = await m.json("sync", "--no-copy");
    expect(report.ok, report.errors.join("\n")).toBe(true);
    expect(readdirSync(m.at(".grok/skills"))).toEqual([]);
  });

  it("leaves a folder of the user's alone whatever its name while it removes a former Grok copy", async () => {
    const m = machine();
    const folder = m.at("mine");
    writeFiles(folder, { "skills/note/SKILL.md": skillMd("note") });
    const sources = [{ id: "mine", local: folder, skills: "skills/*" }];
    const manifest = m.manifest({ agents: ["grok"], sources });
    const init = await m.run("init", manifest, "--no-hooks", "--copy");
    expect(init.code, init.stdout + init.stderr).toBe(0);
    writeFiles(m.at(".grok/skills"), { ".pruning-/mine.txt": "mine" });

    m.manifest({ agents: ["codex", "grok"], sources });
    const report = await m.json("sync", "--no-copy");
    expect(report.ok, report.errors.join("\n")).toBe(true);
    expect(readdirSync(m.at(".grok/skills"))).toEqual([".pruning-"]);
    expect(readFileSync(m.at(".grok/skills/.pruning-/mine.txt"), "utf8")).toBe("mine");
  });

  /** A former Grok copy as a sync leaves it when it is stopped right after moving the copy aside. */
  async function stoppedMidRemoval() {
    const m = machine();
    const folder = m.at("mine");
    writeFiles(folder, { "skills/note/SKILL.md": skillMd("note") });
    const sources = [{ id: "mine", local: folder, skills: "skills/*" }];
    const manifest = m.manifest({ agents: ["grok"], sources });
    const init = await m.run("init", manifest, "--no-hooks", "--copy");
    expect(init.code, init.stdout + init.stderr).toBe(0);
    const former = m.at(".grok/skills");
    const record = join(
      former,
      readdirSync(former).find((name) => name.endsWith(".json"))!,
    );
    const links = JSON.parse(readFileSync(record, "utf8"));
    links.links.note.pruneAside = ".pruning-Ab12Cd";
    writeFiles(former, { [record.slice(former.length + 1)]: JSON.stringify(links) });
    mkdirSync(join(former, ".pruning-Ab12Cd"));
    renameSync(join(former, "note"), join(former, ".pruning-Ab12Cd", "copy"));
    m.manifest({ agents: ["codex", "grok"], sources });
    return { m, former, record };
  }

  it("finishes removing a former Grok copy that a stopped sync left moved aside", async () => {
    const { m, former } = await stoppedMidRemoval();

    const preview = await m.json<FleetrcReport>("sync", "--no-copy", "--dry-run");
    expect(preview.ok, preview.errors.join("\n")).toBe(true);
    expect(existsSync(join(former, ".pruning-Ab12Cd", "copy", "SKILL.md"))).toBe(true);

    const report = await m.json<FleetrcReport>("sync", "--no-copy");
    expect(report.ok, report.errors.join("\n")).toBe(true);
    expect(readdirSync(former)).toEqual([]);
  });

  it.skipIf(isWindows || process.getuid?.() === 0)(
    "reports a read-only former removal record when resuming cleanup",
    async () => {
      const { m, former, record } = await stoppedMidRemoval();
      const staged = join(former, ".pruning-Ab12Cd", "copy", "SKILL.md");
      const before = readFileSync(record, "utf8");
      chmodSync(former, 0o555);
      try {
        const preview = await m.run("sync", "--no-copy", "--dry-run", "--json");
        expect(readFileSync(staged, "utf8")).toBe(skillMd("note"));
        expect(readFileSync(record, "utf8")).toBe(before);

        const actual = await m.run("sync", "--no-copy", "--json");
        expect(actual.code).toBe(1);
        const cleanup: FleetrcReport = JSON.parse(actual.stdout);
        expect(cleanup.errors.join("\n")).toContain(".fleetrc-manifest.json");
        expect(existsSync(staged)).toBe(false);
        expect(readFileSync(record, "utf8")).toBe(before);

        expect(preview.code, preview.stdout + preview.stderr).toBe(actual.code);
        const planned: FleetrcReport = JSON.parse(preview.stdout);
        expect(planned.errors.join("\n")).toContain(".fleetrc-manifest.json");

        const retry = await m.json<FleetrcReport>("sync", "--no-copy", "--dry-run");
        expect(retry.ok).toBe(false);
        expect(retry.errors.join("\n")).toContain(".fleetrc-manifest.json");
        expect(readFileSync(record, "utf8")).toBe(before);
      } finally {
        chmodSync(former, 0o755);
      }
      const recovered = await m.json<FleetrcReport>("sync", "--no-copy");
      expect(recovered.ok, recovered.errors.join("\n")).toBe(true);
      expect(existsSync(record)).toBe(false);
    },
  );

  it("puts a moved-aside former Grok copy back under its name when it holds something new", async () => {
    const { m, former } = await stoppedMidRemoval();
    writeFiles(join(former, ".pruning-Ab12Cd", "copy"), { "mine.txt": "mine" });

    const report = await m.json<FleetrcReport>("sync", "--no-copy");
    expect(report.ok, report.errors.join("\n")).toBe(true);
    expect(JSON.stringify(report)).toContain("changed since");
    expect(readdirSync(former)).toEqual(["note"]);
    expect(readFileSync(join(former, "note", "mine.txt"), "utf8")).toBe("mine");
    expect(existsSync(join(former, "note", "SKILL.md"))).toBe(true);
  });

  it("leaves what took the name since, when it finishes a removal a stopped sync began", async () => {
    const { m, former } = await stoppedMidRemoval();
    // The same skill again, put there by hand: the record is for the copy that was moved.
    writeFiles(former, { "note/SKILL.md": skillMd("note") });

    const report = await m.json("sync", "--no-copy");
    expect(report.ok, report.errors.join("\n")).toBe(true);
    expect(readdirSync(former)).toEqual(["note"]);
    expect(readFileSync(join(former, "note", "SKILL.md"), "utf8")).toBe(skillMd("note"));
  });

  it("puts a moved-aside former Grok copy back while Grok still needs it there", async () => {
    const { m, former } = await stoppedMidRemoval();
    // A folder of the user's own blocks the replacement, so the former copy is the one in use.
    mkdirSync(m.at(".agents/skills/note"), { recursive: true });

    const report = await m.json("sync", "--no-copy");
    expect(report.errors.join("\n")).not.toContain(".grok");
    expect(names(former)).toEqual(["note"]);
    expect(readFileSync(join(former, "note", "SKILL.md"), "utf8")).toBe(skillMd("note"));
    expect(readdirSync(former).some((name) => name.startsWith(".pruning-"))).toBe(false);
  });

  it("puts back a former copy whose rename was interrupted, and keeps it while migration is blocked", async () => {
    const m = machine();
    const vendor = remote(m, "vendor", skills("skills/", "blocked"));
    const sources = [{ id: "vendor", git: vendor.url }];
    const manifest = m.manifest({ agents: ["grok"], sources });
    const init = await m.run("init", manifest, "--no-hooks", "--copy");
    expect(init.code, init.stderr).toBe(0);
    const former = m.at(".grok/skills/blocked");
    const record = readdirSync(m.at(".grok/skills")).find((name) => name.startsWith("."))!;
    const edited = `${skillMd("blocked")}\nMy own line.\n`;
    writeFiles(former, { "SKILL.md": edited });
    // A rename that changes only the name's case goes through this name, and stopped there.
    renameSync(former, `${former}.2147483647.rename`);
    mkdirSync(m.at(".agents/skills/blocked"), { recursive: true });

    m.manifest({ agents: ["codex", "grok"], sources });
    await m.run("sync", "--dry-run");
    expect(existsSync(former)).toBe(false);
    await m.json("sync", "--no-copy");
    expect(read(join(former, "SKILL.md"))).toBe(edited);
    expect(read(m.at(".grok/skills", record))).toContain('"blocked"');
  });

  // On Linux and macOS two leading slashes are one root, not a Windows network share.
  it.skipIf(isWindows)(
    "resolves an XDG_CONFIG_HOME with two leading slashes and .. as the system does",
    async () => {
      const m = machine();
      const vendor = remote(m, "vendor", skills("skills/", "alpha"));
      // Read as a share, `//a/b` would be a root that `..` cannot climb out of.
      const [, a, b, ...rest] = m.root.split("/");
      m.env.XDG_CONFIG_HOME = `//${a}/${b}/../${[b, ...rest, "expected"].join("/")}`;
      const manifest = m.manifest({
        agents: ["opencode"],
        sources: [{ id: "vendor", git: vendor.url }],
      });
      const init = await m.run("init", manifest, "--no-hooks");
      expect(init.code, init.stderr).toBe(0);
      expect(names(join(m.root, "expected", "opencode", "skills"))).toEqual(["alpha"]);
      expect(existsSync(join("/", a!, b!, b!))).toBe(false);
    },
  );

  // A folder that is another path to ~/.agents/skills is not a former target to empty.
  it("A1c. sync leaves ~/.agents/skills alone when an agent's own folder leads to it", async () => {
    const m = machine();
    const vendor = remote(m, "vendor", skills("skills/", "alpha"));
    rmSync(m.at(".config/opencode"), { recursive: true });
    mkdirSync(m.at(".agents/skills"), { recursive: true });
    symlinkSync(m.at(".agents"), m.at(".config/opencode"), isWindows ? "junction" : "dir");
    const manifest = m.manifest({
      agents: ["codex", "opencode"],
      sources: [{ id: "vendor", git: vendor.url }],
    });
    expect((await m.run("init", manifest, "--no-hooks")).code).toBe(0);
    expect((await m.run("sync")).code).toBe(0);
    expect(isLink(m.at(".agents/skills/alpha"))).toBe(true);
    expect(linkOf(m.at(".agents/skills/alpha"))).toBe(
      join(m.stateDir, "store", "vendor", "live", "alpha"),
    );
  });

  // Codex and Cursor list no skill whose SKILL.md is a link, and say nothing about it.
  it("A3. a fetched skill whose SKILL.md is a link is stored with the file itself", async () => {
    const m = machine();
    const vendor = remote(m, "vendor", { "README.md": "vendor\n" });
    linkedSkillMds(m, vendor.work);
    m.git(vendor.work, "add", "-A");
    m.git(vendor.work, "commit", "--quiet", "-m", "links");
    m.git(vendor.work, "push", "--quiet", "origin", "main");
    const manifest = m.manifest({
      agents: ["codex"],
      sources: [{ id: "vendor", git: vendor.url, skills: "skills/*" }],
    });
    const init = await m.run("init", manifest, "--no-hooks");
    expect(init.code, init.stderr).toBe(0);
    // A link that leaves the source would copy a file of this machine into the store.
    expect(init.stdout).toContain(
      'vendor: skipped the skill "abs": its SKILL.md links to a file outside the source',
    );
    expect(names(m.at(".agents/skills"))).toEqual(["plain", "rel", "shared"]);
    for (const name of ["plain", "rel", "shared"]) {
      const file = m.at(".agents/skills", name, "SKILL.md");
      expect(isFile(file), name).toBe(true);
      expect(read(file)).toBe(skillMd(name));
    }
    const again = await m.json("sync");
    expect(again.skills.updated).toEqual([]);
    expect(again.edited).toEqual([]);
  });

  it("A3b. sync warns that Codex and Cursor won't load a skill linked in place whose SKILL.md is a link", async () => {
    const m = machine();
    const folder = join(m.root, "mine");
    linkedSkillMds(m, folder);
    const manifest = m.manifest({
      agents: ["claude-code", "codex", "cursor"],
      sources: [{ id: "mine", local: folder, skills: "skills/*" }],
    });
    const init = await m.run("init", manifest, "--no-hooks");
    expect(init.code, init.stderr).toBe(0);
    expect(names(m.at(".agents/skills"))).toEqual(["abs", "plain", "rel", "shared"]);
    const report = await m.json("sync");
    const warned = report.warnings.filter((warning) => warning.includes("SKILL.md is a symlink"));
    expect(warned.map((warning) => warning.split(":")[1]!.trim())).toEqual([
      "Codex and Cursor won't load abs",
      "Codex and Cursor won't load rel",
      "Codex and Cursor won't load shared",
    ]);
    // Claude Code follows the link, so a manifest for it alone has nothing to warn about.
    m.manifest({
      agents: ["claude-code"],
      sources: [{ id: "mine", local: folder, skills: "skills/*" }],
    });
    const claude = await m.json("sync");
    expect(claude.warnings.filter((warning) => warning.includes("SKILL.md"))).toEqual([]);
  });

  it("A3c. sync --copy copies a linked SKILL.md as a file, and the next --copy changes nothing", async () => {
    const m = machine();
    const folder = join(m.root, "mine");
    linkedSkillMds(m, folder);
    const manifest = m.manifest({
      agents: ["codex"],
      sources: [{ id: "mine", local: folder, skills: "skills/*" }],
    });
    expect((await m.run("init", manifest, "--no-hooks")).code).toBe(0);
    const copied = await m.json("sync", "--copy");
    expect(copied.warnings.filter((warning) => warning.includes("SKILL.md"))).toEqual([]);
    for (const name of ["abs", "plain", "rel", "shared"]) {
      const file = m.at(".agents/skills", name, "SKILL.md");
      expect(isFile(file), name).toBe(true);
      expect(read(file)).toBe(skillMd(name));
    }
    const again = await m.json<{ targets: { replaced: string[]; warnings: string[] }[] }>(
      "sync",
      "--copy",
    );
    expect(again.targets.flatMap((target) => target.replaced)).toEqual([]);
    expect(again.targets.flatMap((target) => target.warnings)).toEqual([]);
  });

  // `skills` reads these to find an agent's folder. The timer runs without the shell's profile, so
  // without them it links ~/.grok/skills while Grok reads $GROK_HOME/skills.
  it.each([
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "GROK_HOME",
    "VIBE_HOME",
    "HERMES_HOME",
    "AUTOHAND_HOME",
    "SARVAM_HOME",
    "REASONIX_HOME",
  ])("A2. the timer keeps %s, which places an agent's skills folder", async (key) => {
    const { timerEnv } = await import("../src/selfinstall.ts");
    const saved = process.env[key];
    process.env[key] = "/somewhere/else";
    try {
      // CODEX_HOME is kept as the agent reads it: on Windows a rooted path gets this folder's drive.
      const kept =
        key === "CODEX_HOME" ? resolve("/somewhere/else").replaceAll("\\", "/") : "/somewhere/else";
      expect(timerEnv(undefined, process.execPath)[key]).toBe(kept);
    } finally {
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    }
  });

  it("keeps relocated profiles when a background sync starts in the state directory", async () => {
    const m = machine();
    const folder = join(m.root, "source");
    const env = {
      CLAUDE_CONFIG_DIR: "claude-profile",
      GEMINI_CLI_HOME: "gemini-profile",
      COPILOT_HOME: "~/copilot-profile",
      PI_CODING_AGENT_DIR: "pi-profile",
    };
    const foreground = { env, cwd: m.root };
    const file = "skills/one/SKILL.md";
    const hook = "skills/fleetrc/hooks/hooks.json";
    writeFiles(folder, {
      [file]: skillMd("one"),
      "hooks.json": JSON.stringify({
        hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "echo one" }] }] },
      }),
    });
    const manifest = m.manifest({
      agents: ["claude-code", "gemini-cli", "github-copilot", "pi"],
      sources: [
        {
          id: "local",
          local: folder,
          skills: "skills/*",
          agentHooks: { "claude-code": "hooks.json" },
        },
      ],
    });
    const init = await m.runWith(foreground, "init", manifest, "--copy");
    expect(init.code, init.stderr).toBe(0);
    const profiles = [
      m.at("claude-profile"),
      join(m.root, "gemini-profile/.gemini"),
      m.at("copilot-profile"),
      m.at("pi-profile"),
    ];
    for (const profile of profiles) expect(read(join(profile, file))).toBe(skillMd("one"));
    expect(read(join(profiles[0]!, hook))).toContain("echo one");
    expect(read(m.at("claude-profile/settings.json"))).toContain("SessionStart");
    const backgroundEnv = JSON.parse(read(join(m.stateDir, "hook-env.json"))) as NodeJS.ProcessEnv;
    const changed = skillMd("one") + "\nUpdated.\n";
    writeFiles(folder, { [file]: changed });
    const sync = await m.runWith({ env: backgroundEnv, cwd: m.stateDir }, "sync", "--copy");
    expect(sync.code, sync.stderr).toBe(0);
    for (const profile of profiles) expect(read(join(profile, file))).toBe(changed);
    for (const profile of [".claude", ".gemini", ".copilot", ".pi/agent"])
      expect(existsSync(m.at(profile, file))).toBe(false);
    expect(existsSync(join(m.root, "claude-profile"))).toBe(false);
    expect(existsSync(join(m.stateDir, "gemini-profile"))).toBe(false);
  });
});
