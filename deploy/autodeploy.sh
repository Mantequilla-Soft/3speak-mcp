#!/usr/bin/env bash
# Auto-deploy the 3Speak MCP server from GitHub master.
#
# Run as root every 2 minutes by 3speak-mcp-autodeploy.timer (DEPLOY.md, "Auto-deploy"),
# from a fixed copy in /usr/local/sbin: a merged change cannot alter what runs as
# root. Root only locks, copies the tree, restarts and checks health; git runs as
# the owner of the checkout, npm as the service user, and nothing from the repo runs
# as root.
#
# When origin/master has moved and the "ci-ok" check of that commit passed, it
# fast-forwards the checkout, copies it to the app dir (like deploy/sync.sh), builds
# it as the service user, restarts the service and waits for /health. If the build
# or the health check fails, it goes back to the previous commit, deploys that again
# and does not retry the failed commit (the next merge does).
#
# Changed systemd units are never installed from here: the deploy goes ahead and the
# log says to run `sudo deploy/update.sh` by hand.
#
# Settings: /etc/default/3speak-mcp-autodeploy (REPO_DIR at least), written by
# deploy/install-autodeploy.sh. Logs: journalctl -u 3speak-mcp-autodeploy
#
#   3speak-mcp-autodeploy           deploy when there is something to deploy (the timer)
#   3speak-mcp-autodeploy --check   only report: checkout, origin, CI, units; changes nothing

set -euo pipefail

MODE=deploy
case "${1:-}" in
  "") ;;
  --check) MODE=check ;;
  *) echo "usage: $0 [--check]"; exit 2 ;;
esac

DEFAULTS_FILE=${DEFAULTS_FILE:-/etc/default/3speak-mcp-autodeploy}
if [ -z "${REPO_DIR:-}" ] && [ -f "$DEFAULTS_FILE" ]; then
  set -a
  # shellcheck source=/dev/null
  . "$DEFAULTS_FILE"
  set +a
