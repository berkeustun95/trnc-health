# Hermes auto-repair watcher

When a check goes red, the team on Hermes looks at it, fixes what it can in a PR, and reports on Telegram, instead of only
alerting Berke. A root-owned systemd timer runs `ada-watch.mjs tick` every 15 min. Decisions are made in code
(`watch-core.mjs`, pure, tested offline), never in a prompt; the agent only gets a fixed request and writes a PR.

## What it watches
- Runs of `daily-health`, `gisekibris-feed`, `novest-images`, `araclar-photo-cleanup` that ended `failure` / `timed_out` on
  `main`, event `schedule` or a timer-slot run (title exactly `<workflow> (timer slot)`). Hand dispatches, cancelled and
  skipped runs never count. Each red run id is handled once; the first pass after install records what is already there and
  handles nothing older; runs older than 24 h are ignored.
- `feed-freshness`: the root-owned copy of `scripts/check-feed-freshness.mjs`, about once per hour (the hourly pass, below).
  Stale = a failure and starts the repair flow. An UNREADABLE result (could not reach GitHub) is never repaired: it goes
  through the "check could not run" messages. A feed that is already stale at install time is alerted after its re-check but
  never repaired (it may be a known, accepted state).

## The hourly pass (since 2026-12-03: the Mac feed-freshness job moved here)
Why: GitHub crons run 7-18 h late or drop, daily-health cannot report its own absence, and Hermes is always on and holds the token.
Schedule: **once per hour** (`freshEveryMs` = 55 min; the tick stays every 15 min, so it fires on every 4th tick). About 4-20
GitHub API calls an hour (4 feeds, up to 5 pages each when a feed is old, 4 slot lists), far under the 5000/h token limit.
Same semantics and dedupe as `ops/mac/feed-freshness/run.mjs`, state in root's `state.json`:
- **Stale**: a stale feed is re-checked once after ~5 min (a stage of the state machine, as for every check). Only a STILL-stale
  re-check sends "⚠️ ADA feed stale — …" (one per feed), THEN starts the repair flow ("🔧 Investigating" follows the alert, so the
  alert is never lost behind a 90 min repair). A one-off (fresh at the re-check) sends nothing. While a feed stays stale: "⚠️ Still
  stale — …" once per 24 h. When it is fresh again: one "✅ ADA feed back — …". A second feed going stale during an open
  incident is alerted but not repaired a second time.
- **Check could not run** (unreadable feed, GitHub unreachable, the checker crashed or timed out): re-run once after ~60 s inside the
  tick (a state-machine stage would only delay the message by 15 min); only the second result counts. Then ONE "⚠️ ADA feed check
  could not run — <error class>", a reminder every 24 h while it keeps failing, and ONE "✅ ADA feed check is running again".
  Never a repair. The error text is the checker's own `describeError` output (root-owned code), passed through `field()` (control
  characters out, capped) and `guard()`; a missing result is the fixed text "the checker did not finish (no result)".
- **Missed Hermes timer slots**: `scripts/lib/slot-timer.mjs` as is, on a root-owned copy of `ops/hermes/slot-timer/slots.json`
  (`/usr/local/lib/ada-watch/slots.json`, installed by `setup.sh`; **re-run `provision.sh` when that file changes**, e.g. its
  `active` flag). A slot in the last 24 h that ended 15+ min ago with no timer-slot run in its first 15 min = one "⚠️ Hermes timer
  missed <workflow> HH:MM UTC <date>" per occurrence, deduped in the state. Nothing while `active` is false; a workflow whose run
  list cannot be read is skipped, never reported missed.
- **Status note**: the Mac-style markdown (table, history of state changes newest first, last 100) is written every hourly pass,
  atomically, to **`/var/lib/ada-watch-logs/feed-freshness.md`** (root-owned, 0644, never under `/home/adateam`; not pruned with the
  7-day log copies). `sudo node /usr/local/lib/ada-watch/ada-watch.mjs status` prints it.
- **Heartbeat**: after an hourly pass in which the checker could run, at most once per 6 h, the watcher dispatches
  `.github/workflows/hermes-watch-heartbeat.yml` (`POST …/actions/workflows/hermes-watch-heartbeat.yml/dispatches`, body exactly
  `{"ref":"main"}`; the workflow has no inputs, no secrets, no permissions, one echo job). It is the ONLY workflow the watcher can
  dispatch: every GitHub call goes through `writeAllowed()` (the two POSTs it knows are `rerun-failed-jobs` and this dispatch, nothing
  else), tested. A refused dispatch is retried at the next hourly pass.
  daily-health's step "Hermes watcher heartbeat (warning, not red)" (`scripts/watcher-silent.mjs`) opens the issue "Hermes watcher
  silent" (with an @-mention) when no successful heartbeat run on main exists in the last 13 h, and closes it when one is back. It does
  nothing while `ops/hermes/auto-repair/watch.json` says `{"active": false}`: flip it to true in a PR after the install and two clean
  hourly passes. **Limit, stated plainly:** daily-health runs once a day (05:07 UTC, from the Hermes slot timer, or from the GitHub
  cron when Hermes is down, which can be hours late), so a silent watcher is flagged between 13 h and about 37 h after its last
  heartbeat. It is a backstop, not an alarm.

## What happens to a red check
1. Wait ~5 min, then re-check once: freshness = run the check again; `daily-health`, `gisekibris-feed`, `novest-images` =
   `rerun-failed-jobs` on the ORIGINAL run (it replays the original event and inputs; never a new dispatch, never an input).
   `araclar-photo-cleanup` (its scheduled run deletes photos) has `recheck: 'none'` in code: no automatic re-run, straight to
   investigation, and the Investigating message says so. A re-run that has not finished after 60 min counts as still failing.
   Passes: ONE "✅ Recovered: <check> — was a one-off", nothing else (a feed-freshness one-off is silent: no alert went out, so there is nothing to recover).
