#!/bin/bash
# Run with bash from the repository root. Only temporary files and synthetic services.
set -euo pipefail
script=scripts/install-server.sh
bash -n "$script"
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
sed -n '/^die() /p; /^# Installer helpers/,/^# End installer helpers/p' "$script" > "$root/helpers"
. "$root/helpers"
ENV_FILE="$root/.env"
UNIT_FILE="$root/posnic.service"
OWNER_DIR="$root"
PORT=3012
chown() { :; }
sync() {
  echo "flush" >> "$root/events"
  if [ "${stop:-}" = before ] && [ "$2" != "$root" ]; then return 1; fi
  if [ "${stop:-}" = after ] && [ "$2" = "$root" ]; then return 1; fi
}
broken() { echo partial; return 1; }
fail() { echo "FAIL $*" >&2; exit 1; }
reject() {
  if ( "$@" ) > "$root/output" 2>&1; then fail "accepted $*"; fi
}
check_install_files
for target in "$ENV_FILE" "$UNIT_FILE"; do
  reject publish_file "$target" 600 fixture broken
  [ ! -e "$target" ] || fail 'partial file visible'
  stop=before
  reject publish_file "$target" 600 fixture echo complete
  [ ! -e "$target" ] || fail 'premature rename'
  stop=after
  reject publish_file "$target" 600 fixture echo ExecStart=complete
  [ "$(cat "$target")" = ExecStart=complete ] || fail 'post-rename data'
  unset stop
  reject publish_file "$target" 600 fixture echo overwrite
  [ "$(cat "$target")" = ExecStart=complete ] || fail 'existing config overwritten'
  check_install_files
done
echo preserved > "$OWNER_DIR/owner.txt"
for file in "$ENV_FILE" "$UNIT_FILE" "$OWNER_DIR/owner.txt"; do
  mv "$file" "$file.backup"
  : > "$file"
  reject check_install_files
  grep -q 'verified backup' "$root/output"
  mv "$file.backup" "$file"
done
mv "$ENV_FILE" "$ENV_FILE.saved"
reject check_install_files
mv "$ENV_FILE.saved" "$ENV_FILE"
check_install_files
[ "$(cat "$OWNER_DIR/owner.txt")" = preserved ]
echo 'PASS partial writer, flush interruptions, retained files, damaged and missing configuration'

# Evaluate the actual default and branch guard without touching a checkout.
(
  APP_DIR="$root/fixture"
  unset POSNIC_BRANCH
  sed -n '/^BRANCH=/p' "$script" > "$root/branch"
  . "$root/branch"
  [ "$BRANCH" = main ]
  check_checkout_branch
  mkdir -p "$APP_DIR/.git"
  git() {
    [ "$*" = "-C $APP_DIR branch --show-current" ] || return 1
    echo "$fixtureBranch"
  }
  fixtureBranch=main
  check_checkout_branch
  fixtureBranch=develop
  reject check_checkout_branch
  POSNIC_BRANCH=develop
  . "$root/branch"
  check_checkout_branch
  fixtureBranch=main
  reject check_checkout_branch
  fixtureBranch=
  reject check_checkout_branch
  git() { return 1; }
  reject check_checkout_branch
)
echo 'PASS fresh main, explicit develop, mismatched, detached and unreadable checkout'

# A repeated interactive installer must stop before service reload or checkout.
sed -n '/^# Reject an explicit repeat/,/^fi$/p' "$script" > "$root/guard"
grep -q 'setup is already complete' "$root/guard"
(
  ENV_FILE="$root/repeat-env"
  UNIT_FILE="$root/repeat-unit"
  OWNER_DIR="$root/repeat-owner"
  POSNIC_WIZARD=1
  . "$root/guard"
  echo POSNIC_SETUP_COMPLETE=1 > "$ENV_FILE"
  reject source "$root/guard"
  grep -q 'already complete' "$root/output"
  POSNIC_WIZARD=0
  . "$root/guard"
  POSNIC_WIZARD=1
  echo existing > "$ENV_FILE"
  mkdir "$OWNER_DIR"
  echo retained > "$OWNER_DIR/owner.txt"
  reject source "$root/guard"
  [ "$(cat "$OWNER_DIR/owner.txt")" = retained ]
  OWNER_DIR="$root/another"
  echo installed > "$UNIT_FILE"
  reject source "$root/guard"
  [ "$(cat "$UNIT_FILE")" = installed ]
  [ "$(cat "$ENV_FILE")" = existing ]
)
echo 'PASS repeat setup stopped, ordinary updates unaffected and existing files retained'

