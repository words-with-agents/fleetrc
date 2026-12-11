// How fleetrc runs the sync engine: the host that loads its manifest (config.json's spec, the
// tailnet policy's, or one passed in), names its agents and their folders, and words its notes.
import type { Places } from "skillrc/io";
import { agentTargets, formerTargets, skillReplacementDirs } from "./agents.ts";
import { AGENT_KINDS } from "./kinds.ts";
import { binProblems } from "./bins.ts";
import { readConfig, recordConfiguredFleet, writeConfig } from "./manifest/config.ts";
import { loadManifest, stagePolicyManifest } from "./manifest/load.ts";
import { type LoadedManifest, remoteManifest, tailnetManifestSpec } from "./manifest/locate.ts";
import { ManifestError } from "./manifest/parse.ts";
import { cliName } from "./name.ts";
import { places } from "./paths.ts";
import {
  type Report,
  type State,
  sync,
  type SyncHost,
  type SyncOptions as EngineOptions,
} from "skillrc/sync";
import { scheduleDrift } from "./timer.ts";
import { version } from "./version.ts";

export interface SyncOptions extends EngineOptions {
  /** Manifest spec, instead of the one in config.json. */
  manifest?: string;
  /** An already loaded manifest (init plans with one that is not on disk yet). */
  loaded?: LoadedManifest;
  /** Leave out the note about a timer whose schedule the manifest changed (init installs it next). */
  skipTimerCheck?: boolean;
}

/**
 * A note, once for each new schedule, when the manifest's `timer` differs from the one the installed
 * timer runs on. The sync does not install it again: it may be the timer's own run, and launchd
 * stops a job's running process when the job is replaced. `doctor` and `status` say it every time.
 */
function timerDrift(timer: { cron: string; timeZone?: string }, state: State): string | undefined {
  const drift = scheduleDrift(timer);
  if (!drift) {
    delete state.timerNotice;
    return undefined;
  }
  const key = `${timer.cron} ${timer.timeZone ?? "local"}`;
  if (state.timerNotice === key) return undefined;
  state.timerNotice = key;
  return drift;
}

/** The manifest spec a command reads: `override`, or the one config.json names. */
export function manifestSpec(
  places: Places,
  override?: string,
  command: string = places.program,
): string {
  if (override) return override;
  const config = readConfig();
  if (!config) throw new ManifestError(`no manifest yet: run \`${command} init <manifest>\` first`);
  return config.manifest;
}

/**
 * `spec`, or on a machine that took its manifest from the tailnet, the one the tailnet policy names
 * now. When Tailscale can't say, use the saved spec.
 */
async function followTailnet(spec: string, warnings: string[]): Promise<{ spec: string }> {
  if (readConfig()?.tailscale !== true) return { spec };
  const found = await tailnetManifestSpec();
  if ("error" in found) {
    warnings.push(`kept the manifest ${spec}: ${found.error}`);
    return { spec };
  }
  return { spec: found.spec };
}

/**
 * The host a sync of fleetrc's manifest runs with; `loaded` is the manifest once it loaded, `spec`
 * the spec it loaded from.
 */
export function manifestHost(
  where: Places,
  options: Pick<SyncOptions, "manifest" | "loaded" | "skipTimerCheck"> = {},
): SyncHost & { loaded?: LoadedManifest; spec?: string } {
  let offlineManifest = false;
  const host: SyncHost & { loaded?: LoadedManifest; spec?: string } = {
    async load({ offline, dryRun, cacheRoot, only, warnings, signal }) {
      offlineManifest = offline || options.loaded !== undefined;
      // A remote manifest's file is a cache copy (a scratch one in a dry run), so reports name its spec.
      const savedSpec =
        options.loaded?.root.file ?? manifestSpec(where, options.manifest, host.command);
      const policy =
        options.loaded || options.manifest || offline
          ? { spec: savedSpec }
          : await followTailnet(savedSpec, warnings);
      const candidate =
        policy.spec !== savedSpec && !dryRun
          ? await stagePolicyManifest(policy.spec, savedSpec)
          : undefined;
      const loaded =
        options.loaded ??
        candidate?.loaded ??
        (await loadManifest(policy.spec, {
          offline,
          readOnly: dryRun && offline,
          ...(cacheRoot === undefined ? {} : { cacheRoot }),
        }));
      signal.throwIfAborted();
      if (only && !loaded.sources.some((source) => source.id === only))
        throw new ManifestError(`no source "${only}" in the manifest`);
      const spec = policy.spec;
      if (spec !== savedSpec) {
        candidate?.accept();
        if (candidate) writeConfig({ manifest: spec });
        warnings.push(`the tailnet policy now names the manifest ${spec}, not ${savedSpec}`);
      }
      host.loaded = loaded;
      host.spec = spec;
      warnings.push(...binProblems(loaded.root.bins));
      return { plan: loaded, name: remoteManifest(spec) ? spec : loaded.root.file };
    },
    targets: agentTargets,
    formerTargets,
    replacementTargets: skillReplacementDirs,
    kinds: AGENT_KINDS,
    notes(_plan, state) {
      if (!host.loaded) return [];
      const drift = options.skipTimerCheck ? undefined : timerDrift(host.loaded.root.timer, state);
      return drift ? [drift] : [];
    },
    async beforeReport(_plan, signal) {
      if (host.loaded && host.spec !== undefined)
        await recordConfiguredFleet(host.spec, host.loaded.root.file, host.loaded.root.fleet, {
          offline: offlineManifest,
          signal,
        });
    },
    command: cliName(),
    version,
  };
  return host;
}

/**
 * Syncs fleetrc's manifest and records the fleet it names, for programs that run on its hosts
 * without reading the manifest. Only the configured manifest's fleet is recorded, not the fleet of a
 * one-off `--manifest`.
 */
export async function syncManifest(options: SyncOptions = {}): Promise<Report> {
  const { manifest, loaded, skipTimerCheck, ...engine } = options;
  const where = places();
  const host = manifestHost(where, { manifest, loaded, skipTimerCheck });
  return sync(where, host, engine);
}
