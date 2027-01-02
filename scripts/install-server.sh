#!/bin/bash
#
# Install Posnic on your own server.
#
#   Download and review the matching installer, then run it from a private terminal.
#
# or, having cloned the repository:
#
#   sudo ./scripts/install-server.sh
#
# WHAT THIS GIVES YOU
#
# One Posnic, reachable in a browser, on a machine you control. Staff sign in
# from any device on the network, the data is on your disk, and nothing leaves
# it. That is the whole local edition, running on a server instead of one
# shop computer.
#
# WHAT IT DOES NOT GIVE YOU
#
# Sync between separate tills or branches. That is Posnic Cloud, and it stays
# a paid service. A self-hosted Posnic is ONE database that several people use
# at once - which is what most single-shop setups actually want - not several
# databases kept in step.
#
# Read docs/SELF_HOSTING.md before running this on anything that matters. It
# says what it changes, and what you still have to do afterwards: a
# certificate, a firewall and backups.
#
# Tested on Ubuntu 24.04. It will refuse to guess on anything else.
#
set -euo pipefail

APP_USER="${POSNIC_USER:-$(id -un)}"
APP_DIR="${POSNIC_DIR:-/opt/posnic}"
PORT="${POSNIC_PORT:-3000}"
MONGO_PORT="${POSNIC_MONGO_PORT:-27017}"
DB_NAME="${POSNIC_DB:-Posnic}"
REPO="${POSNIC_REPO:-https://github.com/Posnic/POS.git}"
BRANCH="${POSNIC_BRANCH:-main}"

say()  { echo ""; echo "==> $*"; }
info() { echo "    $*"; }
die()  { echo ""; echo "  STOPPED: $*" >&2; [ -n "${2:-}" ] && echo "  -> $2" >&2; exit 1; }

# Installer helpers (also exercised without root by the shell regression).
check_checkout_branch() {
  [ -e "$APP_DIR/.git" ] || return 0
  [ -d "$APP_DIR/.git" ] || die "expected a standalone checkout"
  local current
  current=$(git -C "$APP_DIR" branch --show-current) || die "cannot verify the installed branch"
  [ -n "$current" ] && [ "$current" = "$BRANCH" ] || die "the checkout branch differs from POSNIC_BRANCH" "Use a freshly reviewed installer from the current branch and specify POSNIC_BRANCH explicitly."
}

check_install_files() {
  if [ -L "$ENV_FILE" ] || [ -L "$UNIT_FILE" ] || [ -L "$OWNER_DIR/owner.txt" ]; then
    die "linked or masked installation file" "Review the service, api/.env and owner file with the administrator. Nothing will be unmasked."
  fi
  local file
  for file in "$ENV_FILE" "$UNIT_FILE" "$OWNER_DIR/owner.txt"; do
    if [ -e "$file" ] && { [ ! -f "$file" ] || [ ! -s "$file" ]; }; then
      die "damaged installation file $file" "Restore the original file from a verified backup before retrying. Keep the database and owner intact."
    fi
  done
  if [ ! -e "$ENV_FILE" ] && { [ -e "$UNIT_FILE" ] || [ -e "$OWNER_DIR/owner.txt" ]; }; then
    die "existing installation is missing api/.env" "Restore the original api/.env from a verified backup. Do not regenerate keys."
  fi
  if [ -f "$UNIT_FILE" ] && ! grep -Eq '^[[:space:]]*ExecStart=.+$' "$UNIT_FILE"; then
    die "incomplete posnic.service" "Have the administrator verify and restore the original unit before retrying."
  fi
}

# Stage on the destination filesystem, flush data and metadata before visibility,
# then persist the directory entry. A failed retry never replaces a live file.
publish_file() (
  set -e
  local target="$1" mode="$2" owner="$3" tmp
  shift 3
  tmp=$(mktemp -- "${target}.install.XXXXXXXX")
  trap 'rm -f -- "$tmp"' EXIT
  "$@" > "$tmp" || die "could not stage $target"
  [ -s "$tmp" ] || die "empty installer output for $target"
  chmod "$mode" "$tmp"
  chown "$owner" "$tmp"
  sync -f "$tmp" || die "could not flush staged file for $target"
  mv -nT -- "$tmp" "$target"
  [ ! -e "$tmp" ] || die "$target changed during installation" "Review the original file before retrying."
  sync -f "$(dirname "$target")" || die "could not confirm durable installation of $target" "Check disk health and verify the file before retrying."
)

