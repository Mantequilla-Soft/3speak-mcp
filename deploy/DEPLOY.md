# Deploy: mcp.3speak.tv

DNS is done (`mcp.3speak.tv` -> this box, proxied by Cloudflare). The code is
built and tested as a normal user in a checkout of this repo. These are the root steps.

## 1. Install (once)

```bash
cd /path/to/3speak-mcp        # your checkout of this repo
sudo deploy/install.sh         # add NODE_SRC=... if /opt/node-v22.23.3 is missing
```

It:
- copies Node 22 to `/opt/node22`,
- creates the system user `mcp` with home `/srv/3speak-mcp`,
- syncs and builds the code there as `mcp`,
- generates `/srv/3speak-mcp/.env` (mode 600, random `TOKEN_PEPPER`, never printed)
  and sets the decided values (caps 1000 HIVE / 100 HBD, `HIVESIGNER_APP=threespeak`) on every run,
- adds the Discord webhook from `deploy/secrets.env` (gitignored, mode 600) to `.env`,
- installs and starts `3speak-mcp.service` (127.0.0.1:4100), the daily
  backup timer (`data/backups/`, keeps 7) and the health timer,
- installs the nginx vhost (HTTP only) and reloads nginx.

## 2. TLS

```bash
sudo certbot --nginx -d mcp.3speak.tv
sudo nginx -t && sudo systemctl reload nginx
sudo certbot renew --dry-run
curl -s https://mcp.3speak.tv/health
```

## 2b. Client addresses behind Cloudflare

Rate limits key on the client address. Behind Cloudflare, nginx sees a Cloudflare
edge address, and the visitor address is in the `CF-Connecting-IP` header, which the
server believes only from Cloudflare's own ranges. Do one of these:

- set `CLOUDFLARE_IPS` in `/srv/3speak-mcp/.env` to Cloudflare's ranges, comma separated,
  and restart the service:

  ```bash
  { curl -fsS https://www.cloudflare.com/ips-v4; echo; curl -fsS https://www.cloudflare.com/ips-v6; } | grep . | paste -sd, -
  ```

- or let nginx do it (`real_ip` module: `set_real_ip_from` for each Cloudflare range and
  `real_ip_header CF-Connecting-IP;` in the vhost); then leave `CLOUDFLARE_IPS` empty.

Without either, all visitors behind one Cloudflare edge share its limits, and the log
shows `CF-Connecting-IP ignored` once after each start. Cloudflare changes its list
rarely; check it now and then. `TRUST_PROXY` stays `loopback` (nginx on the same box).

## 3. HiveSigner login

Enabled (`HIVESIGNER_APP=threespeak`). It works because `threespeak`'s HiveSigner
`redirect_uris` include `https://mcp.3speak.tv/oauth/hivesigner/callback`; keep
that entry if the list is edited again.

## 4. Updates

```bash
cd /path/to/3speak-mcp                         # edit, test, commit
sudo deploy/update.sh                          # sync, npm ci, build, restart
```

Pending actions are in SQLite, so restarts do not drop them.

## Ops

- Logs: `journalctl -u 3speak-mcp -f` (tool, account, latency, errors; no tokens or bodies)
- Health: `GET /health` (also shows which Hive nodes are up). `3speak-mcp-health.timer`
  checks it every 2 min through Cloudflare and posts to Discord after 2 failures
  in a row, on recovery, and when all Hive nodes fail. Run once by hand:
  `sudo systemctl start 3speak-mcp-health && journalctl -u 3speak-mcp-health -n 3`
- Backups: `systemctl list-timers 3speak-mcp-backup.timer`, files in `/srv/3speak-mcp/data/backups/`
- Config: `/srv/3speak-mcp/.env`; list keys without values: `sudo grep -oE '^[A-Z0-9_]+=' /srv/3speak-mcp/.env`

## Test in the clients

- MCP Inspector: `npx @modelcontextprotocol/inspector`, Streamable HTTP, `https://mcp.3speak.tv/mcp`
- Claude: Settings > Connectors > Add custom connector, `https://mcp.3speak.tv/mcp/login`
- Claude, directory version (no transfers, sign-in only when a tool needs it): same, with `https://mcp.3speak.tv/mcp/directory`
- ChatGPT: Settings > Apps > Developer mode, create app with `https://mcp.3speak.tv/mcp`, OAuth
