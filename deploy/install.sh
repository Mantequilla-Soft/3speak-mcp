#!/usr/bin/env bash
# One-time install of mcp.3speak.tv on this box. Run as root:
#   sudo deploy/install.sh            (from the repo checkout)
# On a box without /opt/node-v22.23.3, pass an unpacked Node 22 build:
#   sudo NODE_SRC=/path/to/node-v22.23.3-linux-x64 deploy/install.sh
# Safe to re-run: it never overwrites .env or a certbot-modified vhost.
# For later code updates use deploy/update.sh.
set -euo pipefail

SRC="$(cd "$(dirname "$0")/.." && pwd)"
APP=/srv/3speak-mcp
NODE_SRC=${NODE_SRC:-}
NODE_DST=/opt/node-v22.23.3

[[ $EUID -eq 0 ]] || { echo "run with sudo"; exit 1; }

echo "== Node 22 -> /opt/node22"
if [[ ! -x $NODE_DST/bin/node ]]; then
  [[ -n $NODE_SRC && -x $NODE_SRC/bin/node ]] || { echo "set NODE_SRC to an unpacked node-v22.23.3-linux-x64 dir"; exit 1; }
  cp -a "$NODE_SRC" "$NODE_DST"
  chown -R root:root "$NODE_DST"
fi
ln -sfn "$NODE_DST" /opt/node22
/opt/node22/bin/node -v

echo "== service user mcp, home $APP"
id mcp >/dev/null 2>&1 || useradd --system --home-dir "$APP" --create-home --shell /usr/sbin/nologin mcp
install -d -o mcp -g mcp -m 750 "$APP"
install -d -o mcp -g mcp -m 700 "$APP/data"

echo "== code"
"$SRC/deploy/sync.sh"

echo "== .env (generated once; values are never printed)"
if [[ ! -f $APP/.env ]]; then
  ( umask 077
    {
      echo "PUBLIC_URL=https://mcp.3speak.tv"
      echo "HOST=127.0.0.1"
      echo "PORT=4100"
      echo "DB_PATH=$APP/data/mcp.sqlite"
      echo "TOKEN_PEPPER=$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 64)"
      echo "ACTIONS_PER_HOUR=10"
    } > "$APP/.env" )
  chown mcp:mcp "$APP/.env"
  chmod 600 "$APP/.env"
  echo "created $APP/.env"
else
  echo "kept existing $APP/.env"
fi

# Settings the owner decided (2026-10-03). Applied on every run so an
# existing .env follows them too.
set_key() {
  if grep -q "^$1=" "$APP/.env"; then sed -i "s|^$1=.*|$1=$2|" "$APP/.env"; else echo "$1=$2" >> "$APP/.env"; fi
}
set_key TRANSFER_CAP_HIVE 1000
set_key TRANSFER_CAP_HBD 100
set_key HIVESIGNER_APP threespeak   # threespeak's redirect_uris include /oauth/hivesigner/callback

# Secrets kept out of git (deploy/secrets.env, mode 600): add any missing keys.
if [[ -f $SRC/deploy/secrets.env ]]; then
  while IFS= read -r line; do
    key="${line%%=*}"
    [[ -z $key || $key == \#* ]] && continue
    grep -q "^$key=" "$APP/.env" || { echo "$line" >> "$APP/.env"; echo "added $key to .env"; }
  done < "$SRC/deploy/secrets.env"
fi

echo "== systemd"
install -m 644 "$SRC/deploy/3speak-mcp.service" /etc/systemd/system/3speak-mcp.service
install -m 644 "$SRC/deploy/3speak-mcp-backup.service" /etc/systemd/system/3speak-mcp-backup.service
install -m 644 "$SRC/deploy/3speak-mcp-backup.timer" /etc/systemd/system/3speak-mcp-backup.timer
install -m 644 "$SRC/deploy/3speak-mcp-health.service" /etc/systemd/system/3speak-mcp-health.service
install -m 644 "$SRC/deploy/3speak-mcp-health.timer" /etc/systemd/system/3speak-mcp-health.timer
install -m 644 "$SRC/deploy/3speak-mcp-knowledge.service" /etc/systemd/system/3speak-mcp-knowledge.service
install -m 644 "$SRC/deploy/3speak-mcp-knowledge.timer" /etc/systemd/system/3speak-mcp-knowledge.timer
systemctl daemon-reload
systemctl enable --now 3speak-mcp.service
systemctl enable --now 3speak-mcp-backup.timer
systemctl enable --now 3speak-mcp-health.timer
systemctl enable --now 3speak-mcp-knowledge.timer
systemctl start 3speak-mcp-knowledge.service   # first clone + knowledge.json
systemctl restart 3speak-mcp.service
sleep 2
curl -fsS http://127.0.0.1:4100/health && echo

echo "== nginx"
if [[ ! -f /etc/nginx/sites-enabled/mcp.3speak.tv.conf ]]; then
  install -m 644 "$SRC/deploy/mcp.3speak.tv.conf" /etc/nginx/sites-enabled/mcp.3speak.tv.conf
fi
nginx -t
systemctl reload nginx

cat <<'EOF'

Installed. Next (once): TLS
  sudo certbot --nginx -d mcp.3speak.tv
  sudo nginx -t && sudo systemctl reload nginx
  sudo certbot renew --dry-run
Then check:  curl -s https://mcp.3speak.tv/health
EOF
