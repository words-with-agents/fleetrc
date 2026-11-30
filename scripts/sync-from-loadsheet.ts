// Copies fleetrc's source from a loadsheet checkout, where it lives as `packages/fleet/src`.
//
//   node scripts/sync-from-loadsheet.ts <loadsheet checkout>          copy the files into src/
//   node scripts/sync-from-loadsheet.ts --check <loadsheet checkout>  exit 1 if src/ differs
//
// The top-level modules of `packages/fleet/src` are fleetrc's CLI. They import the core (io,
// definitions, hosts) through its barrels, which fleetrc imports from the `@loadsheet/fleet`
// package instead, so the copy rewrites `./io/index.ts` to `@loadsheet/fleet/io` and so on. A
// file in src/ that loadsheet's copy lacks is a difference too. fleetrc is these modules' home
// now, so a file it has changed since the copy, or added, goes in FLEETRC_ONLY with why: the copy
// leaves it alone and --check skips it.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const CORE = ["io", "definitions", "hosts"];
/** Files in src/ that are fleetrc's own, not loadsheet's copy, by name, with why. */
const FLEETRC_ONLY: Record<string, string> = {
  "agents.ts":
    "detects Gemini, Copilot and Pi homes `skills` can't see, and counts default folders as former targets",
  "kinds.ts":
    "currentPlace reads FLEETRC_AGENT_XDG_CONFIG_HOME, the relative XDG_CONFIG_HOME the timer saves",
  "selfinstall.ts":
    "timerEnv keeps a relative XDG_CONFIG_HOME out of the background env, saved for the table only",
};

const args = process.argv.slice(2);
const check = args.includes("--check");
const [checkout] = args.filter((arg) => arg !== "--check");
if (!checkout) {
  console.error("usage: node scripts/sync-from-loadsheet.ts [--check] <loadsheet checkout>");
  process.exit(2);
}
const from = resolve(checkout, "packages/fleet/src");
if (!existsSync(from)) {
  console.error(`${from} does not exist: give the root of a loadsheet checkout`);
  process.exit(2);
}
const to = resolve(import.meta.dirname, "../src");

const rewrite = (file: string, text: string) => {
  let out = text;
  for (const core of CORE)
    out = out.replaceAll(`"./${core}/index.ts"`, JSON.stringify(`@loadsheet/fleet/${core}`));
  const deep = out.match(new RegExp(`["']\\./(?:${CORE.join("|")})/[^"']*["']`));
  if (deep) throw new Error(`${file}: imports core past its barrel, ${deep[0]}`);
  return out;
};

const tsFiles = (dir: string) =>
  readdirSync(dir).filter((name) => name.endsWith(".ts") && statSync(join(dir, name)).isFile());

const theirs = tsFiles(from);
const problems: string[] = [];
for (const file of theirs) {
  if (file in FLEETRC_ONLY) continue;
  const text = rewrite(file, readFileSync(join(from, file), "utf8"));
  const path = join(to, file);
  const ours = existsSync(path) ? readFileSync(path, "utf8") : undefined;
  if (ours === text) continue;
  if (check) problems.push(`${ours === undefined ? "missing" : "differs"}: src/${file}`);
  else writeFileSync(path, text);
}
for (const file of tsFiles(to))
  if (!theirs.includes(file) && !(file in FLEETRC_ONLY))
    problems.push(`not in loadsheet's copy: src/${file}`);

if (problems.length > 0) {
  console.error(problems.join("\n"));
  if (check) console.error(`src/ differs from ${from}; run without --check to copy it`);
  process.exit(1);
}
