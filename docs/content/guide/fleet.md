---
title: Sync your other machines
navigation.title: Sync other machines
description: Set up, sync, check, upgrade, and run commands across SSH hosts and Tailscale tags from one controller machine.
navigation.order: 7
navigation.group: Guides
icon: i-lucide-server
---

The **controller** runs `fleetrc fleet` over `ssh` against **fleet** in your root manifest ([Extend a team manifest](/guide/team)). Each **host** in `fleet` runs no service.

## Name hosts

```json [.fleetrc/manifest.json]
{
  "fleet": ["web-1", "web-2"]
}
```

Entries take any `ssh` target (host, `user@host`, IP, `~/.ssh/config` alias, `ssh://user@host:port`) or `tag:<name>`. With a working clone, `fleet init` and `fleet add` edit `fleet` there; without one, they print the edit. After pushing `fleet`, run `fleetrc sync` on the controller first.

## Set up and sync

Each host must be able to read the repository manifest.

```sh
fleetrc fleet init web-1 --timer --dry-run
```

<!-- prettier-ignore -->
```text [Output]
web-1: would run npx -y --package fleetrc@0.2.0 -- fleetrc init github:my-team/agents//.fleetrc/manifest.json --timer --json
the fleet already has them
```

```sh
fleetrc fleet init web-1 --timer
```

```text [Output]
web-1: set up; last run 0s ago, 5 skills
the fleet already has them
```

```sh
fleetrc fleet init web-1 web-2
```

```text [Output]
web-1: already set up; last run 0s ago, 5 skills
web-2: set up; last run 0s ago, 5 skills
the fleet already has them
```

```sh
fleetrc fleet sync
```

```text [Output]
web-1: last run 0s ago, 5 skills
web-2: last run 0s ago, 5 skills
```

Without `init` flags ([Commands](/reference/cli#flags)), a configured host only syncs; with flags, it re-runs `init`. Another manifest needs `--force`. Name hosts or `tag:<name>` to narrow `sync`, `status`, or `upgrade`.

## Check and upgrade

```sh
fleetrc fleet status
```

It prints one line for each host, as `fleet sync` does. Status reads each host's `last-run.json`, or cached `fleet.json` when unreachable. A host is **`behind`** if its last run is over two hours old, a source commit trails the freshest host, review updates wait, or an edited skill has a pending update (`pending: source/skill`). Forks and missing sources are skipped. Status exits `1` only when a host is unreachable or its report cannot be read; a host whose last run had errors (`with errors`) still exits `0`.

```sh
fleetrc fleet upgrade
```

```text [Output]
web-1: already on 0.2.0; last run 0s ago, 5 skills
web-2: already on 0.2.0; last run 0s ago, 5 skills
```

## Run a command

```sh
fleetrc fleet run -- node --version
```

```text [Output]
laptop: v24.21.0
web-1: v24.21.0
web-2: v24.21.0
```

With no host named, `fleet run` also runs on this machine (`laptop` above). Stdout and stderr lines carry `<host>: `, and any failure exits `1`. Commands past `--timeout` ([Commands](/reference/cli#flags)) stop with `no answer within <n> s`.

## Host requirements

Hosts need Node.js 22.12 or newer, plus `npx` for `init` and `upgrade`, on `ssh`'s `PATH`. Development (`0.0.0`) or unpublished builds need `FLEETRC_PACKAGE` ([Environment variables](/reference/cli#environment-variables)).

## Tailscale

A `tag:<name>` (letter then letters, digits, or dashes) expands via `tailscale status` on each run. Setup adds a tag only when all its machines succeed. Running `fleet run` with a tag includes the controller if tagged.

Name the manifest once in your **tailnet policy** under `nodeAttrs`.

```json [Tailscale policy]
{
  "nodeAttrs": [
    {
      "target": ["*"],
      "app": { "github.com/onmax/fleetrc": [{ "manifest": "me/skills" }] }
    }
  ]
}
```

The manifest it names must be in a git repository. On a fresh machine, bare `npx fleetrc init` reads it from the tailnet policy, and each sync asks again. Run `npx fleetrc init tailscale:` to switch a configured machine; bare `init` keeps its manifest unless `tailscale: true`.

> [!WARNING]
> Follow only a tailnet policy whose editors you trust. The root manifest can run commands through `hooks`, `report`, `mcp`, and `agentHooks`.

## Next

- [Sync on a timer](/guide/timer), headless hosts.
- [Commands](/reference/cli), every `fleet` subcommand.
- [JavaScript API](/reference/api), `runOnFleet`.
