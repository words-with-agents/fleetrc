// The published tarball, installed the way `npx fleetrc` gets it.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { isWindows, machine, remote, skills, version } from "./fixture.ts";

describe("packed tarball", () => {
  it("installs, prints its version, and plans an init", async () => {
    const m = machine();
    const npm = (cwd: string, ...args: string[]) =>
      execFileSync(isWindows ? "npm.cmd" : "npm", args, {
        cwd,
        env: { ...m.env, npm_config_cache: join(m.root, "npm-cache") },
        encoding: "utf8",
        shell: isWindows,
      });
    const out = join(m.root, "pack");
    mkdirSync(out);
    npm(resolve("."), "pack", "--ignore-scripts", "--pack-destination", out);
    const tarball = readdirSync(out).find((file) => file.endsWith(".tgz"))!;
    expect(tarball).toBe(`fleetrc-${version}.tgz`);
    const project = join(m.root, "project");
    mkdirSync(project);
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "smoke", private: true }));
    npm(project, "install", "--no-audit", "--no-fund", "--offline", join(out, tarball));
    // Bundled: the package installs no dependencies.
    expect(
      readdirSync(join(project, "node_modules")).filter((name) => !name.startsWith(".")),
    ).toEqual(["fleetrc"]);

    // The core (skillrc, fleethosts, whohosts) are bundled in, types too: no
    // file imports them at run time, statically or with import().
    const dist = join(project, "node_modules", "fleetrc", "dist");
    const specifiers = readdirSync(dist)
      .filter((name) => /\.m?[jt]s$/.test(name))
      .flatMap((file) =>
        [
          ...readFileSync(join(dist, file), "utf8").matchAll(
            /(?:\bfrom|\bimport|\brequire)\s*\(?\s*(["'`])([^"'`]+)\1/g,
          ),
        ].map((match) => `${file}: ${match[2]}`),
      );
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((found) => /: (?:whohosts|skillrc|fleethosts)/.test(found))).toEqual(
      [],
    );
    // `skills` comes in skillrc's sync entry, and fleetrc imports it only from there: its
    // agent table is in the build once.
    const agentTable = readdirSync(dist)
      .filter((file) => file.endsWith(".mjs"))
      .filter((file) =>
        readFileSync(join(dist, file), "utf8").includes('displayName: "Claude Code"'),
      );
    expect(readdirSync(join(dist, "third-party")).sort()).toEqual(["nostics", "skills", "yaml"]);
    expect(agentTable).toHaveLength(1);

    // tar, smol-toml and cron-schedule stay deduplicated to one ESM copy each.
    const bundled = readdirSync(dist)
      .filter((file) => file.endsWith(".mjs"))
      .map((file) => readFileSync(join(dist, file), "utf8"))
      .join("\n");
    expect(bundled).not.toContain("/tar/dist/commonjs/");
    expect(bundled).not.toContain("/smol-toml/dist/index.cjs");
    expect(new Set([...bundled.matchAll(/cron-schedule@([\d.]+)/g)].map((m) => m[1]))).toHaveLength(
      1,
    );

    const npx = (...args: string[]) => npm(project, "exec", "--offline", "--", "fleetrc", ...args);
    expect(npx("--version").trim()).toBe(version);
    const consumer = join(project, "consumer.mjs");
    writeFileSync(
      consumer,
      `import { validateManifest } from "fleetrc/manifest";\nconsole.log(validateManifest({ sources: [] }).ok);`,
    );
    expect(
      execFileSync(process.execPath, [consumer], { cwd: project, encoding: "utf8" }).trim(),
    ).toBe("true");
    const vendor = remote(m, "vendor", skills("skills/", "packed"));
    const manifest = m.manifest({
      agents: ["claude-code"],
      sources: [{ id: "vendor", git: vendor.url }],
    });
    const plan = npx("init", "--dry-run", manifest);
    expect(plan).toContain("link 1 skills into 1 agent folders");
    expect(plan).toContain("names after: packed");
  });
});
