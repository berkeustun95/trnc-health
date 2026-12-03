#!/bin/bash
# Runs ON Hermes as root (provision.sh calls it): bash setup.sh --staging <dir>. Idempotent.
# Exit 3 = refused before changing anything. It never prints the token and reads /etc/ada/github.env only for a key-present check.
set -euo pipefail
[[ $(id -u) -eq 0 ]] || { echo "run as root" >&2; exit 3; }
[[ ${1:-} == --staging && -n ${2:-} && -d $2 ]] || { echo "usage: setup.sh --staging <dir>" >&2; exit 3; }
STG=$2
ENVF=/etc/ada/github.env
HENV=/home/hermes/.hermes/.env
[[ -f $ENVF ]] || { echo "REFUSED: $ENVF is missing" >&2; exit 3; }
grep -q '^GITHUB_DISPATCH_TOKEN=.' "$ENVF" || { echo "REFUSED: $ENVF has no GITHUB_DISPATCH_TOKEN line" >&2; exit 3; }
[[ $(stat -c '%u:%a' "$ENVF") == "0:600" ]] || { echo "REFUSED: $ENVF is not root-owned mode 600" >&2; exit 3; }
grep -q '^TELEGRAM_ALLOWED_USERS=[0-9][0-9]*$' "$HENV" 2>/dev/null || { echo "REFUSED: $HENV has no numeric TELEGRAM_ALLOWED_USERS line" >&2; exit 3; }
for b in /usr/bin/node /usr/bin/jq /usr/bin/flock /usr/bin/pgrep /usr/local/bin/claude /home/hermes/.local/bin/hermes; do
  [[ -x $b ]] || { echo "REFUSED: $b is missing" >&2; exit 3; }
done
id adateam >/dev/null 2>&1 || { echo "REFUSED: user adateam does not exist" >&2; exit 3; }
FILES=(ada-watch.mjs watch-core.mjs check-feed-freshness.mjs slots.json lib/health-verdict.mjs lib/health-item-name.mjs lib/slot-timer.mjs ada-team ada-watch.service ada-watch.timer)
for f in "${FILES[@]}"; do [[ -f $STG/$f ]] || { echo "REFUSED: $f missing from staging" >&2; exit 3; }; done
bash -n "$STG/ada-team" || { echo "REFUSED: ada-team does not parse" >&2; exit 3; }
/usr/bin/node --check "$STG/ada-watch.mjs" && /usr/bin/node --check "$STG/watch-core.mjs" || { echo "REFUSED: node syntax check failed" >&2; exit 3; }
/usr/bin/node "$STG/ada-watch.mjs" selftest >/dev/null || { echo "REFUSED: ada-watch selftest failed" >&2; exit 3; }
[[ -d /home/adateam/ada/reports ]] || echo "note: /home/adateam/ada/reports does not exist yet; usage reports are skipped until it does" >&2

install -d -o root -g root -m 0755 /usr/local/lib/ada-watch /usr/local/lib/ada-watch/lib
# slots.json: the root-owned copy the hourly missed-slot check reads (re-run provision.sh when ops/hermes/slot-timer/slots.json changes, e.g. its active flag)
for f in ada-watch.mjs watch-core.mjs check-feed-freshness.mjs slots.json lib/health-verdict.mjs lib/health-item-name.mjs lib/slot-timer.mjs; do
  install -o root -g root -m 0644 "$STG/$f" "/usr/local/lib/ada-watch/$f"
done
# the `repair` command; run/status behave as before
install -o root -g root -m 0755 "$STG/ada-team" /usr/local/bin/ada-team
install -d -o root -g root -m 0700 /var/lib/ada-watch
install -d -o root -g root -m 0755 /var/lib/ada-watch-logs   # also holds feed-freshness.md (the status note, 0644, written by the watcher)
install -o root -g root -m 0644 "$STG/ada-watch.service" /etc/systemd/system/ada-watch.service
install -o root -g root -m 0644 "$STG/ada-watch.timer" /etc/systemd/system/ada-watch.timer
systemctl daemon-reload
systemctl enable --now ada-watch.timer
rm -rf "$STG"
# First pass now: it only RECORDS the runs already finished (nothing older is handled), does the first feed + slot check and writes the status note.
systemctl start ada-watch.service || echo "note: the first pass failed; see journalctl -u ada-watch.service" >&2
journalctl -u ada-watch.service -n 12 --no-pager || true
systemctl list-timers 'ada-watch*' --no-pager
