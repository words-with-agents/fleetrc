// fleethosts' `exec`, faked in-process. fleethosts builds one file per module, and every caller of
// exec, such as its ssh and tailscale modules, imports it from dist/exec.mjs, the `fleethosts/exec`
// entry, so a test that mocks that entry reaches them all. `git` and `gitOut`, defined beside exec,
// do not go through the mock:
//
//   const { routeExec } = await vi.hoisted(() => import("./core-exec.ts"));
//   vi.mock("fleethosts/exec", routeExec);
//   vi.spyOn(core, "exec").mockImplementation(…);
//
// vite.config.ts has vitest load fleethosts through Vite, so the mock reaches imports inside it.
// This file must not import fleethosts: vi.hoisted loads it before the mock is in place.
type ExecModule = typeof import("fleethosts/exec");
type Exec = ExecModule["exec"];

/** The exec every caller in fleethosts runs, once its exec entry is mocked: spy on it. */
export const core: { exec: Exec } = {
  exec: () => Promise.reject(new Error("test/core-exec.ts: fleethosts/exec is not mocked")),
};

/** The factory for `vi.mock("fleethosts/exec", …)`: the entry, with its exec running `core.exec`. */
export async function routeExec(importOriginal: () => Promise<ExecModule>) {
  const original = await importOriginal();
  core.exec = original.exec;
  return { ...original, exec: (...args: Parameters<Exec>) => core.exec(...args) };
}
