#!/bin/bash
# Runs ON Hermes as root (provision.sh calls it): bash setup.sh --staging <dir>. Idempotent.
# Exit 3 = refused before changing anything. It never prints the token and never reads it beyond a key-present check.
set -euo pipefail
[[ $(id -u) -eq 0 ]] || { echo "run as root" >&2; exit 3; }
[[ ${1:-} == --staging && -n ${2:-} && -d $2 ]] || { echo "usage: setup.sh --staging <dir>" >&2; exit 3; }
STG=$2
ENVF=/etc/ada/github.env
[[ -f $ENVF ]] || { echo "REFUSED: $ENVF is missing" >&2; exit 3; }
grep -q '^GITHUB_DISPATCH_TOKEN=.' "$ENVF" || { echo "REFUSED: $ENVF has no GITHUB_DISPATCH_TOKEN line" >&2; exit 3; }
[[ $(stat -c '%u:%a' "$ENVF") == "0:600" ]] || { echo "REFUSED: $ENVF is not root-owned mode 600" >&2; exit 3; }
for f in ada-slot-dispatch 'ada-slot@.service' ada-slot-araclar-photo-cleanup.timer ada-slot-gisekibris-feed.timer ada-slot-gisekibris-feed-pm.timer ada-slot-daily-health.timer ada-slot-novest-images-am.timer ada-slot-novest-images-pm.timer; do
  [[ -f $STG/$f ]] || { echo "REFUSED: $f missing from staging" >&2; exit 3; }
done
install -o root -g root -m 0755 "$STG/ada-slot-dispatch" /usr/local/sbin/ada-slot-dispatch
install -o root -g root -m 0644 "$STG/ada-slot@.service" /etc/systemd/system/'ada-slot@.service'
TIMERS=()
for t in "$STG"/ada-slot-*.timer; do
  b=$(basename "$t"); install -o root -g root -m 0644 "$t" "/etc/systemd/system/$b"; TIMERS+=("$b")
done
systemctl daemon-reload
systemctl enable --now "${TIMERS[@]}"
rm -rf "$STG"
systemctl list-timers 'ada-slot-*' --no-pager
