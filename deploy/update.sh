#!/usr/bin/env bash
# Deploy the current source tree: sudo deploy/update.sh
# Pending actions live in SQLite, so a restart does not drop them.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "run with sudo"; exit 1; }
"$(cd "$(dirname "$0")" && pwd)/sync.sh"
systemctl restart 3speak-mcp.service
sleep 2
curl -fsS http://127.0.0.1:4100/health && echo