check_service_path() {
  local fragment working command_line
  fragment=$(systemctl show posnic -p FragmentPath --value) || die "cannot inspect posnic.service"
  working=$(systemctl show posnic -p WorkingDirectory --value) || die "cannot inspect Posnic working directory"
  command_line=$(systemctl show posnic -p ExecStart --value) || die "cannot inspect Posnic start command"
  if [[ ! "$command_line" =~ argv\[\]=/[^[:space:]]*/node[[:space:]]+server\.js[[:space:]]*\; ]] ||
     [ "$fragment" != "$UNIT_FILE" ] || [ "$working" != "$APP_DIR/api" ] ||
     ! grep -Eq '^ExecStart=/[^[:space:]]*/node[[:space:]]+server\.js[[:space:]]*$' "$UNIT_FILE"; then
    die "posnic.service does not match this installation" "Verify the unit, ExecStart and POSNIC_DIR before retrying. Keep existing files."
  fi
}

# Only accept an HTTP response bracketed by the same new service invocation.
# A different listener, including a previous process, cannot certify an update.
serving_instance() {
  local invocation pid listeners cwd
  invocation=$(systemctl show posnic -p InvocationID --value) || return 1
  [ -n "$invocation" ] && [ "$invocation" != "$previous" ] || return 1
  pid=$(systemctl show posnic -p MainPID --value) || return 1
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  cwd=$(readlink -e "/proc/$pid/cwd") || return 1
  [ "$cwd" = "$APP_DIR/api" ] || return 1
  listeners=$(ss -H -ltnp "sport = :$PORT") || return 1
  # Refuse ambiguous shared listeners and unavailable process information.
  awk -v pid="$pid" '
    { if (!index($0, "pid=" pid ",") || gsub(/pid=/, "") != 1) exit 1 }
    END { if (!NR) exit 1 }
  ' <<< "$listeners" || return 1
  printf '%s/%s' "$invocation" "$pid"
}

wait_for_login() {
  local attempt code=000 state=unknown before after
  for ((attempt=1; attempt<=30; attempt++)); do
    state=$(systemctl is-active posnic) || :
    code=000
    if [ "$state" = active ] && before=$(serving_instance); then
      if code=$(curl --noproxy '*' -s -o /dev/null -m 3 -w '%{http_code}' "http://127.0.0.1:${PORT}/public/login.html"); then
        if [ "$code" = 200 ] && after=$(serving_instance) && [ "$before" = "$after" ]; then
          return 0
        fi
      else
        code=000
      fi
    fi
    # Probe promptly at first. Allow cold hosts 114 seconds of total sleep
    # across 30 attempts, keeping the same bounded HTTP and identity checks.
    if [ "$attempt" -le 15 ]; then
      sleep 2
    elif [ "$attempt" -lt 30 ]; then
      sleep 6
    fi
  done
  die "Posnic login not ready after 30 attempts (service ${state:-unknown}, port $PORT, HTTP $code)" \
      "Verify the new service PID owns the port. Check systemctl status posnic and journalctl -u posnic -n 50 --no-pager. Keep api/.env and the owner file."
}

activate_service() {
  local previous
  systemctl daemon-reload || die "systemd reload failed" "Check systemctl status posnic."
  check_service_path
  previous=$(systemctl show posnic -p InvocationID --value) || die "cannot inspect the previous Posnic invocation"
  systemctl enable posnic || die "could not enable posnic" "Check systemctl status posnic."
  sync -f /etc/systemd/system || die "could not flush service configuration"
  systemctl restart posnic || die "could not restart posnic" "Check systemctl status posnic and journalctl -u posnic -n 50 --no-pager."
  wait_for_login
}
# End installer helpers

[ "$(id -u)" = "0" ] || die "run this with sudo" "sudo ./scripts/install-server.sh"

# --------------------------------------------------------------- the machine

# Protect the checkout and per-install secrets from simultaneous installer runs.
exec 9>/run/lock/posnic-source-install.lock
flock 9

ENV_FILE="$APP_DIR/api/.env"
UNIT_FILE=/etc/systemd/system/posnic.service
OWNER_DIR="${POSNIC_OWNER_DIR:-/var/lib/posnic-first-owner}"
check_install_files
check_checkout_branch
# Reject an explicit repeat before touching the service, packages or checkout.
if [ "${POSNIC_WIZARD:-0}" = 1 ]; then
  if [ -e "$UNIT_FILE" ] || [ -e "$OWNER_DIR/owner.txt" ] ||
     { [ -f "$ENV_FILE" ] && grep -qx 'POSNIC_SETUP_COMPLETE=1' "$ENV_FILE"; }; then
    die "setup is already complete" "Start the existing shop or use the normal update procedure."
  fi
fi
if [ -f "$UNIT_FILE" ]; then
  systemctl daemon-reload || die "cannot reload the existing service"
  check_service_path
fi

fresh=0
if [ ! -f "$ENV_FILE" ]; then
  fresh=1
  [ ! -e "$ENV_FILE.setup-backup" ] || die "missing configuration" "Restore the original api/.env before retrying."
