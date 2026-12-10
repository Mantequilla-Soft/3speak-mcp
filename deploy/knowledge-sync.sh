#!/usr/bin/env bash
# Keeps the help knowledge base (data/knowledge.json) in step with 3speak.tv.
# Runs as the mcp user from 3speak-mcp-knowledge.timer (4x a day), and from
# deploy/update.sh after a code deploy.
#
# 1. Reads APP_VERSION from the production branch on GitHub (one small file).
# 2. Pulls the frontend ONLY when that differs from the local clone's version.
# 3. Rebuilds knowledge.json when the frontend was pulled, when the guides
#    (knowledge/guides/*.md) are newer than it, or with --force.
# The server reloads knowledge.json by itself; no restart needed.
set -euo pipefail

APP=${APP:-/srv/3speak-mcp}
REPO=Mantequilla-Soft/new-3speak-tv
BRANCH=production
CLONE=$APP/data/frontend
OUT=$APP/data/knowledge.json
GUIDES=$APP/knowledge/guides
FORCE=${1:-}

ver() { grep -oP "APP_VERSION\s*=\s*['\"]\K[^'\"]+" "$1" 2>/dev/null || true; }
say() { echo "[knowledge-sync] $*"; }

upstream=$(curl -fsS --max-time 20 "https://raw.githubusercontent.com/$REPO/$BRANCH/src/version.js?t=$(date +%s)" | grep -oP "APP_VERSION\s*=\s*['\"]\K[^'\"]+" || true)
local=$(ver "$CLONE/src/version.js")

pulled=no
if [[ -z $upstream ]]; then
  say "could not read the upstream version; keeping local ${local:-none}"
elif [[ $upstream == "$local" ]]; then
  say "up to date: $local"
else
  say "upstream $upstream != local ${local:-none}: pulling"
  if [[ -d $CLONE/.git ]]; then
    git -C "$CLONE" fetch -q --depth 1 origin "$BRANCH"
    git -C "$CLONE" reset -q --hard FETCH_HEAD
    git -C "$CLONE" clean -qfdx
  else
    rm -rf "$CLONE"
    git clone -q --depth 1 --single-branch -b "$BRANCH" "https://github.com/$REPO.git" "$CLONE"
  fi
  pulled=yes
  say "now at $(ver "$CLONE/src/version.js") ($(git -C "$CLONE" log -1 --format='%h %cs'))"
fi

[[ -f $CLONE/src/version.js ]] || { say "no frontend clone; cannot build"; exit 1; }

stale=no
[[ ! -f $OUT ]] && stale=yes
[[ -f $OUT && -n $(find "$GUIDES" -name '*.md' -newer "$OUT" -print -quit) ]] && stale=yes

if [[ $pulled == yes || $stale == yes || $FORCE == --force ]]; then
  node "$APP/scripts/build-knowledge.mjs" "$CLONE" "$GUIDES" "$OUT"
else
  say "knowledge.json is current"
fi
