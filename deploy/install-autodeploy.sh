#!/usr/bin/env bash
# Installs the auto-deploy of the MCP server on this box (DEPLOY.md, "Auto-deploy").
# Run as root, after deploy/install.sh, from a clean checkout of this repo on master:
#
#   sudo deploy/install-autodeploy.sh [/path/to/checkout]    (default: the checkout this script is in)
#
# It copies deploy/autodeploy.sh to /usr/local/sbin/3speak-mcp-autodeploy (a fixed
# copy, so a merged change cannot alter what runs as root), installs its service and
# timer, writes /etc/default/3speak-mcp-autodeploy once (kept on later runs), runs one
# read-only check and enables the timer. Safe to re-run: that is also how a changed
# deploy/autodeploy.sh or its units get installed. No secrets are read or written.
set -euo pipefail

SBIN_DIR=${SBIN_DIR:-/usr/local/sbin}
SYSTEMD_DIR=${SYSTEMD_DIR:-/etc/systemd/system}
DEFAULTS_FILE=${DEFAULTS_FILE:-/etc/default/3speak-mcp-autodeploy}
APP_DIR=${APP_DIR:-/srv/3speak-mcp}
APP_USER=${APP_USER:-mcp}
BRANCH=${BRANCH:-master}
BIN=$SBIN_DIR/3speak-mcp-autodeploy

if [[ $EUID -ne 0 && ${INSTALL_AUTODEPLOY_TEST:-} != 1 ]]; then echo "run with sudo"; exit 1; fi

SRC="$(cd "$(dirname "$0")/.." && pwd)"
REPO=$(cd "${1:-$SRC}" && pwd)
[[ -e $REPO/.git && -f $REPO/deploy/autodeploy.sh ]] || { echo "$REPO is not a checkout of this repo"; exit 1; }
OWNER=$(stat -c %U "$REPO")
as_owner() {
  if [[ $(id -un) == "$OWNER" ]]; then "$@"; else runuser -u "$OWNER" -- "$@"; fi
}

echo "== checks"
for c in git jq rsync curl flock; do command -v "$c" >/dev/null || { echo "missing: $c (apt install $c)"; exit 1; }; done
id "$APP_USER" >/dev/null 2>&1 && [[ -d $APP_DIR ]] || { echo "no user $APP_USER or no $APP_DIR: run deploy/install.sh first"; exit 1; }
branch=$(as_owner git -C "$REPO" symbolic-ref -q --short HEAD || echo detached)
[[ $branch == "$BRANCH" ]] || { echo "$REPO is on '$branch', not $BRANCH: the auto-deploy fast-forwards $BRANCH"; exit 1; }
as_owner git -C "$REPO" diff --quiet HEAD || { echo "$REPO has local changes to tracked files: commit, stash or drop them first"; exit 1; }
echo "checkout $REPO (owner $OWNER) on $BRANCH, clean"

echo "== deployer -> $BIN"
install -D -m 755 "$REPO/deploy/autodeploy.sh" "$BIN"

echo "== units"
for u in 3speak-mcp-autodeploy.service 3speak-mcp-autodeploy.timer; do
  install -m 644 "$REPO/deploy/$u" "$SYSTEMD_DIR/$u"
done
systemctl daemon-reload

echo "== settings $DEFAULTS_FILE"
if [[ ! -f $DEFAULTS_FILE ]]; then
  cat > "$DEFAULTS_FILE" <<EOF
# Settings for 3speak-mcp-autodeploy (deploy/autodeploy.sh). No secrets here.
# The checkout it deploys from: stays on $BRANCH with no local edits (the
# auto-deploy refuses to deploy otherwise and says why in its log).
REPO_DIR=$REPO
# Optional, defaults shown:
#BRANCH=master
#APP_DIR=/srv/3speak-mcp
#APP_USER=mcp
#NODE_BIN=/opt/node22/bin
#SERVICE=3speak-mcp.service
#HEALTH_URL=http://127.0.0.1:4100/health
#HEALTH_WAIT_SEC=60
EOF
  chmod 644 "$DEFAULTS_FILE"
  echo "written (REPO_DIR=$REPO)"
else
  echo "kept the existing file"
  configured=$(grep -m1 '^REPO_DIR=' "$DEFAULTS_FILE" | cut -d= -f2- || true)
  [[ $configured == "$REPO" ]] || echo "note: it deploys from REPO_DIR=$configured, not $REPO"
fi

echo "== check (read-only)"
(
  set -a
  # shellcheck source=/dev/null
  . "$DEFAULTS_FILE"
  set +a
  "$BIN" --check
)

echo "== timer"
systemctl enable --now 3speak-mcp-autodeploy.timer

cat <<EOF

Auto-deploy is on: every 2 minutes it deploys $BRANCH once its ci-ok check passed.
  Watch:   journalctl -u 3speak-mcp-autodeploy -f
  Status:  sudo 3speak-mcp-autodeploy --check
  Pause:   sudo systemctl stop 3speak-mcp-autodeploy.timer   (start it again to resume)
  By hand: sudo deploy/update.sh still works and waits for a running auto-deploy.
EOF
