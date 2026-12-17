---
title: Sync on a timer
description: Install and remove an OS-scheduled sync timer on Linux, macOS, or Windows for machines without Claude Code or Codex session hooks.
navigation.order: 8
navigation.group: Guides
icon: i-lucide-timer
---

A **timer** is an OS job (`fleetrc-sync`) running `fleetrc sync` without an agent. Use it on servers or machines without a Claude Code or Codex [session hook](/guide/sync#session-hooks).

## Install

Preview or install it (or pass `--timer` to `init`).

```sh
fleetrc timer install --dry-run
```

<!-- prettier-ignore -->
```text [Output]
timer fleetrc-sync: `/usr/local/bin/node /home/you/.local/state/fleetrc/app/cli.mjs sync` on "*/30 * * * *" (the machine's time zone, now UTC)
would install a systemd user timer
```

```sh
fleetrc timer install
```

<!-- prettier-ignore -->
```text [Output]
timer fleetrc-sync: `/usr/local/bin/node /home/you/.local/state/fleetrc/app/cli.mjs sync` on "*/30 * * * *" (the machine's time zone, now UTC)
installed a systemd user timer
  ~/.config/systemd/user/fleetrc-sync.service
  ~/.config/systemd/user/fleetrc-sync.timer
  ~/.local/state/fleetrc/logs/fleetrc-sync.log
systemd linger is off, so the timer runs only while you are logged in; run `loginctl enable-linger you`
```

Set `timer.cron` and `timer.timeZone` ([Manifest and config fields](/reference/schema)), then re-run `timer install`.

```json [.fleetrc/manifest.json]
{
  "timer": { "cron": "0 */2 * * *", "timeZone": "Europe/Madrid" }
}
```

launchd and Task Scheduler use the machine's zone, so another `timeZone` fails there.

| System | Where the timer lives |
| --- | --- |
| Linux | systemd user timer `fleetrc-sync.timer` (with `.service`) in `~/.config/systemd/user` |
| macOS | launchd agent `~/Library/LaunchAgents/fleetrc-sync.plist` |
| Windows | Task Scheduler task `fleetrc-sync` |

## Linger and cron

On Linux, user timers stop at logout unless **linger** is enabled.

```sh
loginctl enable-linger "$USER"
```

Without a systemd user manager (containers or WSL1), `timer install` (including `--dry-run`) exits `1` and prints a `crontab` line.

## Remove

```sh
fleetrc timer remove
```

```text [Output]
removed fleetrc-sync
  ~/.config/systemd/user/fleetrc-sync.timer
  ~/.config/systemd/user/fleetrc-sync.service
```

On Linux, removing a missing timer prints `no timer installed` (`0`). On macOS, a foreign `fleetrc-sync` prints `nothing removed:` (`1`). See [`timer status`](/reference/cli#commands).

## Next

- [How a sync works](/guide/sync), session hooks and logs.
- [Doctor checks](/reference/doctor), `timer` and `systemd linger`.
