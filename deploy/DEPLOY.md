# Deploy: mcp.3speak.tv

DNS is done (`mcp.3speak.tv` -> this box, proxied by Cloudflare). The code is
built and tested as `tibfox`. These are the root steps.

## 1. Install (once)

```bash
sudo /path/to/3speak-mcp/deploy/install.sh
```

It:
- copies Node 22 to `/opt/node22`,
- creates the system user `mcp` with home `/srv/3speak-mcp`,
- syncs and builds the code there as `mcp`,
- generates `/srv/3speak-mcp/.env` (mode 600, random `TOKEN_PEPPER`, never printed),
- installs and starts `3speak-mcp.service` (127.0.0.1:4100) and the daily
  backup timer (`data/backups/`, keeps 7),
- installs the nginx vhost (HTTP only) and reloads nginx.

## 2. TLS

```bash
sudo certbot --nginx -d mcp.3speak.tv
sudo nginx -t && sudo systemctl reload nginx
sudo certbot renew --dry-run
curl -s https://mcp.3speak.tv/health
```

## 3. Cloudflare

Connector requests from OpenAI and Anthropic must not be challenged. For
`mcp.3speak.tv` add a WAF custom rule "Skip" (all remaining custom rules, rate
limiting, managed rules, Super Bot Fight Mode) and make sure Bot Fight Mode does
not apply to it. SSL mode must be Full (strict) once certbot is done.

## 4. Updates

```bash
cd /path/to/3speak-mcp   # edit, test, commit
sudo deploy/update.sh                          # sync, npm ci, build, restart
```

Pending actions are in SQLite, so restarts do not drop them.

## Ops

- Logs: `journalctl -u 3speak-mcp -f` (tool, account, latency, errors; no tokens or bodies)
- Health: `GET /health` (also shows which Hive nodes are up)
- Backups: `systemctl list-timers 3speak-mcp-backup.timer`, files in `/srv/3speak-mcp/data/backups/`
- Config: `/srv/3speak-mcp/.env`; list keys without values: `sudo grep -oE '^[A-Z0-9_]+=' /srv/3speak-mcp/.env`

## Test in the clients

- MCP Inspector: `npx @modelcontextprotocol/inspector`, Streamable HTTP, `https://mcp.3speak.tv/mcp`
- Claude: Settings > Connectors > Add custom connector, `https://mcp.3speak.tv/mcp/login`
- ChatGPT: Settings > Apps > Developer mode, create app with `https://mcp.3speak.tv/mcp`, OAuth
