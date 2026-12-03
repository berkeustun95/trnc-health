# Hermes auto-repair watcher

When a check goes red, the team on Hermes looks at it, fixes what it can in a PR, and reports on Telegram, instead of only
alerting Berke. A root-owned systemd timer runs `ada-watch.mjs tick` every 15 min. Decisions are made in code
(`watch-core.mjs`, pure, tested offline), never in a prompt; the agent only gets a fixed request and writes a PR.

## What it watches
- Runs of `daily-health`, `gisekibris-feed`, `novest-images`, `araclar-photo-cleanup` that ended `failure` / `timed_out` on
  `main`, event `schedule` or a timer-slot run (title exactly `<workflow> (timer slot)`). Hand dispatches, cancelled and
  skipped runs never count. Each red run id is handled once; the first pass after install records what is already there and
  handles nothing older; runs older than 24 h are ignored.
- `feed-freshness`: the root-owned copy of `scripts/check-feed-freshness.mjs`, about once per hour. Stale = a failure. An
  UNREADABLE result (could not reach GitHub) is not repaired: one "Couldn't run the feed check" message, at most once per 24 h.
  A feed that is already stale at install time is recorded, not handled.

## What happens to a red check
1. Wait ~5 min, then re-check once: freshness = run the check again; `daily-health`, `gisekibris-feed`, `novest-images` =
   `rerun-failed-jobs` on the ORIGINAL run (it replays the original event and inputs; never a new dispatch, never an input).
   `araclar-photo-cleanup` (its scheduled run deletes photos) has `recheck: 'none'` in code: no automatic re-run, straight to
   investigation, and the Investigating message says so. A re-run that has not finished after 60 min counts as still failing.
   Passes: ONE "✅ Recovered: <check> — was a one-off", nothing else.
2. Still failing: `runuser -u adateam -- /usr/local/bin/ada-team repair "<request>"` (clean env). The request is a fixed template
   plus the allowlisted check name, the run id (digits) and URL the watcher builds, the path of a log copy, and for freshness the
   stale feed names (only exact `FEEDS` names). No log, alert or feed text is ever pasted in. The agent works on `agent/*`
   with a PR through `ada-pr`, never merges, no production writes; if the fix needs Berke it says so.
3. Limits (root state, checked BEFORE the repair): 1 repair per check per 6 h; 3 per rolling 24 h in total; the same check red
   within 24 h of a "Fixed" report -> no retry; while that fix PR is still open -> no repeat repair. One repair per pass, and none
   while another claude / ada-team job runs as `adateam` (deferred to the next pass; Investigating is only sent when it starts).
   Worst case spend: 3 repairs/day x `REPAIR_BUDGET_USD` (10, top of `ada-team`).

## Messages (sent by the watcher itself, deterministic)
| Message | When |
|---|---|
| 🔧 Investigating: <check> (run <url>) | the repair starts |
| ✅ Recovered: <check> — was a one-off | the re-check passed |
| ✅ Fixed: <check> — cause; changed; PR <url> — needs your merge | only when GitHub confirms the PR: open, `agent/*`, this repo (no fork), created after the repair started. The link is built from the verified number |
| ❌ Couldn't fix: <check> — found; needed from Berke (job id, report path on Hermes) | anything else |
| ❌ daily repair limit / ↩️ came back within 24 h / ↪️ fix PR waits for your merge / ❌ per-check 6 h limit | a limit stopped the repair (the last two kinds at most once per 24 h per check) |
| ❌ Couldn't run the feed check | freshness unreadable (once per 24 h) |
Agent text is sanitised exactly like the gateway's (U+2060 after `MEDIA` before `:` and between `[[`, control characters out, 300
chars per field). A failed Telegram send is retried 3 times, then logged, not queued.

## Tokens and spend
Each repair appends a line to `/var/lib/ada-watch/usage.log` and writes `reports/repair-usage-<job>.md` in the team's reports
folder (input/output/cache tokens, `total_cost_usd`, turns, duration, subtype, is_error; numbers only, parsed defensively).

## Trust
Root runs only its own copies under `/usr/local/lib/ada-watch/` (0644 root) and never executes or reads config from
`/home/adateam/ada`. State `/var/lib/ada-watch/` is root 0700 (state.json 0600); log copies `/var/lib/ada-watch-logs/` are 0755 /
0644, last 2 MB per failed job, pruned after 7 days. The GitHub token (`GITHUB_DISPATCH_TOKEN` in `/etc/ada/github.env`) arrives as a
systemd credential; it is never on a command line or in the journal, and is sent only to api.github.com (the log redirect is followed by hand without it).
No sudoers change. `ada-team repair` refuses unless root enters directly as `adateam` (no `SUDO_USER`), so the gateway cannot start it.

## Install (Berke's go first)
    bash ops/hermes/auto-repair/provision.sh --dry-run
    bash ops/hermes/auto-repair/provision.sh            # ssh alias defaults to ada-hermes
`setup.sh` refuses (exit 3, nothing changed) if `/etc/ada/github.env` lacks the key or is not root 600, `/home/hermes/.hermes/.env` has no
numeric `TELEGRAM_ALLOWED_USERS`, `/usr/bin/node`, `jq`, `flock`, `pgrep`, `claude` or `hermes` is missing, or the syntax check / selftest fails.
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
`sudo bash teardown.sh [--purge]` on Hermes: disables the timer, removes unit and files; state and usage.log stay unless `--purge`. The
GitHub alerts and the Mac check keep running throughout. `ada-team repair` stays installed but unreachable without the watcher.

## Tests
`npm run hermes-watch:test` (offline, < 2 s; also in pre-push).
