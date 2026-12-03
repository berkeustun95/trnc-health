#!/bin/bash
# Installs the auto-repair watcher on Hermes from the Mac:
#   bash ops/hermes/auto-repair/provision.sh [--dry-run] [<ssh-alias>]      (alias defaults to ada-hermes)
# It uploads the watcher, its root-owned copies of the feed checker and libs, ada-team (with the new `repair` command), the unit
# and the timer, and runs setup.sh with sudo. It sets no secret: the GitHub token is the one already in /etc/ada/github.env
# (root-only); setup.sh only checks that the key is there and never prints it. The host is never printed. Every ssh call runs
# with -o LogLevel=ERROR and ssh's stderr is discarded on captured calls.
# Exit 3 from setup.sh = refused before changing anything. bash 3.2 compatible. --dry-run runs nothing.
set -euo pipefail
[[ -z ${BASH_ENV:-} ]] || { echo "REFUSED: BASH_ENV is set" >&2; exit 1; }
case ":${SHELLOPTS:-}:" in *:xtrace:*) set +x; echo "REFUSED: xtrace is on" >&2; exit 1;; esac
set +x
SSH=(ssh -o LogLevel=ERROR)
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
DRY=0; ALIAS=ada-hermes; SEEN=0
for a in "$@"; do
  case $a in
    --dry-run) DRY=1;;
    -*) echo "usage: provision.sh [--dry-run] [<ssh-alias>]" >&2; exit 1;;
    *) (( SEEN == 0 )) || { echo "usage: provision.sh [--dry-run] [<ssh-alias>]" >&2; exit 1; }; ALIAS=$a; SEEN=1;;
  esac
done
[[ $ALIAS =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || { echo "REFUSED: odd ssh alias" >&2; exit 1; }
# source -> name in the staging dir (the layout the root-owned install needs: lib/ next to the checker)
SRCS="ops/hermes/auto-repair/ada-watch.mjs ops/hermes/auto-repair/watch-core.mjs ops/hermes/auto-repair/ada-watch.service ops/hermes/auto-repair/ada-watch.timer ops/hermes/auto-repair/setup.sh ops/hermes/ada-team scripts/check-feed-freshness.mjs ops/hermes/slot-timer/slots.json scripts/lib/health-verdict.mjs scripts/lib/health-item-name.mjs scripts/lib/slot-timer.mjs"
if (( DRY )); then
  A='<ssh-alias>'
  echo "DRY RUN: nothing below is executed (no network, no ssh)"
  cat <<EOT
+ stage locally (temp dir, removed after): ada-watch.mjs watch-core.mjs ada-watch.service ada-watch.timer setup.sh ada-team check-feed-freshness.mjs slots.json lib/{health-verdict,health-item-name,slot-timer}.mjs
+ COPYFILE_DISABLE=1 tar --no-xattrs -c -C <local-stage> . | ssh -o LogLevel=ERROR $A 'umask 077; d=\$(mktemp -d /tmp/ada-watch.XXXXXX) && tar -x -C "\$d" && printf %s "\$d"' 2>/dev/null   # -> <staging-dir>
+ ssh -o LogLevel=ERROR -t $A 'sudo bash <staging-dir>/setup.sh --staging <staging-dir>'   # checks /etc/ada/github.env (key, root 600), the Telegram allowlist line, node/jq/flock/pgrep/claude; syntax + selftest; installs under /usr/local/lib/ada-watch (root 0644), ada-team (0755 root), unit + timer; enable --now; one first pass that only records
note: no secret is set or read; no sudoers change; adateam and hermes get no way to start the unit or read its state
EOT
  exit 0
fi
command -v ssh >/dev/null && command -v tar >/dev/null || { echo "FAILED: ssh or tar not found" >&2; exit 1; }
STAGE=$(mktemp -d "${TMPDIR:-/tmp}/ada-watch-stage.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/lib"
for f in $SRCS; do
  [[ -f $ROOT/$f ]] || { echo "FAILED: $f not found in the repo" >&2; exit 1; }
  case $f in scripts/lib/*) cp "$ROOT/$f" "$STAGE/lib/";; *) cp "$ROOT/$f" "$STAGE/";; esac
done
STG=$(COPYFILE_DISABLE=1 tar --no-xattrs -c -C "$STAGE" . \
  | "${SSH[@]}" "$ALIAS" 'umask 077; d=$(mktemp -d /tmp/ada-watch.XXXXXX) && tar -x -C "$d" && printf %s "$d"' 2>/dev/null) || { echo "FAILED: ssh to $ALIAS failed (upload)" >&2; exit 1; }
[[ $STG =~ ^/tmp/ada-watch\.[A-Za-z0-9]+$ ]] || { echo "FAILED: unexpected staging path from Hermes" >&2; exit 1; }
SRC=0
"${SSH[@]}" -t "$ALIAS" "sudo bash $STG/setup.sh --staging $STG" || SRC=$?
if (( SRC != 0 )); then
  "${SSH[@]}" "$ALIAS" "rm -rf $STG" >/dev/null 2>&1 || true
  if (( SRC == 3 )); then echo "REFUSED by setup.sh; nothing changed on Hermes." >&2; else echo "FAILED: setup.sh exit $SRC. To remove: ssh -t $ALIAS sudo bash <teardown.sh from this folder>" >&2; fi
  exit 1
fi
echo "Installed. Fake-failure dry run (sends 4 messages marked TEST to Berke's phone; no repair, no re-run, no state):"
echo "  ssh -t $ALIAS 'sudo node /usr/local/lib/ada-watch/ada-watch.mjs fake daily-health'"
echo "State:  ssh -t $ALIAS 'sudo node /usr/local/lib/ada-watch/ada-watch.mjs status'"