fi
if [ "$fresh" = 1 ]; then
  [ -t 1 ] && [ -t 0 ] || die "wizard requires a private interactive terminal"
  [ "$PORT" = 3000 ] && [ "$MONGO_PORT" = 27017 ] || die "for custom ports use the source setup command"
  info "This installer installs Node and MongoDB and enables a local Posnic service."
  read -r -p "Continue with these system changes? [y/N] " consent
  case "$consent" in y|Y) ;; *) die "installation cancelled" ;; esac
fi

say "Checking the machine"

. /etc/os-release 2>/dev/null || die "cannot read /etc/os-release"
if [ "${ID:-}" != "ubuntu" ]; then
  die "this installs on Ubuntu; found ${PRETTY_NAME:-unknown}" \
      "docs/SELF_HOSTING.md lists what to install by hand on other systems"
fi
info "$PRETTY_NAME"

RAM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
info "${RAM_MB} MB of memory"
if [ "$RAM_MB" -lt 1700 ]; then
  # MongoDB, the API and a build do not fit comfortably below this. Saying so
  # now is kinder than an out-of-memory kill during the first busy hour.
  die "Posnic needs about 2 GB; this machine has ${RAM_MB} MB" \
      "A 2 GB instance is enough for a single shop."
fi

DISK_GB=$(df -BG --output=avail / | tail -1 | tr -dc '0-9')
info "${DISK_GB} GB free"
[ "$DISK_GB" -ge 8 ] || die "at least 8 GB of free disk is needed, found ${DISK_GB} GB"

# ------------------------------------------------------------------ packages

say "Installing what Posnic needs"

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl gnupg git ca-certificates iproute2 >/dev/null

if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  info "Node.js 22"
  # Configure NodeSource's signed repository directly. Do not download and
  # execute a remote setup script as root.
  NODE_SOURCE_KEY=/tmp/nodesource-repo.gpg.key
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key -o "$NODE_SOURCE_KEY"
  gpg --dearmor --yes -o /usr/share/keyrings/nodesource.gpg "$NODE_SOURCE_KEY"
  rm -f "$NODE_SOURCE_KEY"
  echo "deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" \
    > /etc/apt/sources.list.d/nodesource.list
  apt-get update -qq
  apt-get install -y -qq nodejs >/dev/null
fi
info "node $(node --version)"

if ! command -v mongod >/dev/null 2>&1; then
  info "MongoDB 8.0"
  curl -fsSL https://www.mongodb.org/static/pgp/server-8.0.asc \
    | gpg -o /usr/share/keyrings/mongodb-server-8.0.gpg --dearmor
  echo "deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-8.0.gpg ] https://repo.mongodb.org/apt/ubuntu ${UBUNTU_CODENAME:-noble}/mongodb-org/8.0 multiverse" \
    > /etc/apt/sources.list.d/mongodb-org-8.0.list
  apt-get update -qq
  apt-get install -y -qq mongodb-org >/dev/null
fi
systemctl enable --now mongod >/dev/null 2>&1 || true
sleep 3
systemctl is-active --quiet mongod || die "MongoDB did not start" "journalctl -u mongod -n 50"
info "mongod is running"

# ---------------------------------------------------------------------- code

say "Fetching Posnic"

if [ -d "$APP_DIR/.git" ]; then
  check_checkout_branch
  info "already at $APP_DIR - updating"
  git -C "$APP_DIR" fetch --quiet origin "$BRANCH"
  git -C "$APP_DIR" checkout --quiet "$BRANCH"
  git -C "$APP_DIR" reset --hard --quiet "origin/$BRANCH"
else
  git clone --quiet --branch "$BRANCH" --depth 1 "$REPO" "$APP_DIR"
  info "cloned into $APP_DIR"
fi
chown -R "$APP_USER":"$APP_USER" "$APP_DIR"

say "Building"
info "this takes a few minutes on a small machine"
sudo -u "$APP_USER" bash -lc "cd '$APP_DIR' && npm --prefix api install --omit=dev --no-audit --no-fund" >/dev/null
sudo -u "$APP_USER" bash -lc "cd '$APP_DIR/frontend' && npm install --no-audit --no-fund && npx gulp build" >/dev/null
[ -f "$APP_DIR/frontend/public/login.html" ] || die "the frontend build produced nothing" \
  "cd $APP_DIR/frontend && npx gulp build"
info "built"

# ------------------------------------------------------------------- secrets

# Ordinary first install. Do not generate a default account or fall back on cancellation.
if [ "$fresh" = 1 ]; then
  [ ! -e "$ENV_FILE" ] || die "configuration changed during installation"
  say "Open private setup"
  sudo -u "$APP_USER" node "$APP_DIR/scripts/setup-server.js" --installer ||
    die "setup stopped" "Preserve any configuration and records. Review before retrying."
