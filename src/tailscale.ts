import { tailscaleStatus } from "@loadsheet/fleet/hosts";
import { isRecord } from "@loadsheet/fleet/io";
import { places } from "./paths.ts";

/** The capability a tailnet policy's `nodeAttrs` grants to hand machines the manifest's location. */
export const TAILSCALE_CAPABILITY = "github.com/onmax/fleetrc";

/**
 * The manifest the tailnet policy names for this machine, from
 * `"nodeAttrs": [{ "target": [...], "app": { "github.com/onmax/fleetrc": [{ "manifest": "<spec>" }] } }]`,
 * or why there is none.
 */
export async function tailscaleManifest(
  timeoutMs = 5_000,
): Promise<{ manifest: string } | { error: string }> {
  const found = await tailscaleStatus(places(), ["--peers=false"], timeoutMs);
  if ("error" in found) return found;
  const self = isRecord(found.status.Self) ? found.status.Self : {};
  const capMap = isRecord(self.CapMap) ? self.CapMap : {};
  const values = capMap[TAILSCALE_CAPABILITY];
  const manifest = Array.isArray(values)
    ? values.find((value) => isRecord(value) && typeof value.manifest === "string")?.manifest
    : undefined;
  if (typeof manifest === "string" && manifest.trim() !== "") return { manifest: manifest.trim() };
  return {
    error: `the tailnet policy gives this machine no manifest; add "nodeAttrs": [{ "target": ["*"], "app": { "${TAILSCALE_CAPABILITY}": [{ "manifest": "<owner/repo>" }] } }] to it`,
  };
}
