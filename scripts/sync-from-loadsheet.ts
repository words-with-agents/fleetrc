// Copies fleetrc's source from a loadsheet checkout, where it lives as `packages/fleet/src`.
//
//   node scripts/sync-from-loadsheet.ts <loadsheet checkout>          copy the files into src/
//   node scripts/sync-from-loadsheet.ts --check <loadsheet checkout>  exit 1 if src/ differs
//
// The top-level modules of `packages/fleet/src` are fleetrc's CLI. They import the core (io,
// definitions, hosts) through its barrels, which fleetrc imports from the `@loadsheet/fleet`
// package instead, so the copy rewrites `./io/index.ts` to `@loadsheet/fleet/io` and so on. A
// file in src/ that loadsheet's copy lacks is a difference too: list a deliberate one in
// FLEETRC_ONLY, with why.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const CORE = ["io", "definitions", "hosts"];
/** Files in src/ that loadsheet's copy doesn't have, by name, with why fleetrc keeps them. */
const FLEETRC_ONLY: Record<string, string> = {};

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