fi
say "Secrets"
check_install_files
[ -s "$ENV_FILE" ] || die "configuration missing" "Restore the verified configuration before continuing."

# ------------------------------------------------------------------- service

# Provision locally before the browser sign-in surface starts.
# Parse without sourcing shell commands or printing configuration values.
PORT=$(sudo -u "$APP_USER" node -e '
  const env = require(process.argv[1] + "/api/node_modules/dotenv").parse(require("fs").readFileSync(process.argv[2]));
  for (const key of ["JWT_SECRET","SESSION_SECRET","ENCRYPTION_KEY","ENCRYPTION_IV","POSNIC_KEY","POSNIC_SECRET","MONGODB_URI","PORT"]) {
    if (!env[key]?.trim()) process.exit(1);
  }
  if (!/^[0-9]+$/.test(env.PORT) || +env.PORT < 1 || +env.PORT > 65535) process.exit(1);
  console.log(env.PORT);
' "$APP_DIR" "$ENV_FILE") || die "incomplete or unreadable api/.env" "Restore the original configuration from a verified backup before retrying."

# Ordinary update detection. No remote route or implicit credential generation.
private_console() { [ -t 0 ] && [ -t 1 ]; }
shop_state() {
  local owner=absent
  if [ -e "$OWNER_DIR/owner.txt" ]; then owner=present; fi
  sudo -u "$APP_USER" node "$APP_DIR/scripts/setup-status.js" "$DB_NAME" "$MONGO_PORT" "$owner"
}
setup_if_needed() {
  local state answer
  state=$(shop_state) || die "cannot verify the shop" "Preserve the original database and configuration. Resolve the reported issue first."
  case "$state" in
    ready) return 0 ;;
    empty) ;;
    *) die "unknown setup status" "Check the installed source revision." ;;
  esac
  [ "$fresh" = 0 ] || die "setup did not create a verified shop"
  private_console || die "shop setup required" "Run this same installer interactively in a private terminal. No owner was created."
  info "No shop found in the configured database. Verify your backup and stop other writers."
  read -r -p "Stop Posnic and start private setup for this empty shop? [y/N] " answer
  case "$answer" in y|Y) ;; *) die "setup cancelled" ;; esac
  if [ -f "$UNIT_FILE" ]; then
    systemctl stop posnic || die "could not stop the existing service"
  fi
  [ "$(shop_state)" = empty ] || die "shop state changed" "Keep the service stopped and review the database."
  sudo -u "$APP_USER" node "$APP_DIR/scripts/setup-server.js" --installer --existing-service ||
    die "setup stopped" "Preserve api/.env and records. Review the installation before restarting Posnic."
  [ "$(shop_state)" = ready ] || die "setup could not be verified" "Keep the service stopped and review the shop."
}
setup_if_needed
sign_in_hint="Use the existing shop administrator login."
say "Running it as a service"

# systemd rather than a process manager: it is already on the machine, it
# restarts on boot without another daemon to remember, and journalctl is where
# a Linux administrator will look first.
if [ -f "$UNIT_FILE" ]; then
  info "existing posnic.service retained"
else
  publish_file "$UNIT_FILE" 644 root:root cat <<UNIT
[Unit]
Description=Posnic point of sale
After=network.target mongod.service
Requires=mongod.service

[Service]
Type=simple
User=${APP_USER}
WorkingDirectory=${APP_DIR}/api
ExecStart=$(command -v node) server.js
Restart=on-failure
RestartSec=5
Environment=NODE_ENV=production

# It serves a web application and needs nothing else on the disk.
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=read-only
ReadWritePaths=${APP_DIR}

[Install]
WantedBy=multi-user.target
UNIT
fi

activate_service

cat <<DONE

  ─────────────────────────────────────────────────────────────
   Posnic is running.

     on this machine   http://127.0.0.1:${PORT}/public/login.html
     other devices     Configure HTTPS first. See docs/SELF_HOSTING.md.

   $sign_in_hint
   Existing shops use their current credentials.
  ─────────────────────────────────────────────────────────────

  THREE THINGS STILL TO DO. None of them are optional on a real shop:

    1. A certificate. Right now this is plain HTTP and passwords cross the
       network in the clear. docs/SELF_HOSTING.md has nginx and Let's Encrypt.

    2. A firewall. Do not leave ${PORT} and 27017 open to the internet:
         ufw allow OpenSSH && ufw allow 'Nginx Full' && ufw enable

    3. Backups. Your shop's records are in MongoDB on this disk and nowhere
       else. The guide has a mongodump job worth copying.

  Service:  systemctl status posnic   |   journalctl -u posnic -f
  Update:   Review a fresh installer for $BRANCH first. See docs/SELF_HOSTING.md.

DONE
