#!/usr/bin/env bash
# Deploy the current source tree: sudo deploy/update.sh
# Pending actions live in SQLite, so a restart does not drop them.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "run with sudo"; exit 1; }
SRC="$(cd "$(dirname "$0")/.." && pwd)"

# The same lock as the auto-deploy (deploy/autodeploy.sh): never both at once.
exec 9>/run/lock/3speak-mcp-deploy.lock
flock -n 9 || { echo "an auto-deploy is running, waiting for it"; flock 9; }

"$SRC/deploy/sync.sh"

# Help knowledge base: keep its units current, then rebuild if the guides or
# the frontend changed (knowledge-sync.sh decides; a no-op otherwise).
changed=no
for u in 3speak-mcp-knowledge.service 3speak-mcp-knowledge.timer; do
  cmp -s "$SRC/deploy/$u" "/etc/systemd/system/$u" || { install -m 644 "$SRC/deploy/$u" "/etc/systemd/system/$u"; changed=yes; }
done
if [[ $changed == yes ]]; then systemctl daemon-reload; systemctl enable --now 3speak-mcp-knowledge.timer; fi
systemctl start 3speak-mcp-knowledge.service || echo "warning: knowledge sync failed (see journalctl -u 3speak-mcp-knowledge)"

systemctl restart 3speak-mcp.service
for _ in $(seq 1 30); do
  sleep 2
  if curl -fsS http://127.0.0.1:4100/health 2>/dev/null; then echo; exit 0; fi
done
echo "3speak-mcp did not answer /health within 60s"
systemctl status 3speak-mcp.service --no-pager -n 20 || true
exit 1
