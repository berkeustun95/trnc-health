#!/bin/bash
# Installs the slot timers on Hermes from the Mac:
#   bash ops/hermes/slot-timer/provision.sh [--dry-run] [<ssh-alias>]      (alias defaults to ada-hermes)
# It uploads the wrapper, the unit and the six timers, and runs setup.sh with sudo. It sets no secret: the dispatch token
# is the one already in /etc/ada/github.env (root-only); setup.sh only checks that the key is there and never prints it.
# The host is never printed. Every ssh call runs with -o LogLevel=ERROR and ssh's stderr is discarded on captured calls.
# Exit 3 from setup.sh = refused before changing anything. bash 3.2 compatible. --dry-run runs nothing.
set -euo pipefail
[[ -z ${BASH_ENV:-} ]] || { echo "REFUSED: BASH_ENV is set" >&2; exit 1; }
case ":${SHELLOPTS:-}:" in *:xtrace:*) set +x; echo "REFUSED: xtrace is on" >&2; exit 1;; esac
set +x
SSH=(ssh -o LogLevel=ERROR)
HERE=$(cd "$(dirname "$0")" && pwd)
DRY=0; ALIAS=ada-hermes; SEEN=0
for a in "$@"; do
  case $a in
    --dry-run) DRY=1;;
    -*) echo "usage: provision.sh [--dry-run] [<ssh-alias>]" >&2; exit 1;;
    *) (( SEEN == 0 )) || { echo "usage: provision.sh [--dry-run] [<ssh-alias>]" >&2; exit 1; }; ALIAS=$a; SEEN=1;;
  esac
done
[[ $ALIAS =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || { echo "REFUSED: odd ssh alias" >&2; exit 1; }
FILES="ada-slot-dispatch ada-slot@.service ada-slot-araclar-photo-cleanup.timer ada-slot-gisekibris-feed.timer ada-slot-gisekibris-feed-pm.timer ada-slot-daily-health.timer ada-slot-novest-images-am.timer ada-slot-novest-images-pm.timer setup.sh"
if (( DRY )); then
  A='<ssh-alias>'
  echo "DRY RUN: nothing below is executed (no network, no ssh)"
  cat <<EOT
+ COPYFILE_DISABLE=1 tar --no-xattrs -c $FILES | ssh -o LogLevel=ERROR $A 'umask 077; d=\$(mktemp -d /tmp/ada-slot.XXXXXX) && tar -x -C "\$d" && printf %s "\$d"' 2>/dev/null   # -> <staging-dir>
+ ssh -o LogLevel=ERROR -t $A 'sudo bash <staging-dir>/setup.sh --staging <staging-dir>'   # checks /etc/ada/github.env (key present, root 600), installs wrapper 0755 root + units, daemon-reload, enable --now the 6 timers, prints systemctl list-timers 'ada-slot-*'
note: no secret is set or read; no sudoers change; adateam gets no way to start the units
EOT
  exit 0
fi
command -v ssh >/dev/null && command -v tar >/dev/null || { echo "FAILED: ssh or tar not found" >&2; exit 1; }
STG=$(COPYFILE_DISABLE=1 tar --no-xattrs -c -C "$HERE" $FILES \
  | "${SSH[@]}" "$ALIAS" 'umask 077; d=$(mktemp -d /tmp/ada-slot.XXXXXX) && tar -x -C "$d" && printf %s "$d"' 2>/dev/null) || { echo "FAILED: ssh to $ALIAS failed (upload)" >&2; exit 1; }
[[ $STG =~ ^/tmp/ada-slot\.[A-Za-z0-9]+$ ]] || { echo "FAILED: unexpected staging path from Hermes" >&2; exit 1; }
SRC=0
"${SSH[@]}" -t "$ALIAS" "sudo bash $STG/setup.sh --staging $STG" || SRC=$?
if (( SRC != 0 )); then
  "${SSH[@]}" "$ALIAS" "rm -rf $STG" >/dev/null 2>&1 || true
  if (( SRC == 3 )); then echo "REFUSED by setup.sh; nothing changed on Hermes." >&2; else echo "FAILED: setup.sh exit $SRC. To remove: ssh -t $ALIAS sudo bash <teardown.sh from this folder>" >&2; fi
  exit 1
fi
echo "Installed. Hand test (one real dispatch of daily-health):"
echo "  ssh -t $ALIAS 'sudo systemctl start ada-slot@daily-health.service; journalctl -u ada-slot@daily-health.service -n 5 --no-pager'"