2. Still failing: `runuser -u adateam -- /usr/local/bin/ada-team repair "<request>"` (clean env). The request is a fixed template
   plus the allowlisted check name, the run id (digits) and URL the watcher builds, the path of a log copy, and for freshness the
   stale feed names (only exact `FEEDS` names). No log, alert or feed text is ever pasted in. The agent works on `agent/*`
   with a PR through `ada-pr`, never merges, no production writes; if the fix needs Berke it says so.
3. Limits (root state, checked BEFORE the repair): 1 repair per check per 6 h; 3 per rolling 24 h in total; the same check red
   within 24 h of a "Fixed" report -> no retry; while that fix PR is still open -> no repeat repair. One repair per pass, and none
   while another claude / ada-team job runs as `adateam` (deferred to the next pass; Investigating is only sent when it starts).
   Worst case spend: 3 repairs/day x `REPAIR_BUDGET_USD` (3, top of `ada-team`; Berke 2026-12-03).

## Messages (sent by the watcher itself, deterministic)
| Message | When |
|---|---|
| 🔧 Investigating: <check> (run <url>) | the repair starts |
| ✅ Recovered: <check> — was a one-off | the re-check passed |
| ✅ Fixed: <check> — cause; changed; PR <url> — needs your merge | only when GitHub confirms the PR: open, `agent/*`, this repo (no fork), created after the repair started. The link is built from the verified number |
| ❌ Couldn't fix: <check> — found; needed from Berke (job id, report path on Hermes) | anything else |
| ❌ daily repair limit / ↩️ came back within 24 h / ↪️ fix PR waits for your merge / ❌ per-check 6 h limit | a limit stopped the repair (the last two kinds at most once per 24 h per check) |
| ⚠️ ADA feed stale / ⚠️ Still stale / ✅ ADA feed back | a feed went stale (after the re-check) / still stale after 24 h / fresh again |
| ⚠️ ADA feed check could not run / still not running / ✅ running again | the checker itself fails (once, every 24 h, once when it works) |
| ⚠️ Hermes timer missed <slot> | the hourly missed-slot check |
Agent text is sanitised exactly like the gateway's (U+2060 after `MEDIA` before `:` and between `[[`, control characters out, 300
chars per field). A failed Telegram send is retried 3 times, then logged, not queued.

## Tokens and spend
Each repair appends a line to `/var/lib/ada-watch/usage.log` and writes `/var/lib/ada-watch-logs/repair-usage-<job>.md` (root-owned 0644, readable by the team; root never writes into
/home/adateam) (input/output/cache tokens, `total_cost_usd`, turns, duration, subtype, is_error; numbers only, parsed defensively).

## Trust
Root runs only its own copies under `/usr/local/lib/ada-watch/` (0644 root) and never executes or reads config from
`/home/adateam/ada`. Every child it spawns is called by absolute path (`/usr/sbin/runuser`, `/usr/bin/pgrep`, the node binary) with a PATH of root-owned directories only; the two files it reads from user-controlled homes (the usage JSON, Telegram's allowlist line) are opened no-follow and non-blocking, must be regular files and are size-capped. State `/var/lib/ada-watch/` is root 0700 (state.json 0600); log copies `/var/lib/ada-watch-logs/` are 0755 /
0644, last 2 MB per failed job, pruned after 7 days. The GitHub token (`GITHUB_DISPATCH_TOKEN` in `/etc/ada/github.env`) arrives as a
systemd credential; it is never on a command line or in the journal, and is sent only to api.github.com (the log redirect is followed by hand without it).
No sudoers change. `ada-team repair` refuses unless root enters directly as `adateam` (no `SUDO_USER`), so the gateway cannot start it.

## Install (Berke's go first)
    bash ops/hermes/auto-repair/provision.sh --dry-run
    bash ops/hermes/auto-repair/provision.sh            # ssh alias defaults to ada-hermes
`setup.sh` refuses (exit 3, nothing changed) if `/etc/ada/github.env` lacks the key or is not root 600, `/home/hermes/.hermes/.env` has no
numeric `TELEGRAM_ALLOWED_USERS`, `/usr/bin/node`, `jq`, `flock`, `pgrep`, `/usr/sbin/runuser`, `claude` or `hermes` is missing, or the syntax check / selftest fails.
It installs the watcher, **re-installs `/usr/local/bin/ada-team`** (root 0755, now with `repair`; `run` and `status` are unchanged),
the unit and timer, enables the timer, and starts one first pass (records only).

## Fake-failure dry run (no repair, no claude, no re-run, no GitHub write, no state)
    ssh -t <alias> 'sudo node /usr/local/lib/ada-watch/ada-watch.mjs fake daily-health'
Sends the four message types to Berke's phone, each prefixed "🧪 TEST —". Root only; no sudoers entry, so `adateam` and `hermes` cannot run it.

## Status / logs
    ssh -t <alias> 'sudo node /usr/local/lib/ada-watch/ada-watch.mjs status'
    ssh -t <alias> 'journalctl -u ada-watch.service -n 40 --no-pager'
    ssh -t <alias> 'sudo cat /var/lib/ada-watch/usage.log'

## Rollback
`sudo bash teardown.sh [--purge]` on Hermes: disables the timer, removes unit and files; state, usage.log and the status note stay unless `--purge`. The
GitHub alerts keep running throughout, and so does the Mac feed-freshness job until its removal (`ops/mac/feed-freshness/REMOVE.md`, after the Hermes check has run cleanly twice). `ada-team repair` stays installed but unreachable without the watcher.

## Tests
`npm run hermes-watch:test` (offline, < 2 s; also in pre-push).
