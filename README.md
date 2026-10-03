# mcp.3speak.tv

MCP server that lets ChatGPT (Apps SDK / MCP Apps) and Claude (custom connector)
search and watch 3Speak videos, sign a user in with their Hive account, and
**prepare** Hive actions (transfers, votes, follows) that the user signs
themselves in Hive Keychain or HiveSigner.

The server never holds a Hive key and never signs or broadcasts anything.

## Connector URLs

| URL | Use |
|---|---|
| `https://mcp.3speak.tv/mcp` | ChatGPT. Works without login; signed-in tools trigger the OAuth login (`mcp/www_authenticate`). Also Claude, browse-only. |
| `https://mcp.3speak.tv/mcp/login` | Claude with Hive sign-in. Same tools, but answers 401 without a token so the client logs in on connect. |

## Tools

Public, read-only: `search_videos`, `trending_videos`, `new_videos`, `shorts`,
`get_video`, `related_videos`, `channel_videos` (all with votes, comments and
rewards from the Hive post), plus any Hive post in any format: `get_post`,
`get_comments`, `account_posts`.

Signed in, read-only: `whoami`, `my_videos`, `my_feed`, `action_status`, plus `logout`.

Signed in, prepare only (user signs): `prepare_transfer` (Active key),
`prepare_vote` and `prepare_comment` (Posting, any Hive post or comment),
`prepare_follow` (Posting).

All video tools render one MCP Apps widget (`ui://3speak/widget-v3.html`):
cards with an inline `play.3speak.tv` player. Prepare tools render an action
card whose button opens `/sign/<id>`.

## How login works

OAuth 2.1 authorization server built on the MCP SDK (`/authorize`, `/token`,
`/register`, `/revoke`, metadata under `/.well-known/`). Supports dynamic client
registration and client ID metadata documents, PKCE S256, `iss` in the
authorization response. `/authorize` parks the request and shows
`/oauth/login`, where the user signs a one-time challenge (5 min, single use)
with their posting key via Keychain (`requestSignBuffer`) or HiveAuth (QR /
Keychain Mobile). The server checks the signature against the account's
current posting `key_auths`. HiveSigner login appears when `HIVESIGNER_APP` is set.

Tokens are opaque, stored as HMAC hashes (`TOKEN_PEPPER`). Access 1 h, refresh
30 days, rotating; a rotated refresh token keeps working for 60 s (concurrent
refresh race), reuse after that revokes the whole token family.

## How actions work

`prepare_*` validates everything server side (sender = token account,
recipient exists, amount 3 decimals and within balance and cap, memo not a
private key, rate limit 10 per hour), stores a pending action (10 min, SQLite)
and returns `https://mcp.3speak.tv/sign/<id>`. That page shows the action in
plain words with an "Only approve if YOU asked for this" warning; a button click
calls Keychain `requestBroadcast` with exactly the stored ops, or the user takes
the HiveSigner link. Completion is confirmed from the account's on-chain history,
not from what the browser reports.

## Develop

Needs Node 22 (`~/.local/opt/node22/bin` on this box).

```bash
npm ci
npm run build
node dist/server.js            # http://localhost:4100
node scripts/smoke.mjs         # calls every public tool
npm test                       # e2e: OAuth, tools, actions, sign page (temp DB, port 4199)
```

`test/` and `scripts/smoke.mjs` call the live checker and Hive nodes.

## Deploy

See [deploy/DEPLOY.md](deploy/DEPLOY.md).
