// The `fleetrc/manifest` entry: what a program that proposes manifest edits, such as a source
// picker, can ask without changing anything. It reads no config.json and state.json, runs no hook
// and writes nothing outside a scratch folder it removes; nothing here syncs.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Report, Source } from "skillrc/sync";
import { sync } from "skillrc/sync";
import { messageOf } from "./error-message.ts";
import { loadExtended } from "./manifest/load.ts";
import { type Manifest, parseManifest } from "./manifest/parse.ts";
import { manifestHost } from "./run-sync.ts";

export type { Manifest, Report, Source };

export interface PreviewOptions {
  /** The folder a relative `path` or `local` is read from. Defaults to the current folder. */
  base?: string;
  /** Do not fetch: read remote sources, and manifests this one extends, from this machine's caches. */
  offline?: boolean;
}

export type Validation = { ok: true; manifest: Manifest } | { ok: false; error: string };

const manifestFile = (base = process.cwd()) => join(resolve(base), "manifest.json");

/** Checks `raw`, the JSON of a manifest, with the rules `fleetrc sync` loads a manifest by. */
export function validateManifest(
  raw: unknown,
  { base }: Pick<PreviewOptions, "base"> = {},
): Validation {
  try {
    return { ok: true, manifest: parseManifest(manifestFile(base), raw) };
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
}

/**
 * What `fleetrc sync --dry-run` would do on this machine for the manifest `raw`, as if this machine
 * had never synced: nothing is installed, linked or recorded. Throws what the sync does when the
 * manifest is invalid or a source can't be read.
 */
export async function previewManifest(
  raw: unknown,
  { base, offline = false }: PreviewOptions = {},
): Promise<Report> {
  const root = parseManifest(manifestFile(base), raw);
  const scratch = mkdtempSync(join(tmpdir(), "fleetrc-preview-"));
  try {
    const state = join(scratch, "state");
    const config = join(scratch, "config");
    mkdirSync(state);
    mkdirSync(config);
    const where = Object.freeze({ program: "fleetrc", state, config });
    const host = {
      ...manifestHost(where),
      async load({
        offline,
        dryRun,
        cacheRoot,
      }: {
        offline: boolean;
        dryRun: boolean;
        cacheRoot?: string;
      }) {
        const plan = await loadExtended(root, {
          offline,
          readOnly: dryRun && offline,
          ...(cacheRoot === undefined ? {} : { cacheRoot }),
        });
        return { plan, name: root.file };
      },
    };
    return await sync(where, host, { dryRun: true, offline });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
