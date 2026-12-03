#!/bin/bash
# Removes the slot timers from Hermes. Run as root: sudo bash teardown.sh. Idempotent. The GitHub cron keeps running.
set -euo pipefail
[[ $(id -u) -eq 0 ]] || { echo "run as root" >&2; exit 1; }
shopt -s nullglob
for f in /etc/systemd/system/ada-slot-*.timer; do
  systemctl disable --now "$(basename "$f")" || true
  rm -f "$f"
done
rm -f /etc/systemd/system/'ada-slot@.service' /usr/local/sbin/ada-slot-dispatch
systemctl daemon-reload
echo "removed. Also set \"active\": false in ops/hermes/slot-timer/slots.json (PR) so the watcher's missed-slot check and the daily-health warning stop."
