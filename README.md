# mcp.3speak.tv

MCP server that lets ChatGPT (Apps SDK / MCP Apps) and Claude (custom connector,
or the app directory) search and watch 3Speak videos, read any Hive post and
Hive statistics, answer how-to questions about 3Speak, sign a user in with their
Hive account, and **prepare** Hive actions (transfers, votes, comments, follows)
that the user signs themselves in Hive Keychain or HiveSigner.

The server never holds a Hive key and never signs or broadcasts anything.

## Connector URLs

| URL | Use |
|---|---|
| `https://mcp.3speak.tv/mcp` | ChatGPT. Works without login; signed-in tools trigger the OAuth login (`mcp/www_authenticate`). Also Claude, browse-only. |
| `https://mcp.3speak.tv/mcp/login` | Claude with Hive sign-in. Same tools, but answers 401 without a token so the client logs in on connect. |
| `https://mcp.3speak.tv/mcp/directory` | App directories (Claude, ChatGPT). No `prepare_transfer`: both directories refuse connectors that move money or crypto, even as a prepared sign link. Works without login; a signed-in tool (`SIGNED_IN_TOOLS` in `src/tools.ts`) called without a token gets a 401 before the MCP SDK runs, which is what makes Claude show its sign-in prompt and retry ("lazy authentication"). |

Public docs for users and directory reviewers: `https://mcp.3speak.tv/docs`, see [Pages](#pages).

## Tools

Public, read-only: `search_videos`, `trending_videos`, `new_videos`, `shorts`,
`get_video`, `related_videos`, `channel_videos` (all with votes, comments and
rewards from the Hive post), plus any Hive post in any format: `get_post`,
`get_comments`, `account_posts`.

Video tools read the 3Speak checker API (`CHECKER_URL`, default
`https://checker.3speak.tv`). `trending_videos` uses its ranked
`/feeds/trendingSorted`, the feed 3speak.tv shows; the plain `/feeds/trending`
only has legacy videos and is empty.

3Speak rankings: `creator_rankings` (leaderboard: watch time, uploads, streams,
boosts; 7d/30d/365d/all, per topic, optional comments/votes/rewards per
creator) and `creator_stats` (any period). `video_comments`: who comments on
3Speak videos in a period, in one call, with filters (minimum length, excluded
authors such as bots, creators' own replies, top-level only, some creators) and
grouped by commenter, video or creator.

Help (public): `help_3speak` answers how-to and FAQ questions about using
3Speak from the guides in `knowledge/guides/` and the in-app FAQ; `whats_new`
lists recent changes from the production frontend's changelog, optionally for
one part of the site. `scripts/build-knowledge.mjs` writes the knowledge file
(`KNOWLEDGE_PATH`, default `data/knowledge.json`); the `3speak-mcp-knowledge`
timer (`deploy/knowledge-sync.sh`, four times a day) rebuilds it when 3speak.tv's
version changes, and the server reloads it without a restart.

Hive statistics (public, read-only; time-based ones take `from`/`to`, `days` or
`hours`, so a specific day or any range works):

- accounts: `hive_account`, `accounts_overview` (up to 500 accounts in one
  call, with HP/creation/activity filters and sorting), `account_wallet` (incl. monthly balance history),
  `account_activity` (posts, comments, votes, follows, transfers, rewards,
  governance; daily series), `onboarded_accounts`, `account_follows`
- communities: `hive_community` (rules, team, subscribers), `community_posts`,
  `community_activity`, `community_subscribers`, `search_communities`,
  `account_communities`
- chain-wide: `hive_richlist`, `hive_operations` (every op of given types in a
  range, e.g. today's power-ups or new accounts; filters: `accounts` list with
  per-account breakdown, `exclude_accounts`, `min_amount`/`max_amount`,
  `asset`, `where` field matches, `self`, `text_contains`; `group_by` any
  field; `sort` newest/oldest/largest), `hive_chain_stats`
  (daily/monthly/yearly op counts, transactions, new accounts, power-ups/downs,
  transfer volume, HBD supply); `account_follows` also gives mutual,
  not_following_back and fans; `creator_rankings` takes an `accounts` list
- governance: `dhf_proposals`, `proposal_voters`, `witnesses`, `witness_voters`

Sources: classic node APIs (condenser, database, bridge) with failover, and the
HAF REST APIs (`hafah-api`, `balance-api`, `hafbe-api`) on api.hive.blog /
api.syncad.com (`HAF_NODES`). hafbe dates statistic buckets by their end,
balance-api by their start; `hive_chain_stats` relabels both to the period the
numbers cover and marks the running one "so far".

Signed in, read-only: `whoami`, `my_videos`, `my_feed`, `action_status`, plus `logout`.

Signed in, prepare only (user signs): `prepare_transfer` (Active key; not on
`/mcp/directory`),
`prepare_vote` and `prepare_comment` (Posting, any Hive post or comment),
`prepare_follow` (Posting).

All video tools render one MCP Apps widget (`ui://3speak/widget-v4.html`):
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

The three MCP endpoints share this authorization server and differ only in when
they ask for sign-in. Each has its own protected resource metadata under
`/.well-known/oauth-protected-resource/...`.

- `/mcp` never refuses a request without a token. A signed-in tool returns an
  error result carrying `_meta["mcp/www_authenticate"]`, which ChatGPT turns
  into its sign-in prompt.
- `/mcp/login` answers 401 to every request without a token, so the client
  signs in on connect.
- `/mcp/directory` answers 401 only to a `tools/call` of a signed-in tool
  (`signInWhenNeeded` in `src/server.ts`). Claude starts sign-in only on a 401
  and ignores `WWW-Authenticate` on a 200, so the check runs before the MCP SDK,
  whose tool results are always 200.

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

## Pages

| Path | What |
|---|---|
| `/` | Landing page with the connector URLs. |
| `/docs` | Public docs for users and app directory reviewers: connector URLs, what to ask, sign-in, prepared actions, privacy, support. The only page search engines may index; named as `service_documentation`. |
| `/privacy` | What is stored and for how long. |
| `/oauth/login` | Hive sign-in during the OAuth flow. |
| `/sign/<id>` | Review and sign a prepared action. |
| `/health` | Version and Hive node status. |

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
