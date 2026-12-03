# Feed-freshness check (Mac launchd job)

**Moving to Hermes (2026-12-03):** the Hermes watcher (`ops/hermes/auto-repair/`) now does everything this job does. This job stays live until that check has run cleanly twice; then remove it with `REMOVE.md` in this folder.

This folder holds a copy of the Mac job that checks four feeds: Gişe Kıbrıs, Duyurular, Novest photos and daily-health. It runs four times a day, at 02:30, 08:30, 14:30 and 20:30 Mac local time. If a feed is stale, it sends a Telegram alert. If the check itself cannot run, it sends one combined alert. The copy lives here so the job survives a Mac change. The live files on the Mac are the ones that actually run, so keep both in step.

| File | Installs to |
|---|---|
| `run.mjs` | `~/.local/share/ada-feed-freshness/run.mjs` |
| `../../../scripts/check-feed-freshness.mjs` | `~/.local/share/ada-feed-freshness/check-feed-freshness.mjs` |
| `../../../scripts/lib/health-verdict.mjs`, `../../../scripts/lib/slot-timer.mjs` | `~/.local/share/ada-feed-freshness/lib/` |
| `../../hermes/slot-timer/slots.json` | `~/.local/share/ada-feed-freshness/slots.json` |
| `com.ada.feed-freshness.plist` | `~/Library/LaunchAgents/com.ada.feed-freshness.plist` |

## Needs (not in git)
- Node at `/usr/local/bin/node`, or update `ProgramArguments` in the plist to point at your Node.
- The GitHub App key in `~/.config/ada-claude-code/` (`app-token.mjs` mints the token).
- The Telegram bot token in the Keychain item `ada-telegram-bot`.
- The plist paths use `/Users/berkeustun`. Change them if your home folder is different.

## Install
```bash
mkdir -p ~/.local/share/ada-feed-freshness/lib ~/.local/state/ada-feed-freshness
cp ops/mac/feed-freshness/run.mjs scripts/check-feed-freshness.mjs ~/.local/share/ada-feed-freshness/
cp scripts/lib/health-verdict.mjs scripts/lib/slot-timer.mjs ~/.local/share/ada-feed-freshness/lib/
cp ops/hermes/slot-timer/slots.json ~/.local/share/ada-feed-freshness/
cp ops/mac/feed-freshness/com.ada.feed-freshness.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.ada.feed-freshness.plist
```
To update an installed copy, run the `cp` lines for the scripts again (`slots.json` too: the Hermes timer check reads its `active` flag from it); launchd picks them up on the next run.
`RunAtLoad` makes it run once straight away. To check the result:
- Look at the end of `~/Library/Logs/ada-feed-freshness.log` for a `stale=0` line.
- Open the vault note `10-ada/alerts/feed-freshness.md`.

To reload after a change:
```bash
launchctl bootout gui/$(id -u)/com.ada.feed-freshness
```
Then run the `bootstrap` line above again.

## Hermes timer check (2026-12-02)
Every run also checks the Hermes slot timers (`ops/hermes/slot-timer/`): a slot in the last 24 h that ended 15+ min ago with no
timer-slot run in its first 15 min sends ONE Telegram message per occurrence (deduped in `state.json` under `slot_notified`).
It does nothing while the installed `slots.json` has `"active": false`, and a check that cannot run says nothing. Offline test:
`node scripts/test-mac-slot-check.mjs`.

## One-off failures (2026-12-03)
A failed first check (could not run, or a stale feed) is checked once more after ~60 s, and only the second result drives
alerts and state: a one-off sends nothing. The checker runs under `caffeinate -i`, so idle sleep cannot freeze a run (the
2026-12-02 19:42 "spawnSync ETIMEDOUT" was a launchd reload starting a run as the Mac went to sleep, not a slow feed), and
each feed request has a 20 s timeout. Test hooks `ADA_FF_RESULT2` and `ADA_FF_RECHECK_WAIT_S` are never set by launchd.
