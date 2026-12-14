#!/usr/bin/env bash
# Copies the source tree to /srv/3speak-mcp and builds it as the mcp user.
# Excluded paths (.env, data/, node_modules, npm cache) are never touched:
# rsync --delete does not delete excluded files. Run as root.
# deploy/autodeploy.sh copies the same way: keep the excludes in step with it.
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
APP=/srv/3speak-mcp

rsync -a --delete \
  --exclude /.git --exclude /node_modules --exclude /dist --exclude /data \
  --exclude /.env --exclude /deploy/secrets.env --exclude /.npm --exclude /.cache --exclude '*.sqlite*' \
  "$SRC/" "$APP/"
chown -R mcp:mcp "$APP"

sudo -u mcp -H env PATH=/opt/node22/bin:/usr/bin:/bin bash -c "cd $APP && npm ci --no-audit --no-fund --loglevel=error && npm run build --silent"