fi
REPO_DIR=${REPO_DIR:-}
REPO_SLUG=${REPO_SLUG:-Mantequilla-Soft/3speak-mcp}
REPO_URL=${REPO_URL:-https://github.com/$REPO_SLUG.git}
GITHUB_API=${GITHUB_API:-https://api.github.com}
BRANCH=${BRANCH:-master}
CHECK_NAME=${CHECK_NAME:-ci-ok}
APP_DIR=${APP_DIR:-/srv/3speak-mcp}
APP_USER=${APP_USER:-mcp}
NODE_BIN=${NODE_BIN:-/opt/node22/bin}
SERVICE=${SERVICE:-3speak-mcp.service}
KNOWLEDGE_SERVICE=${KNOWLEDGE_SERVICE:-3speak-mcp-knowledge.service}
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1:4100/health}
HEALTH_WAIT_SEC=${HEALTH_WAIT_SEC:-60}
HEALTH_INTERVAL=${HEALTH_INTERVAL:-2}
SYSTEMD_DIR=${SYSTEMD_DIR:-/etc/systemd/system}
STATE_DIR=${STATE_DIR:-/var/lib/3speak-mcp-autodeploy}
LOCK_FILE=${LOCK_FILE:-/run/lock/3speak-mcp-deploy.lock}
# Discord notices (deployed, failed, rolled back) go to DISCORD_WEBHOOK_URL from
# this file, the one the health check uses. The address is never printed.
NOTIFY_ENV_FILE=${NOTIFY_ENV_FILE:-$APP_DIR/.env}
SELF=${SELF:-$(readlink -f "$0")}

log() { echo "[autodeploy] $*"; }

[ -n "$REPO_DIR" ] && [ -e "$REPO_DIR/.git" ] || { log "REPO_DIR is not set to a git checkout (see /etc/default/3speak-mcp-autodeploy)"; exit 1; }
command -v jq >/dev/null || { log "jq is missing (apt install jq)"; exit 1; }

REPO_OWNER=$(stat -c %U "$REPO_DIR")

# Run a command as another user (no-op switch when we already are that user).
as_user() {
  local user=$1; shift
  local home; home=$(getent passwd "$user" | cut -d: -f6)
  if [ "$(id -un)" = "$user" ]; then
    env HOME="$home" "$@"
  else
    runuser -u "$user" -- env HOME="$home" PATH="$PATH" "$@"
  fi
}
git_repo() { as_user "$REPO_OWNER" git -C "$REPO_DIR" "$@"; }

# A message only the first time it is seen under a key (no line every 2 minutes).
log_once() {
  local key=$1; shift
  if [ "$(cat "$STATE_DIR/$key" 2>/dev/null)" != "$*" ]; then
    echo "$*" > "$STATE_DIR/$key"
    log "$*"
  fi
}

notify() {
  local url payload
  url=$(grep -m1 '^DISCORD_WEBHOOK_URL=' "$NOTIFY_ENV_FILE" 2>/dev/null | cut -d= -f2-) || true
  url=${url%\"}; url=${url#\"}; url=${url%\'}; url=${url#\'}
  [ -n "$url" ] || return 0
  payload=$(mktemp)
  jq -cn --arg c "mcp.3speak.tv auto-deploy: $*" '{content: $c, allowed_mentions: {parse: []}}' > "$payload"
  # The address goes in through stdin, so it never shows in the process list.
  printf 'url = "%s"\n' "$url" | curl -fsS --max-time 10 -K - -o /dev/null \
    -H 'Content-Type: application/json' --data-binary "@$payload" 2>/dev/null || log "Discord notice failed"
  rm -f "$payload"
}

# Copy the checkout to the app dir and build it there as the service user. Same
# excludes as deploy/sync.sh: rsync --delete leaves excluded paths alone, so .env,
# data/ and node_modules stay. npm ci only when the lockfile changed or modules are
# missing. $1/$2: the commits deployed before and now.
deploy_tree() {
  local from=$1 to=$2 deps=no
  rsync -a --checksum --delete \
    --exclude /.git --exclude /node_modules --exclude /dist --exclude /data \
    --exclude /.env --exclude /deploy/secrets.env --exclude /.npm --exclude /.cache --exclude '*.sqlite*' \
    "$REPO_DIR/" "$APP_DIR/"
  chown -R "$APP_USER:" "$APP_DIR"
  if [ ! -d "$APP_DIR/node_modules" ] || ! git_repo diff --quiet "$from" "$to" -- package-lock.json; then deps=yes; fi
  as_user "$APP_USER" env PATH="$NODE_BIN:/usr/bin:/bin" DEPS="$deps" bash -euo pipefail -c '
    cd "$1"
    if [ "$DEPS" = yes ]; then echo "--- npm ci"; npm ci --no-audit --no-fund --loglevel=error; fi
    echo "--- build"; npm run build --silent
  ' build "$APP_DIR"
}

restart_and_check() {
  systemctl restart "$SERVICE"
  local deadline=$((SECONDS + HEALTH_WAIT_SEC))
  while :; do
    if curl -fs -o /dev/null --max-time 5 "$HEALTH_URL"; then return 0; fi
    [ "$SECONDS" -ge "$deadline" ] && break
    sleep "$HEALTH_INTERVAL"
  done
  log "$SERVICE did not answer $HEALTH_URL within ${HEALTH_WAIT_SEC}s"
  systemctl status "$SERVICE" --no-pager -n 20 || true
  return 1
}

# Units in deploy/ that differ from what is installed, and a changed copy of this
# deployer, one per line: reported, never installed from here.
unit_drift() {
  local f name
  for f in "$REPO_DIR"/deploy/*.service "$REPO_DIR"/deploy/*.timer; do
    [ -e "$f" ] || continue
    name=$(basename "$f")
    if [ ! -e "$SYSTEMD_DIR/$name" ]; then echo "$name (not installed)"
    elif ! cmp -s "$f" "$SYSTEMD_DIR/$name"; then echo "$name"; fi
  done
  cmp -s "$REPO_DIR/deploy/autodeploy.sh" "$SELF" || echo "deploy/autodeploy.sh (installed copy $SELF)"
}

check_units() {
  local drift
  drift=$(unit_drift | paste -sd, - | sed 's/,/, /g')
  if [ -n "$drift" ]; then
    local msg="these differ from the installed copies and were NOT installed: $drift. Install them by hand (sudo deploy/update.sh, and sudo deploy/install-autodeploy.sh for the auto-deploy files)."
    if [ "$(cat "$STATE_DIR/units" 2>/dev/null)" != "$msg" ]; then
      log_once units "$msg"
      notify "$msg"
    fi
  else
    rm -f "$STATE_DIR/units"
  fi
}

# --check: one report, no deploy, no state written.
ci_status() {   # sha -> "status conclusion" of its ci-ok check, or "unknown unknown"
  local runs
  runs=$(curl -fsS --max-time 20 -H 'Accept: application/vnd.github+json' \
    "$GITHUB_API/repos/$REPO_SLUG/commits/$1/check-runs?check_name=$CHECK_NAME" 2>/dev/null) || { echo "unknown unknown"; return; }
  jq -r '(.check_runs // []) | sort_by(.started_at) | last | "\(.status // "none") \(.conclusion // "none")"' <<<"$runs" 2>/dev/null || echo "unknown unknown"
}

if [ "$MODE" = check ]; then
  git_repo fetch -q "$REPO_URL" "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH"
  current=$(git_repo rev-parse HEAD)
  target=$(git_repo rev-parse "origin/$BRANCH")
  echo "checkout:   $REPO_DIR (owner $REPO_OWNER, branch $(git_repo symbolic-ref -q --short HEAD || echo detached)) at ${current:0:7}: $(git_repo log -1 --format=%s "$current")"
  echo "origin:     $BRANCH at ${target:0:7}: $(git_repo log -1 --format=%s "$target")"
  echo "deployed:   $(cut -c1-7 "$STATE_DIR/deployed" 2>/dev/null || echo "nothing yet by the auto-deploy")"
  read -r status conclusion < <(ci_status "$target")
  echo "CI:         $CHECK_NAME on ${target:0:7}: $status${conclusion:+ / $conclusion}"
  drift=$(unit_drift | paste -sd, - | sed 's/,/, /g')
  echo "units:      ${drift:-installed copies match the checkout}"
  if [ "$current" = "$target" ]; then verdict="up to date, nothing to deploy"
  elif [ "$(cat "$STATE_DIR/failed" 2>/dev/null)" = "$target" ]; then verdict="${target:0:7} failed before and is not retried; the next merge deploys"
  elif ! git_repo merge-base --is-ancestor HEAD "origin/$BRANCH"; then verdict="BLOCKED: the checkout has commits that are not on origin/$BRANCH"
  elif ! git_repo diff --quiet HEAD; then verdict="BLOCKED: tracked files in the checkout have local changes"
  elif [ "$status $conclusion" = "completed success" ]; then verdict="the timer deploys ${target:0:7} on its next run"
  elif [ "$status" = completed ]; then verdict="${target:0:7} is not deployed: CI did not pass (a passing re-run deploys it)"
  else verdict="waits for CI on ${target:0:7}"
  fi
  echo "next:       $verdict"
  exit 0
fi

mkdir -p "$STATE_DIR"
exec 9>"$LOCK_FILE"
flock -n 9 || { log "another deploy is running, skipping"; exit 0; }

# Public repo: fetch over HTTPS, no key needed.
git_repo fetch -q "$REPO_URL" "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH"
current=$(git_repo rev-parse HEAD)
target=$(git_repo rev-parse "origin/$BRANCH")
[ "$current" = "$target" ] && exit 0

short=${target:0:7}
[ "$(cat "$STATE_DIR/failed" 2>/dev/null)" = "$target" ] && exit 0

if ! git_repo merge-base --is-ancestor HEAD "origin/$BRANCH"; then
  log_once blocked "HEAD ${current:0:7} in $REPO_DIR is not an ancestor of origin/$BRANCH (local commits?), not deploying $short"
  exit 1
fi
if ! git_repo diff --quiet HEAD; then
  log_once blocked "tracked files in $REPO_DIR have local changes, not deploying $short"
  git_repo status --short --untracked-files=no
  exit 1
fi

# Gate on the ci-ok check of this exact commit (public API, no token).
runs=$(curl -fsS --max-time 20 -H 'Accept: application/vnd.github+json' \
  "$GITHUB_API/repos/$REPO_SLUG/commits/$target/check-runs?check_name=$CHECK_NAME") || {
  log_once waiting "GitHub API not answering for $short, retrying every tick"; exit 0; }
read -r status conclusion < <(jq -r '(.check_runs // []) | sort_by(.started_at) | last | "\(.status // "none") \(.conclusion // "none")"' <<<"$runs")
if [ "$status" != "completed" ]; then
  log_once waiting "waiting for CI on $short (check $CHECK_NAME: $status)"
  exit 0
fi
if [ "$conclusion" != "success" ]; then
  # Not remembered as failed: a passing re-run of the check deploys it.
  log_once waiting "CI did not pass on $short ($CHECK_NAME: $conclusion), not deploying it (a passing re-run deploys it)"
  exit 0
fi

log "deploying ${current:0:7} -> $short: $(git_repo log -1 --format=%s "$target")"
git_repo merge --ff-only -q "origin/$BRANCH"
check_units

if deploy_tree "$current" "$target" && restart_and_check; then
  rm -f "$STATE_DIR/waiting" "$STATE_DIR/blocked"
  echo "$target" > "$STATE_DIR/deployed"
  systemctl start "$KNOWLEDGE_SERVICE" || log "warning: knowledge sync failed (journalctl -u ${KNOWLEDGE_SERVICE%.service})"
  log "deployed $short"
  notify "deployed $short: $(git_repo log -1 --format=%s "$target")"
  exit 0
fi

log "deploy of $short FAILED, rolling back to ${current:0:7}"
echo "$target" > "$STATE_DIR/failed"
git_repo reset -q --hard "$current"
if deploy_tree "$target" "$current" && restart_and_check; then
  log "rolled back to ${current:0:7}"
  notify "deploy of $short FAILED, rolled back to ${current:0:7}. The next merge tries again."
else
  log "ROLLBACK FAILED, $SERVICE needs a manual look"
  notify "deploy of $short FAILED and the rollback to ${current:0:7} failed too: $SERVICE needs a manual look."
fi
exit 1
