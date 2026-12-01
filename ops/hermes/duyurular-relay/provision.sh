#!/bin/bash
# Provisions the Duyurular relay on Hermes from the Mac, in one run:
#   bash ops/hermes/duyurular-relay/provision.sh [--dry-run] [<ssh-alias>]      (alias defaults to ada-hermes)
#   bash ops/hermes/duyurular-relay/provision.sh --rotate-cert [--dry-run] [<ssh-alias>]   replaces only the TLS certificate
#     (new key + cert made ON Hermes, the private TLS key never leaves it) and sets only DUYURULAR_RELAY_CA; the relay key is not involved
# The relay key is generated here, lives only in a shell variable (never a file, never argv, never printed) and goes
# straight into the GitHub production secret DUYURULAR_RELAY_KEY over stdin. Hermes only ever gets sha256(key).
# The public IP is read from `ssh -G <alias>` and is never printed or put on any command line.
# DUYURULAR_ROUTE (the GitHub variable that switches the route on) is never touched here.
# Every ssh call runs with -o LogLevel=ERROR; the calls that capture output send ssh's stderr to /dev/null and print a fixed
# message instead, so a resolved IP in ssh diagnostics never reaches the log. The interactive setup call keeps its stderr
# (sudo prompt, setup output): a host-key-mismatch error from ssh itself can still name the host there.
# Exit codes of setup.sh: 3 = refused before changing anything, other non-zero = failed after it may have started.
# bash 3.2 compatible (macOS /bin/bash). --dry-run prints every command with placeholders and runs nothing.
set -euo pipefail
[[ -z ${BASH_ENV:-} ]] || { echo "REFUSED: BASH_ENV is set" >&2; exit 1; }
case ":${SHELLOPTS:-}:" in
  *:xtrace:*) set +x; echo "REFUSED: xtrace is on (it would print the key)" >&2; exit 1;;
  *:allexport:*) echo "REFUSED: allexport is on (every shell variable, the key included, would reach child processes)" >&2; exit 1;;
esac
set +x
unset GH_DEBUG DEBUG SSLKEYLOGFILE
SSH=(ssh -o LogLevel=ERROR)

REPO=berkeustun95/trnc-health; PORT=8444
GH=${DUYURULAR_GH:-gh}
HERE=$(cd "$(dirname "$0")" && pwd)
FETCH_HOST=adakent.edu.tr
FETCH_URL=https://adakent.edu.tr/robots.txt
DENIED_HOST=example.com
TEARDOWN='/usr/local/lib/duyurular-relay/teardown.sh'

DRY=0; ROT=0; ALIAS=ada-hermes; SEEN_ALIAS=0
for a in "$@"; do
  case $a in
    --dry-run) DRY=1;;
    --rotate-cert) ROT=1;;
    -*) echo "usage: provision.sh [--rotate-cert] [--dry-run] [<ssh-alias>]" >&2; exit 1;;
    *) (( SEEN_ALIAS == 0 )) || { echo "usage: provision.sh [--rotate-cert] [--dry-run] [<ssh-alias>]" >&2; exit 1; }
       ALIAS=$a; SEEN_ALIAS=1;;
  esac
