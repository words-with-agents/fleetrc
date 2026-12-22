import { describe, expect, it } from "vite-plus/test";
import { GitError, type ExecResult } from "fleethosts/exec";
import { gitProblem } from "../src/git-problem.ts";

function result(overrides: Partial<ExecResult> = {}): ExecResult {
  return {
    code: 128,
    stdout: "",
    stderr: "",
    timedOut: false,
    truncated: false,
    ...overrides,
  };
}

describe("gitProblem", () => {
  it("returns the error message directly when git could not spawn (ENOENT)", () => {
    const error = new GitError(["status"], result({ code: null, spawnError: "ENOENT" }));
    expect(gitProblem(error)).toBe(error.message);
  });

  it("skips -c option values to find the verb and names the repository after --", () => {
    const error = new GitError(
      ["-c", "core.sshCommand=ssh -i key", "clone", "--", "github:org/private", "/tmp/dir"],
      result({ stderr: "fatal: Authentication failed for 'https://github.com/org/private.git'\n" }),
    );
    const message = gitProblem(error);
    expect(message).toContain("cannot read the repository https://github.com/org/private.git");
    expect(message).toContain("Authentication failed");
  });

  it("does not treat origin after -- as a repository URL", () => {
    const error = new GitError(
      ["fetch", "--", "origin", "main"],
      result({ stderr: "fatal: Could not resolve host: github.com\n" }),
    );
    expect(gitProblem(error)).toBe(
      "cannot reach the repository: check the network (git said: Could not resolve host: github.com)",
    );
  });

  it("classifies network errors and strips fatal/error prefixes", () => {
    const error = new GitError(
      ["ls-remote", "--", "https://github.com/org/repo.git"],
      result({
        stderr:
          "error: Connection timed out\nfatal: unable to access 'https://github.com/org/repo.git/'\n",
      }),
    );
    expect(gitProblem(error)).toBe(
      "cannot reach the repository https://github.com/org/repo.git: check the network (git said: Connection timed out)",
    );
  });

  it("falls back to the last output line or exit code for other git failures", () => {
    const withStderr = new GitError(
      ["-c", "advice.detachedHead=false", "checkout", "missing-ref"],
      result({
        code: 1,
        stderr: "error: pathspec 'missing-ref' did not match\nfatal: checkout aborted\n",
      }),
    );
    expect(gitProblem(withStderr)).toBe("git checkout failed: checkout aborted");

    const emptyOutput = new GitError(["rev-parse", "HEAD"], result({ code: 129 }));
    expect(gitProblem(emptyOutput)).toBe("git rev-parse failed: exit 129");
  });
});
