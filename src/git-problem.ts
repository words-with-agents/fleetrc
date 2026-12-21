import { gitUrl } from "skillrc/io";
import type { GitError } from "fleethosts/exec";

/** A git failure in words: the repository it could not read, and what to check. */
export function gitProblem(error: GitError): string {
  if (error.result.spawnError === "ENOENT") return error.message;
  // The subcommand: the first argument that is not an option or the value of -c.
  const verb = error.args.find((arg, i) => !arg.startsWith("-") && error.args[i - 1] !== "-c");
  // clone, fetch and ls-remote name the repository right after "--", unless it is a remote's name.
  const at = error.args.indexOf("--");
  const named = at >= 0 ? error.args[at + 1] : undefined;
  const repo =
    named && named !== "origin" && ["clone", "fetch", "ls-remote"].includes(verb ?? "")
      ? named
      : undefined;
  const said = (error.result.stderr || error.result.stdout)
    .split("\n")
    .map((line) => line.replace(/^(fatal|error):\s*/, "").trim())
    .filter(Boolean);
  const text = said.join(" ");
  const what = repo ? `the repository ${gitUrl(repo)}` : "the repository";
  if (
    /could not read (Username|Password)|Authentication failed|Repository not found|repository .* (not found|does not exist)|does not appear to be a git repository|Permission denied \(publickey|Could not read from remote repository/i.test(
      text,
    )
  )
    return `cannot read ${what}: it does not exist, or it is private and git has no credentials for it. Check the name, or your git credentials (git said: ${said[0]})`;
  if (/Could not resolve host|unable to access|Connection (refused|timed out)/i.test(text))
    return `cannot reach ${what}: check the network (git said: ${said[0]})`;
  return `git ${verb ?? ""} failed: ${said.at(-1) ?? `exit ${error.result.code}`}`;
}