done
[[ $ALIAS =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || { echo "REFUSED: odd ssh alias" >&2; exit 1; }

if (( DRY && ROT )); then
  A='<ssh-alias>'
  echo "DRY RUN: nothing below is executed (no network, no ssh)"
  cat <<EOF
+ ssh -o LogLevel=ERROR -G $A | hostname line -> public IPv4, validated, never printed (setup.sh's private-range rules)
+ $GH api repos/$REPO/environments/production/secrets/public-key >/dev/null   # preflight; on 403: refuse, nothing changed
+ mktemp -d (700) holding setup.sh ip   # no relay key, no hash; trap-deleted
+ COPYFILE_DISABLE=1 tar --no-xattrs -c ... | ssh -o LogLevel=ERROR $A 'umask 077; d=\$(mktemp -d /tmp/duyurular-relay.XXXXXX) && tar -x -C "\$d" && printf %s "\$d"' 2>/dev/null   # -> <staging-dir>; ssh stderr discarded, a fixed message on failure
+ ssh -o LogLevel=ERROR -t $A 'sudo bash <staging-dir>/setup.sh --rotate-cert --staging <staging-dir>'   # sudo may prompt; exit 3 = refused before changing anything; stderr kept (a host-key-mismatch error from ssh itself can still name the host)
+ ssh -o LogLevel=ERROR $A 'cat <staging-dir>/tls.crt && rm -rf <staging-dir>' 2>/dev/null   # public certificate only
+ openssl x509 -in <public cert> -noout -text   # must parse, be EC P-256, IP SAN equals <ip> (compared, not printed); prints only the sha256 fingerprint
+ curl -q -K - (proxy url on stdin) --proxy-cacert <NEW public cert>: CONNECT without key -> 407   # proves the pin works; keyed checks are impossible here: the Mac does not have the relay key in a rotation
+ (any FAIL: stop, set no secret; if setup.sh already replaced the certificate, say plainly: the relay serves the NEW one, GitHub pins the OLD one, recovery = re-run --rotate-cert)
+ printf %s "<public cert PEM>" | $GH secret set DUYURULAR_RELAY_CA --env production --repo $REPO
note: relay requests of a duyurular-fetch run between the relay restart and this secret update fail TLS pinning; those runs fall back to direct fetches (no failure) during the gap.
reminder: DUYURULAR_RELAY_KEY, DUYURULAR_RELAY_URL and the variable DUYURULAR_ROUTE are not touched
EOF
  exit 0
fi
if (( DRY )); then
  A='<ssh-alias>'
  echo "DRY RUN: nothing below is executed (no network, no ssh)"
  cat <<EOF
+ ssh -o LogLevel=ERROR -G $A | hostname line -> public IPv4, validated, never printed (setup.sh's private-range rules)
+ $GH api repos/$REPO/environments/production/secrets/public-key >/dev/null   # preflight; on 403: refuse, nothing changed
+ KEY=\$(openssl rand -hex 32)   # shell variable only: no file, no argv, no echo
+ HASH=\$(printf %s "\$KEY" | shasum -a 256 | cut -d' ' -f1)   # <sha256(key)>
+ mktemp -d (700) holding relay.mjs allowed-hosts.json duyurular-relay.service setup.sh teardown.sh key.sha256 ip   # trap-deleted
+ COPYFILE_DISABLE=1 tar --no-xattrs -c ... | ssh -o LogLevel=ERROR $A 'umask 077; d=\$(mktemp -d /tmp/duyurular-relay.XXXXXX) && tar -x -C "\$d" && printf %s "\$d"' 2>/dev/null   # -> <staging-dir>; ssh stderr discarded, a fixed message on failure
+ ssh -o LogLevel=ERROR -t $A 'sudo bash <staging-dir>/setup.sh --staging <staging-dir>'   # sudo may prompt; exit 3 = refused before changing anything; stderr kept (a host-key-mismatch error from ssh itself can still name the host)
+ ssh -o LogLevel=ERROR $A 'cat <staging-dir>/tls.crt && rm -rf <staging-dir>' 2>/dev/null   # public certificate only
+ openssl x509 -in <public cert> -noout -text   # must parse, be EC P-256, IP SAN equals <ip> (compared, not printed); prints only the sha256 fingerprint
+ curl -q -K - (proxy url + target on stdin) --proxy-cacert <public cert>: CONNECT $DENIED_HOST:443 with no key -> 407   # proves the pin works
+ curl -q -K - (proxy url + Proxy-Authorization header on stdin) CONNECT $DENIED_HOST:443 with key -> 403   # not on the allowlist
+ curl -q -K - (same) GET $FETCH_URL through the tunnel with key -> 200, the site's own TLS verified by curl   # status codes only, no body printed
+ (any FAIL: stop, set no secret, print: ssh -t $A sudo bash $TEARDOWN; no teardown advice when setup.sh exited 3 = refused before changing anything)
+ printf %s "\$KEY" | $GH secret set DUYURULAR_RELAY_KEY --env production --repo $REPO
+ printf %s "https://<ip>:$PORT" | $GH secret set DUYURULAR_RELAY_URL --env production --repo $REPO
+ printf %s "<public cert PEM>" | $GH secret set DUYURULAR_RELAY_CA --env production --repo $REPO
+ unset KEY
reminder: the variable DUYURULAR_ROUTE is not touched; it stays unset until Berke sets it
EOF
  exit 0
fi

WORK=""; STG=""; KEY=""; INSTALLED=0; SET_DONE=""; SETUP_DONE=0; SETUP_REFUSED=0
cleanup() { [[ -z $WORK ]] || rm -rf "$WORK"; KEY=""; }
trap cleanup EXIT
fail() {
  echo "FAILED: $*" >&2
  if [[ -z $SET_DONE ]]; then
    echo "No GitHub secret was set." >&2
  else
    echo "GitHub secrets ALREADY set in this run:${SET_DONE}. The ones not listed were NOT set, so the secrets are now inconsistent; do not set DUYURULAR_ROUTE." >&2
  fi
  if (( SETUP_REFUSED )); then
    echo "setup.sh refused before changing anything on Hermes; there is nothing to remove or restore." >&2
  elif (( ROT && SETUP_DONE )); then
    echo "The relay now serves the NEW certificate, but GitHub still pins the OLD one (DUYURULAR_RELAY_CA was not updated). Relay-routed runs fail TLS pinning until this is fixed. Recovery: re-run provision.sh --rotate-cert. Teardown is not needed." >&2
  elif (( ROT )); then
    echo "The relay stays installed (rotation changes only its certificate; setup.sh restores the old pair if the service would not restart). Teardown is not needed." >&2
  elif (( INSTALLED )); then
    echo "To remove the relay from Hermes: ssh -t $ALIAS sudo bash $TEARDOWN" >&2
  else
    echo "setup.sh had not run yet; nothing was installed on Hermes." >&2
  fi
  exit 1
}

for c in ssh openssl shasum curl tar awk; do command -v "$c" >/dev/null || fail "$c not found on this Mac"; done
command -v "$GH" >/dev/null || fail "$GH not found on this Mac"

# Same rules as setup.sh (a public, non-private IPv4).
valid_public_ipv4() {
  local ip=$1 o
  [[ $ip =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || return 1
  for o in "${BASH_REMATCH[@]:1}"; do (( 10#$o <= 255 )) || return 1; done
  [[ $ip =~ ^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.|2(2[4-9]|[3-5][0-9])\.) ]] && return 1
  return 0
}

IP=$("${SSH[@]}" -G "$ALIAS" 2>/dev/null | awk '$1=="hostname"{print $2; exit}') || IP=""
valid_public_ipv4 "$IP" || fail "the ssh alias '$ALIAS' does not resolve (ssh -G hostname) to a public IPv4 address"

GHERR=$("$GH" api "repos/$REPO/environments/production/secrets/public-key" 2>&1 >/dev/null) && GHRC=0 || GHRC=$?
if (( GHRC != 0 )); then
  if [[ $GHERR == *403* ]]; then
    echo "REFUSED: the GitHub identity in use cannot write production environment secrets (needs the Environments: write permission); nothing was changed" >&2
  else
    echo "REFUSED: the GitHub preflight for production environment secrets failed; nothing was changed" >&2
  fi
  exit 1
fi

WORK=$(mktemp -d); chmod 700 "$WORK"
mkdir "$WORK/up"
if (( ROT )); then
  UPFILES="setup.sh ip"
  cp "$HERE/setup.sh" "$WORK/up/setup.sh"
else
  KEY=$(openssl rand -hex 32)
  [[ $KEY =~ ^[0-9a-f]{64}$ ]] || fail "key generation returned an unexpected value"
  HASH=$(printf %s "$KEY" | shasum -a 256 | cut -d' ' -f1)
  [[ $HASH =~ ^[0-9a-f]{64}$ ]] || fail "hash computation returned an unexpected value"
  UPFILES="relay.mjs allowed-hosts.json duyurular-relay.service setup.sh teardown.sh key.sha256 ip"
  for f in relay.mjs allowed-hosts.json duyurular-relay.service setup.sh teardown.sh; do cp "$HERE/$f" "$WORK/up/$f"; done
  printf '%s\n' "$HASH" > "$WORK/up/key.sha256"
fi
printf '%s\n' "$IP" > "$WORK/up/ip"
STG=$(COPYFILE_DISABLE=1 tar --no-xattrs -c -C "$WORK/up" $UPFILES \
  | "${SSH[@]}" "$ALIAS" 'umask 077; d=$(mktemp -d /tmp/duyurular-relay.XXXXXX) && tar -x -C "$d" && printf %s "$d"' 2>/dev/null) || fail "ssh to $ALIAS failed (uploading the staging files to Hermes)"
rm -rf "$WORK/up"
[[ $STG =~ ^/tmp/duyurular-relay\.[A-Za-z0-9]+$ ]] || fail "unexpected staging path from Hermes"

SETUP_ARGS="--staging $STG"; (( ROT == 0 )) || SETUP_ARGS="--rotate-cert --staging $STG"
echo "note: ssh's own host-key-mismatch error, if one appears below, can still name the host; nothing else here prints it." >&2
SRC=0
"${SSH[@]}" -t "$ALIAS" "sudo bash $STG/setup.sh $SETUP_ARGS" || SRC=$?
if (( SRC != 0 )); then
  "${SSH[@]}" "$ALIAS" "rm -rf $STG" >/dev/null 2>&1 || true
  if (( SRC == 3 )); then SETUP_REFUSED=1; fail "setup.sh on Hermes refused (exit 3)"; fi
  INSTALLED=1
  fail "setup.sh on Hermes failed (exit $SRC)"
fi
INSTALLED=1; SETUP_DONE=1

PEM=$("${SSH[@]}" "$ALIAS" "cat $STG/tls.crt && rm -rf $STG" 2>/dev/null) || fail "ssh to $ALIAS failed (fetching the public certificate)"
[[ $PEM == *"BEGIN CERTIFICATE"* && $PEM != *"PRIVATE KEY"* ]] || fail "the fetched file is not a public certificate"
CA="$WORK/ca.pem"
printf '%s\n' "$PEM" > "$CA"
chmod 600 "$CA"
TXT=$(openssl x509 -in "$CA" -noout -text 2>/dev/null) || fail "the certificate does not parse"
[[ $TXT == *prime256v1* || $TXT == *P-256* ]] || fail "the certificate is not EC P-256"
SAN_RE="IP Address:${IP//./\\.}([^0-9.]|\$)"
[[ $TXT =~ $SAN_RE ]] || fail "the certificate's IP SAN does not equal the server address"
echo "certificate: $(openssl x509 -in "$CA" -noout -fingerprint -sha256 2>/dev/null)"

# The proxy url, the target and the Proxy-Authorization header go to curl on stdin (-K -): the IP and the key are on no
# command line. `-w` prints one code: http_connect (the proxy's answer to CONNECT) or http_code (the site's answer through the tunnel).
rcurl() {
  local withkey=$1 target=$2 code=$3 out=$4
  {
    printf 'proxy = "https://%s:%s"\n' "$IP" "$PORT"
    printf 'url = "%s"\n' "$target"
    if [[ $withkey == key ]]; then printf 'proxy-header = "Proxy-Authorization: Bearer %s"\n' "$KEY"; fi
  } | curl -q -sS -K - --max-time 60 --proxy-cacert "$CA" -o "$out" -w "%{$code}" 2>/dev/null || true
}
FAILS=0
check() {
  local name=$1 want=$2 got=$3
  if [[ $got == "$want" ]]; then echo "  PASS $name -> $got"; else echo "  FAIL $name -> $got (wanted $want)"; FAILS=$((FAILS+1)); fi
}
if (( ROT )); then
  echo "keyed checks are skipped in a rotation: this Mac does not have the relay key (only GitHub does). The no-key check below proves the NEW certificate pin works."
  check "CONNECT without key, NEW certificate pinned" 407 "$(rcurl nokey "https://$DENIED_HOST/" http_connect /dev/null)"
  (( FAILS == 0 )) || fail "the new certificate does not pass the pinned check"
  echo "note: relay requests of a duyurular-fetch run between the relay restart and the DUYURULAR_RELAY_CA update below fail TLS pinning; those runs fall back to direct fetches (no failure) during the gap."
  printf %s "$PEM" | "$GH" secret set DUYURULAR_RELAY_CA --env production --repo "$REPO" || fail "setting DUYURULAR_RELAY_CA failed (the relay already serves the NEW certificate: set DUYURULAR_RELAY_CA by hand from the certificate, or run --rotate-cert again)"
  echo "set DUYURULAR_RELAY_CA"
  echo "Done. Only DUYURULAR_RELAY_CA was changed (DUYURULAR_RELAY_KEY, DUYURULAR_RELAY_URL and DUYURULAR_ROUTE are untouched)."
  exit 0
fi
echo "checks through the public port:"
check "CONNECT without key (certificate pin)" 407 "$(rcurl nokey "https://$DENIED_HOST/" http_connect /dev/null)"
check "CONNECT $DENIED_HOST:443 with key (not on the allowlist)" 403 "$(rcurl key "https://$DENIED_HOST/" http_connect /dev/null)"
check "GET $FETCH_URL through the tunnel (positive control, the site's TLS verified by curl)" 200 "$(rcurl key "$FETCH_URL" http_code /dev/null)"
(( FAILS == 0 )) || fail "$FAILS check(s) failed"

set_secret() { printf %s "$2" | "$GH" secret set "$1" --env production --repo "$REPO"; }
set_secret DUYURULAR_RELAY_KEY "$KEY" || fail "setting DUYURULAR_RELAY_KEY failed"
echo "set DUYURULAR_RELAY_KEY"; SET_DONE="$SET_DONE DUYURULAR_RELAY_KEY"
set_secret DUYURULAR_RELAY_URL "https://$IP:$PORT" || fail "setting DUYURULAR_RELAY_URL failed"
echo "set DUYURULAR_RELAY_URL"; SET_DONE="$SET_DONE DUYURULAR_RELAY_URL"
set_secret DUYURULAR_RELAY_CA "$PEM" || fail "setting DUYURULAR_RELAY_CA failed"
echo "set DUYURULAR_RELAY_CA"; SET_DONE="$SET_DONE DUYURULAR_RELAY_CA"
unset KEY
echo "Done. The variable DUYURULAR_ROUTE is NOT touched and is still unset: the relay is installed and tested but unused until Berke sets it."
