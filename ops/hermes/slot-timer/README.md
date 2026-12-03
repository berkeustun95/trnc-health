# Hermes slot timers (the GitHub cron backstop)

GitHub runs our `schedule:` crons 7-18 h late or drops them. A root-owned systemd timer on Hermes starts the same four
workflows on time. The GitHub cron stays as the backup; a late cron run skips itself when its slot was already served
(`scripts/slot-skip.mjs`).

- Slots (UTC), single source `slots.json`: araclar-photo-cleanup 03:10, gisekibris-feed 04:15, daily-health 05:07,
  novest-images 05:20 and 15:20. `scripts/check-slot-timers.mjs` (pre-push) keeps crons, timers, wrapper allowlist and the
  `timer_slot` inputs equal to it.
- The timer sends ONE fixed body: `{"ref":"main","inputs":{"timer_slot":"true"}}`. Never `apply`, never `prune`. A timer-slot
  run is a dry run for novest-images prune, goes direct (not via the relay) and the dispatcher actor rule keeps the
  ada-dispatcher bot from ever starting one.
- The token is the `GITHUB_DISPATCH_TOKEN=` line of `/etc/ada/github.env` (root 600), handed to the unit as a systemd
  credential. It must be allowed to dispatch workflows (actions: write). `adateam` cannot start the unit (no sudoers change)
  or read the token. The token is never on a command line and never in the journal.
- `"active": false` in `slots.json` means the Mac check and the daily-health warning "Hermes timer missed" do nothing.
  Flip it to true in a PR only after the timers are installed and the hand test passed.

## Install (Berke's go first)
    bash ops/hermes/slot-timer/provision.sh --dry-run
    bash ops/hermes/slot-timer/provision.sh            # ssh alias defaults to ada-hermes
Installs `/usr/local/sbin/ada-slot-dispatch` (0755 root), `ada-slot@.service`, five timers, `daemon-reload`, enable --now,
then prints `systemctl list-timers 'ada-slot-*'`.

## Hand test
    ssh -t <alias> 'sudo systemctl start ada-slot@daily-health.service; journalctl -u ada-slot@daily-health.service -n 5 --no-pager'
Expect `ada-slot: workflow=daily-health slot_utc=... http=204`; then a run titled "daily-health (timer slot)" appears in Actions.

## Rollback
`sudo bash teardown.sh` on Hermes (removes timers, unit and wrapper), and a PR setting `"active": false`. The GitHub cron
keeps running throughout.

## When ada-dispatcher goes live (after 17 Dec) remove
The five timers and this folder; the `timer_slot` input, run-name and `if` conditions in the four workflows; `GATE_SLOT` in
`scripts/data-job-gate.mjs`; the daily-health step "Hermes timer missed"; the Mac missed-slot check in
`ops/mac/feed-freshness/run.mjs` (until the Mac job is removed, `ops/mac/feed-freshness/REMOVE.md`) and the hourly missed-slot check in `ops/hermes/auto-repair/` (its `slots.json` copy and `missedPass`); `scripts/check-slot-timers.mjs` (and its pre-push block and npm script).
KEEP `scripts/slot-skip.mjs`: it also stops a late cron run after the dispatcher has served the slot.
