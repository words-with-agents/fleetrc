// Commands that use only the root manifest leave the manifests it extends unread. Checking a team's
// git source runs git, so git's own trace shows whether a command read one.
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { runOnFleet } from "../src/index.ts";
import { machine, read, remote, writeFiles } from "./fixture.ts";

const INDEX = "https://skills.example.com";

/** A machine whose manifest extends a team's, with a function that runs a command and returns git's trace. */
function teamMachine(root: object = {}) {
  const m = machine({ scheduler: "empty" });
  const manifest = m.manifest({
    agents: ["claude-code"],
    extends: ["./team.json"],
    sources: [],
    ...root,
  });
  writeFiles(join(manifest, ".."), {
    "team.json": JSON.stringify({
      sources: [
        { id: "team-git", git: "https://github.com/example/team" },
        { id: "team-index", index: INDEX },
      ],
    }),
  });
  writeFiles(m.at(".config", "fleetrc"), { "config.json": JSON.stringify({ manifest }) });
  const trace = join(m.root, "git-trace.log");
  const traced = async (...args: string[]) => {
    rmSync(trace, { force: true });
    const run = await m.runWith({ env: { GIT_TRACE: trace } }, ...args);
    return { ...run, git: existsSync(trace) ? read(trace) : "" };
  };
  return { m, trace, traced };
}

it.each([
  [["agents", "--json"]],
  [["status"]],
  [["status", "--json"]],
  [["fleet", "add", "box", "--dry-run"]],
  [["add", "example/skills", "--dry-run"]],
])("%j reads no team manifest", async (args) => {
  const { traced } = teamMachine();
  const run = await traced(...args);
  expect(run.code, run.stderr).toBe(0);
  expect(run.git).toBe("");
});

it("a command that uses the sources still reads the team manifest", async () => {
  const { traced } = teamMachine();
  expect((await traced("diff")).git).toContain("insteadof");
});

it("runOnFleet reads no team manifest", async () => {
  const { m, trace } = teamMachine({ fleet: [""] });
  for (const [name, value] of Object.entries({ ...m.env, GIT_TRACE: trace }))
    vi.stubEnv(name, value);
  try {
    expect(await runOnFleet(["true"], { timeoutMs: 5_000 })).toBeUndefined();
    expect(existsSync(trace)).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("timer install fetches the root manifest and not the ones it extends", async () => {
  const { m, traced } = teamMachine();
  const team = remote(m, "team", { "team.json": JSON.stringify({ sources: [] }) });
  const root = remote(m, "root", {
    ".fleetrc/manifest.json": JSON.stringify({
      extends: [`${team.https}//team.json`],
      timer: { cron: "7 * * * *" },
    }),
  });
  const run = await traced("timer", "install", "--dry-run", "--manifest", root.https);
  expect(run.stdout, run.stderr).toContain('on "7 * * * *"');
  expect(run.git).toContain("root.git");
  expect(run.git).not.toContain("team.git");
});

it.each(["the manifest", "the manifest and state.json"])(
  "status reads the team's sources for a fork in %s",
  async (where) => {
    // A fork of an index source has nothing to merge from, which only the team's sources tell.
    const forks = {
      indexed: { from: INDEX, path: "skills/indexed" },
      vendored: { from: "example/team", path: "skills/vendored" },
    };
    const { m, traced } = teamMachine({ forks });
    if (where !== "the manifest")
      writeFiles(m.stateDir, {
        "state.json": JSON.stringify({ forks: { vendored: { ...forks.vendored, files: [] } } }),
      });
    const run = await traced("status");
    expect(run.git).toContain("insteadof");
    expect(run.stdout).toContain("vendored: no recorded merge base");
    expect(run.stdout).not.toContain("indexed:");
    expect((await traced("status", "--json")).git).toBe("");
  },
);
