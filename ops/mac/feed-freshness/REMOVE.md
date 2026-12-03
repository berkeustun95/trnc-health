# Removing the Mac feed-freshness job

Do this only after the Hermes watcher's hourly pass (`ops/hermes/auto-repair/`) has **run cleanly twice**: the status note
`/var/lib/ada-watch-logs/feed-freshness.md` on Hermes shows two consecutive hourly "Checked ..." lines with no
"check could not run", `ada-watch.mjs status` shows a heartbeat sent, and a feed alert (or the 🧪 fake run) has reached Telegram from
Hermes. The Mac job and the Hermes check send duplicate alerts until then; that overlap is intended.

## 1. On the Mac (the main chat, after Berke's go)
```bash
launchctl bootout gui/$(id -u)/com.ada.feed-freshness
rm -f ~/Library/LaunchAgents/com.ada.feed-freshness.plist
rm -rf ~/.local/share/ada-feed-freshness ~/.local/state/ada-feed-freshness
rm -f ~/Library/Logs/ada-feed-freshness.log
launchctl list | grep -c com.ada.feed-freshness   # expect 0
```
The vault note `10-ada/alerts/feed-freshness.md` is history; keep or archive it (the Hermes note replaces it).

## 2. The Keychain item `ada-telegram-bot` (only if nothing else uses it)
Check first, and remove only if every line prints nothing:
```bash
grep -rIl "ada-telegram-bot" ~/trnc-health ~/ObsidianVault ~/.local ~/.config ~/Library/LaunchAgents ~/bin 2>/dev/null | grep -v '/ops/mac/feed-freshness/'
launchctl list | awk '{print $3}' | grep -i -e telegram -e ada     # other launchd jobs: read their plists for the item name
security find-generic-password -s ada-telegram-bot >/dev/null 2>&1 && echo "item exists"
```
If something still uses it, leave the item. Otherwise: `security delete-generic-password -s ada-telegram-bot` (the bot token itself is
unchanged on Hermes; this only removes the Mac copy).

## 3. Repo-side follow-up PR (not part of the branch that added the Hermes check)
- Delete the `ops/mac/feed-freshness/` folder (README, REMOVE.md, `run.mjs`, the plist).
- Delete `scripts/test-mac-slot-check.mjs`; remove it from `package.json` (`slot-missed:test` becomes `node scripts/slot-missed.mjs --self`)
  and from the slot-timers block in `.githooks/pre-push`.
- Remove README references: `ops/hermes/slot-timer/README.md` ("remove" list: the Mac missed-slot check entry and the REMOVE.md mention),
  the Mac mentions in `ops/hermes/auto-repair/README.md` (Rollback) and `.claude/reference/hermes-server.md`, and the comments naming
  the Mac job in `scripts/check-feed-freshness.mjs` and `scripts/lib/slot-timer.mjs`.
- Keep `scripts/check-feed-freshness.mjs` (daily-health and the Hermes watcher run it) and `scripts/lib/slot-timer.mjs`.