# Exercise the actual rendering blocks when API dependencies are installed.
if [ -d "${APP_DIR:-.}/api/node_modules/dotenv" ]; then
  APP_DIR=${APP_DIR:-$PWD}
  APP_USER=fixture
  MONGO_PORT=27017
  DB_NAME=fixture
  ENV_FILE="$root/generated"
  UNIT_FILE="$root/generated.service"
  OWNER_DIR="$root/new"
  sudo() { shift 2; "$@"; }
  info() { :; }
  printf '%s=fixture\n' JWT_SECRET SESSION_SECRET ENCRYPTION_KEY ENCRYPTION_IV POSNIC_KEY POSNIC_SECRET MONGODB_URI > "$ENV_FILE"
  echo PORT=3012 >> "$ENV_FILE"
  sed -n '/^say "Secrets"/,/^# Ordinary update detection/{ /^say /d; /^install -d /d; p; }' "$script" > "$root/secrets"
  sed -n '/^say "Running it as a service"/,$p' "$script" | sed -n '/^if \[ -f "\$UNIT_FILE" \]; then/,/^fi$/p' > "$root/unit"
  . "$root/secrets"
  . "$root/unit"
  grep -q '^ExecStart=.* server.js' "$UNIT_FILE"
  grep -q '^JWT_SECRET=' "$ENV_FILE"
  cp "$ENV_FILE" "$root/expected"
  echo '# local' >> "$UNIT_FILE"
  PORT=3333
  . "$root/secrets"
  . "$root/unit"
  cmp "$ENV_FILE" "$root/expected"
  grep -q '^# local' "$UNIT_FILE"
  [ "$PORT" = 3012 ]
  echo 'MONGODB_URI=fixture' > "$ENV_FILE"
  reject source "$root/secrets"
  grep -q 'incomplete or unreadable' "$root/output"
  echo 'PASS wizard environment, unit, existing keys, custom port and truncated configuration'
else
  echo 'SKIP rendering checks require api/node_modules/dotenv'
fi

APP_DIR=${APP_DIR:-$root}
printf 'ExecStart=/usr/bin/node server.js\n' > "$UNIT_FILE"
previous=old
fixtureInvocation=fresh
behavior=normal
fixtureWorking="$APP_DIR/api"
listener=312
systemctl() {
  case "$1" in
    is-active) echo "$stateFixture"; [ "$stateFixture" = active ];;
    show)
      case "$4" in
        InvocationID)
          if [ -e "$root/switched" ]; then echo "other-$BASHPID"; else echo "$fixtureInvocation"; fi;;
        MainPID) echo 312;;
        ExecStart) echo "{ path=/usr/bin/node ; argv[]=/usr/bin/node ${entry:-server.js} ; }";;
        FragmentPath) echo "$UNIT_FILE";;
        WorkingDirectory) echo "$fixtureWorking";;
        *) return 1;;
      esac;;
    restart)
      echo restart >> "$root/restarts"
      case "$behavior" in
        fail) return 1;;
        stuck) :;;
        *) fixtureInvocation="new-$fixtureInvocation";;
      esac;;
    daemon-reload|enable) :;;
    *) return 1;;
  esac
}
readlink() { [ "$2" = /proc/312/cwd ] || return 1; echo "$APP_DIR/api"; }
ss() {
  [ "$3" = "sport = :$PORT" ] || return 1
  echo "LISTEN 0 511 0.0.0.0:$PORT 0.0.0.0:* users:((node,pid=$listener,fd=33))"
}
sleep() { echo "$1" >> "$root/delays"; }
curl() {
  echo probe >> "$root/probes"
  if [ "$(wc -l < "$root/probes")" -lt "$ready" ]; then printf 000; return 7; fi
  if [ "$behavior" = changed ]; then echo switched > "$root/switched"; fi
  printf '%s' "$result"
}
stateFixture=active
ready=16
result=200
wait_for_login
[ "$(wc -l < "$root/delays")" -eq 15 ]
[ "$(wc -l < "$root/probes")" -eq 16 ]
: > "$root/probes"
# Model the observed cold service that acquired its listener at 86s.
(
  : > "$root/delays"
  ss() {
    local elapsed
    elapsed=$(awk '{s+=$1}END{print s+0}' "$root/delays")
    [ "$elapsed" -ge 86 ] || return 1
    echo "LISTEN 0 511 0.0.0.0:$PORT 0.0.0.0:* users:((node,pid=$listener,fd=33))"
  }
  ready=1
  wait_for_login
  [ "$(awk '{s+=$1}END{print s}' "$root/delays")" -eq 90 ]
)
[ "$(wc -l < "$root/probes")" -eq 1 ]
: > "$root/probes"
echo 'PASS cold listener available after 86 seconds, first verified at 90'
ready=100
reject wait_for_login
grep -q 'HTTP 000)' "$root/output"
[ "$(wc -l < "$root/probes")" -eq 30 ]
ready=1
result=503
reject wait_for_login
grep -q 'HTTP 503' "$root/output"
stateFixture=failed
result=200
reject wait_for_login
grep -q 'service failed' "$root/output"
grep -q 'journalctl' "$root/output"
[ "$(wc -l < "$root/probes")" -eq 60 ]
echo 'PASS 30-second simulated startup, connection failure, HTTP failure and inactive service'

