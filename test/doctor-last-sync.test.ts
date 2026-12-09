import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { machine } from "./fixture.ts";

interface Check {
  name: string;
  ok: boolean;
  warn?: boolean;
  skipped?: boolean;
  detail: string;
}

/** A last-run.json in the version 1 shape, with only the fields the check reads filled in. */
function lastRun(overrides: {
  ok?: boolean;
  warnings?: string[];
  errors?: string[];
  targets?: { warnings: string[] }[];
}) {
  return {
    version: 1,
    finishedAt: "2026-12-01T10:00:00.000Z",
    ok: true,
    files: {},
    targets: [],
    warnings: [],
    errors: [],
    ...overrides,
  };
}

async function lastSync(run?: unknown): Promise<Check> {
  const m = machine({ scheduler: "empty" });
  if (run) {
    mkdirSync(m.stateDir, { recursive: true });
    writeFileSync(join(m.stateDir, "last-run.json"), JSON.stringify(run));
  }
  const checks = await m.json<Check[]>("doctor");
  return checks.find((check) => check.name === "last sync")!;
}

describe("doctor's last sync check", () => {
  it("skips when no sync has written a last run", async () => {
    expect(await lastSync()).toMatchObject({ ok: true, skipped: true });
  });

  it("is ok with the time of a clean run", async () => {
    const check = await lastSync(lastRun({}));
    expect(check).toEqual({
      name: "last sync",
      ok: true,
      detail: "ran 2026-12-01T10:00:00.000Z, no warnings",
    });
  });

  it("warns with the sync's warnings, five at most", async () => {
    const warnings = ["a: bad", "b: bad", "c: bad", "d: bad", "e: bad", "f: bad", "g: bad"];
    const check = await lastSync(lastRun({ warnings }));
    expect(check).toMatchObject({
      ok: true,
      warn: true,
      detail:
        "ran 2026-12-01T10:00:00.000Z with 7 warnings: a: bad; b: bad; c: bad; d: bad; e: bad; +2 more",
    });
    expect((await lastSync(lastRun({ warnings: ["only"] }))).detail).toContain(
      "with 1 warning: only",
    );
  });

  it("fails with the errors of a run that failed", async () => {
    const check = await lastSync(lastRun({ ok: false, errors: ["src: clone failed"] }));
    expect(check).toMatchObject({
      ok: false,
      detail: "ran 2026-12-01T10:00:00.000Z and failed: src: clone failed",
    });
  });

  it("warns when only a target recorded a warning", async () => {
    const check = await lastSync(lastRun({ targets: [{ warnings: ["copy omitted a link"] }] }));
    expect(check).toMatchObject({
      ok: true,
      warn: true,
      detail: "ran 2026-12-01T10:00:00.000Z with 1 warning: copy omitted a link",
    });
  });

  it("deduplicates warnings across the report and its targets before capping them", async () => {
    const check = await lastSync(
      lastRun({
        warnings: ["first", "second"],
        targets: [
          { warnings: ["second", "third", "fourth"] },
          { warnings: ["third", "fifth", "sixth"] },
        ],
      }),
    );
    expect(check.detail).toBe(
      "ran 2026-12-01T10:00:00.000Z with 6 warnings: first; second; third; fourth; fifth; +1 more",
    );
  });

  it.each([
    ["missing warnings", { ...lastRun({}), warnings: undefined }],
    ["missing errors", { ...lastRun({ ok: false }), errors: undefined }],
    ["invalid target", { ...lastRun({}), targets: [null] }],
  ])("skips a report with %s without aborting doctor", async (_label, run) => {
    expect(await lastSync(run)).toMatchObject({
      ok: true,
      skipped: true,
      detail: "could not read a valid last-run.json",
    });
  });
});
