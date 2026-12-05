#!/bin/bash
# Removes the auto-repair watcher from Hermes. Run as root: sudo bash teardown.sh [--purge]. Idempotent.
# Keeps /var/lib/ada-watch (state, usage.log) and the log copies unless --purge. It does NOT put the old ada-team back:
# `repair` is inert without the watcher (refused unless root enters directly as adateam), so reinstalling it is optional.
set -euo pipefail
[[ $(id -u) -eq 0 ]] || { echo "run as root" >&2; exit 1; }
systemctl disable --now ada-watch.timer 2>/dev/null || true
systemctl stop ada-watch.service 2>/dev/null || true
rm -f /etc/systemd/system/ada-watch.timer /etc/systemd/system/ada-watch.service
rm -rf /usr/local/lib/ada-watch
systemctl daemon-reload
if [[ ${1:-} == --purge ]]; then rm -rf /var/lib/ada-watch /var/lib/ada-watch-logs; echo "removed, state and logs purged."; else echo "removed. State and usage.log kept in /var/lib/ada-watch (--purge deletes them)."; fi
