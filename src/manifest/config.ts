import { realpathSync } from "node:fs";
import { isRecord, type Places, readJson, writeJson } from "skillrc/io";
import { paths, places } from "../paths.ts";
import { ManifestError } from "../errors.ts";

/** This machine's settings, in config.json. The manifest is shared; these are not. */
export interface Config {
  /** A manifest path, or `<git repo>//<file>` such as `github:org/agents//team.json`. */
  manifest: string;
  /** Copy skill folders instead of linking them, on every sync (`--copy`, `--no-copy`). */
  copy?: boolean;
  /** True once this machine has the timer (`init --timer`, `timer install`); false after `timer remove`. */
  timer?: boolean;
  /** True when `manifest` came from the tailnet policy (`init` with no manifest), which each sync asks again. */
  tailscale?: boolean;
}

export function readConfig(): Config | undefined {
  const raw = readJson(paths.config());
  if (raw === undefined) return undefined;
  if (!isRecord(raw) || typeof raw.manifest !== "string")
    throw new ManifestError(`${paths.config()}: needs a "manifest" string`);
  for (const key of ["copy", "timer", "tailscale"] as const)
    if (raw[key] !== undefined && typeof raw[key] !== "boolean")
      throw new ManifestError(`${paths.config()}: "${key}" must be true or false`);
  return {
    manifest: raw.manifest,
    ...(typeof raw.copy === "boolean" ? { copy: raw.copy } : {}),
    ...(typeof raw.timer === "boolean" ? { timer: raw.timer } : {}),
    ...(typeof raw.tailscale === "boolean" ? { tailscale: raw.tailscale } : {}),
  };
}

/** Record only the configured fleet, not the fleet of a one-off manifest override. */
export async function recordConfiguredFleet(
  spec: string,
  file: string,
  fleet: readonly string[],
  { offline = false, signal }: { offline?: boolean; signal?: AbortSignal } = {},
) {
  let configured: string | undefined;
  try {
    configured = readConfig()?.manifest;
  } catch {
    return;
  }
  if (configured === undefined) return;
  const { locateManifest, remoteManifest, sameManifestHere } = await import("./locate.ts");
  if (
    spec === configured ||
    (!offline && (await sameManifestHere(spec, configured, { signal }))) ||
    (!remoteManifest(spec) &&
      !remoteManifest(configured) &&
      (await locateManifest(configured, { offline: true, readOnly: true })
        // The system's own lookup: it follows a link before a `..` after it.
        .then((configuredFile) => realpathSync.native(file) === realpathSync.native(configuredFile))
        .catch(() => false)))
  ) {
    signal?.throwIfAborted();
    const { recordedHosts, recordHosts } = await import("fleethosts");
    const where = places();
    const saved = recordedHosts(where);
    if (saved?.length === fleet.length && saved.every((host, i) => host === fleet[i])) return;
    recordHosts(where, fleet);
  }
}

/** Whether config.json says this machine has the timer; one that does not read says no. */
export function configHasTimer(): boolean {
  try {
    return readConfig()?.timer === true;
  } catch {
    // doctor reports a config.json that does not read; this only decides the timer.
    return false;
  }
}

function saveConfig(config: Config | undefined, change: Partial<Config>) {
  // SAFETY: Both callers pass settings literals containing only Config fields.
  const keys = Object.keys(change) as (keyof Config)[];
  if (config && keys.every((key) => config[key] === change[key])) return;
  writeJson(paths.config(), { ...config, ...change });
}

/** Changes config.json, keeping the settings `change` does not name. */
export function writeConfig(change: Partial<Config> & { manifest: string }) {
  let config: Config | undefined;
  try {
    config = readConfig();
  } catch {
    // A config.json that does not read is written anew from `change`.
  }
  saveConfig(config, change);
}

/** Changes settings of an existing config.json; without one, there is nothing to remember them in. */
export function updateConfig(change: Partial<Omit<Config, "manifest">>) {
  const config = readConfig();
  if (config) saveConfig(config, change);
}

/** The manifest spec a command reads: `override`, or the one config.json names. */
export function manifestSpec(
  where: Places,
  override?: string,
  command: string = where.program,
): string {
  if (override) return override;
  const config = readConfig();
  if (!config) throw new ManifestError(`no manifest yet: run \`${command} init <manifest>\` first`);
  return config.manifest;
}