stateFixture=active
result=200
ready=1
: > "$root/probes"
activate_service
[ "$fixtureInvocation" = new-fresh ]
activate_service
[ "$fixtureInvocation" = new-new-fresh ]
[ "$(wc -l < "$root/restarts")" -eq 2 ]
[ "$(wc -l < "$root/probes")" -eq 2 ]
fixtureWorking="$root/wrong"
reject activate_service
grep -q 'does not match' "$root/output"
fixtureWorking="$APP_DIR/api"
[ "$(wc -l < "$root/restarts")" -eq 2 ]
entry=other.js
reject activate_service
grep -q 'does not match' "$root/output"
unset entry
behavior=fail
reject activate_service
grep -q 'could not restart' "$root/output"
behavior=stuck
reject activate_service
grep -q 'not ready' "$root/output"
behavior=normal
listener=1312
reject activate_service
[ "$(wc -l < "$root/probes")" -eq 2 ]
listener=312
behavior=changed
reject activate_service
grep -q 'not ready' "$root/output"
[ "$(cat "$root/owner.txt")" = preserved ]
echo 'PASS activation, rerun, incorrect path, failed restart, old process, foreign listener and changing invocation'

# Ordinary updates must recheck before and after protected setup.
(
  sed -n '/^private_console()/,/^setup_if_needed$/ { /^setup_if_needed$/d; p; }' "$script" > "$root/detect"
  . "$root/detect"
  fresh=0
  UNIT_FILE="$root/posnic.service"
  APP_USER=fixture
  APP_DIR="$root"
  info() { :; }
  private_console() { [ "$console" = yes ]; }
  systemctl() { echo "$*" >> "$root/actions"; }
  sudo() { echo "$*" >> "$root/actions"; echo ready > "$root/shop"; }
  shop_state() { cat "$root/shop"; }
  console=no
  echo ready > "$root/shop"
  setup_if_needed
  echo empty > "$root/shop"
  reject setup_if_needed
  grep -q 'shop setup required' "$root/output"
  console=yes
  reject setup_if_needed <<< n
  [ ! -e "$root/actions" ]
  setup_if_needed <<< y
  grep -qx 'stop posnic' "$root/actions"
  grep -q -- '--installer --existing-service' "$root/actions"
  setup_if_needed
  [ "$(wc -l < "$root/actions")" -eq 2 ]
  echo unknown > "$root/shop"
  reject setup_if_needed
  echo 'PASS ordinary setup detection, cancellation, unattended stop and repeat'
)
