// The core's `exec`, faked in-process. @loadsheet/fleet builds one file per module, and its modules
// import exec from the one that defines it (dist/io/exec.mjs), never through the io entry, so a test
// that fakes it mocks that file. Calls from every other module, such as the hosts entry's ssh and
// tailscale, go through the mock; `git` and `gitOut`, defined beside exec, do not:
//
//   const { execChunk, routeExec } = await vi.hoisted(() => import("./core-exec.ts"));
//   vi.mock(execChunk, routeExec);
//   vi.spyOn(core, "exec").mockImplementation(…);
//
// vite.config.ts has vitest load the package through Vite, so the mock reaches imports inside it.
// This file must not import @loadsheet/fleet: vi.hoisted loads it before the mock is in place.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

type Exec = typeof import("@loadsheet/fleet/io").exec;

const dist = dirname(createRequire(import.meta.url).resolve("@loadsheet/fleet/io"));
const chunks = readdirSync(dist, { recursive: true, encoding: "utf8" }).filter(
  (name) =>
    name.endsWith(".mjs") &&
    /^(?:async )?function exec\(/m.test(readFileSync(join(dist, name), "utf8")),
);
if (chunks.length !== 1)
  throw new Error(
    `test/core-exec.ts: expected one chunk that defines exec in ${dist}, found ${chunks.join(", ") || "none"}`,
  );
/** The chunk of @loadsheet/fleet's build that defines exec. */
export const execChunk = join(dist, chunks[0]!);

/** The exec every caller in the core runs, once the chunk is mocked: spy on it. */
export const core: { exec: Exec } = {
  exec: () => Promise.reject(new Error("test/core-exec.ts: the exec chunk is not mocked")),
};

/** The factory for `vi.mock(execChunk, …)`: the chunk, with its exec running `core.exec`. */
export async function routeExec(importOriginal: () => Promise<Record<string, unknown>>) {
  const original = await importOriginal();
  // The chunk exports exec under a short name the bundler picked; the function keeps its own.
  const key = Object.keys(original).find(
    (name) => typeof original[name] === "function" && (original[name] as Exec).name === "exec",
  );
  if (!key) throw new Error(`test/core-exec.ts: ${execChunk} exports no function named exec`);
  core.exec = original[key] as Exec;
  return { ...original, [key]: (...args: Parameters<Exec>) => core.exec(...args) };
}
