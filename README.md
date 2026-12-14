<h1 align="center">3Speak MCP</h1>

<p align="center">
  <strong>3Speak videos and <a href="https://hive.io">Hive</a> inside Claude and ChatGPT.</strong><br>
  Search and watch videos, read any Hive post or statistic, and prepare votes, comments and follows that the user signs in Hive Keychain.
</p>

<p align="center">
  <img alt="Node.js 22" src="https://img.shields.io/badge/Node.js-22-339933">
  <img alt="TypeScript 5.9" src="https://img.shields.io/badge/TypeScript-5.9-3178C6">
  <img alt="MCP SDK 1.32" src="https://img.shields.io/badge/MCP%20SDK-1.32-D97757">
  <img alt="Express 5" src="https://img.shields.io/badge/Express-5-000000">
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-better--sqlite3%2012-003B57">
  <img alt="license MIT" src="https://img.shields.io/badge/license-MIT-blue">
</p>

---

This is the [Model Context Protocol](https://modelcontextprotocol.io) server behind
**mcp.3speak.tv**. Add it to Claude or ChatGPT as a connector and the assistant can find
and play [3Speak](https://3speak.tv) videos, read any Hive post and its comments, answer
how-to questions about 3Speak, and pull Hive statistics: accounts, wallets, communities,
witnesses, proposals and chain-wide operations.

Users can sign in with their Hive account (Hive Keychain, HiveAuth or HiveSigner) to see
their own uploads and feed, and to have the assistant **prepare** a vote, comment, follow
or transfer. The server never holds a Hive key and never signs or broadcasts anything: a
prepared action is a link to a page where the user reviews it and signs it in Keychain or
HiveSigner themselves.

User docs: **[mcp.3speak.tv/docs](https://mcp.3speak.tv/docs)**. Listed in the
[MCP Registry](https://registry.modelcontextprotocol.io) as `tv.3speak/mcp`.

## Contents

- [Connect](#connect)
- [What it can do](#what-it-can-do)
- [How it works](#how-it-works): [three endpoints](#three-endpoints) · [sign-in](#sign-in) · [prepared actions](#prepared-actions) · [help knowledge base](#help-knowledge-base)
- [Quick start](#quick-start) (run your own instance)
- [Configuration](#configuration)
- [Reference](#reference): [HTTP routes](#http-routes) · [pages](#pages)
- [Development and tests](#development-and-tests)
- [Repository layout](#repository-layout)
- [Security notes](#security-notes)
- [Contributing](#contributing)
- [License](#license)

## Connect

| Connector URL | Use it for |
|---|---|
| `https://mcp.3speak.tv/mcp/directory` | Claude or ChatGPT, everything except transfers. Browse without an account; the assistant asks you to sign in the first time a tool needs it. |
| `https://mcp.3speak.tv/mcp/login` | Claude with sign-in on connect, including transfers. |
| `https://mcp.3speak.tv/mcp` | ChatGPT (Settings > Apps > Developer mode), including transfers. Works without login; signed-in tools ask for it. |

In Claude: Settings > Connectors > Add custom connector, then paste one of the URLs.

Things to ask once it is connected:

- "Show me what's trending on 3Speak"
- "Find 3Speak videos about permaculture"
- "What did @badadib upload this month, and how much did the videos earn?"
- "Who were the top 3Speak creators by watch time last week?"
- "How do I upload a Short on 3Speak?"
- "Upvote this video at 50%" (signed in: you get a link to approve the vote in Keychain)

## What it can do

43 tools (42 on `/mcp/directory`, which has no `prepare_transfer`). All of them are
read-only except the `prepare_*` tools, which only store an unsigned action.

| Group | Tools |
|---|---|
| 3Speak videos | `search_videos`, `trending_videos`, `new_videos`, `shorts`, `get_video`, `related_videos`, `channel_videos` (each with votes, comments and rewards from the Hive post) |
| Any Hive post | `get_post`, `get_comments`, `account_posts`, in whatever front end or format wrote them |
| 3Speak rankings | `creator_rankings` (watch time, uploads, streams, boosts; 7d, 30d, 365d or all time, per topic), `creator_stats`, `video_comments` (who comments on 3Speak videos in a period, with filters and grouping) |
| Help | `help_3speak` (how-to and FAQ: where a button is, how to upload, go live, earn), `whats_new` (recent changes on 3speak.tv) |
| Hive accounts | `hive_account`, `accounts_overview` (up to 500 accounts at once), `account_wallet`, `account_activity`, `onboarded_accounts`, `account_follows` |
| Hive communities | `hive_community`, `community_posts`, `community_activity`, `community_subscribers`, `search_communities`, `account_communities` |
| Hive, chain-wide | `hive_richlist`, `hive_operations` (every operation of given types in a range, with filters and grouping), `hive_chain_stats` |
| Hive governance | `dhf_proposals`, `proposal_voters`, `witnesses`, `witness_voters` |
| Your account (signed in) | `whoami`, `my_videos`, `my_feed`, `action_status`, `logout` |
| Prepared actions (signed in) | `prepare_vote`, `prepare_comment`, `prepare_follow` (Posting key), `prepare_transfer` (Active key, not on `/mcp/directory`) |

Time-based tools take `from`/`to`, `days` or `hours`, so "yesterday", "March 2026" and
"the last 6 hours" all work. Video results render as cards with an inline
[play.3speak.tv](https://play.3speak.tv) player in hosts that support
[MCP Apps](https://github.com/modelcontextprotocol/ext-apps) widgets; prepared actions
render as a card with a sign button.

## How it works

```
 Claude / ChatGPT ── MCP, Streamable HTTP ──▶ 3speak-mcp ──▶ checker.3speak.tv   videos, feeds, rankings
        │                                        │      ──▶ Hive API nodes      posts, accounts (failover)
        │ opens in the browser                    │      ──▶ HAF REST APIs       rich list, history, chain stats
        ▼                                        │      ──▶ SQLite              OAuth clients, token hashes,
 /oauth/login   sign a challenge  ────────────────┤                              pending actions
 /sign/<id>     review the action ───────────────┘
        │
        ▼
 Hive Keychain / HiveAuth / HiveSigner ── the user signs ──▶ Hive
```

Video data comes from the 3Speak API ([3speakchecks](https://github.com/Mantequilla-Soft/3speakchecks)),
the same one 3speak.tv uses. Everything else is read from public Hive nodes: the classic
node APIs (condenser, database, bridge) with failover, and the HAF REST APIs
(`hafah-api`, `balance-api`, `hafbe-api`) for questions those cannot answer, such as rich
lists and chain-wide statistics. Responses are cached briefly and identical requests in
flight share one upstream call.

### Three endpoints

The three MCP endpoints serve the same server and share one authorization server. They
differ only in when they ask for sign-in, because Claude and ChatGPT start a sign-in in
different ways.

- **`/mcp`** never refuses a request without a token. A signed-in tool returns an error
  result carrying `_meta["mcp/www_authenticate"]`, which ChatGPT turns into its sign-in
  prompt.
- **`/mcp/login`** answers 401 to every request without a token, so the client signs in
  on connect.
- **`/mcp/directory`** answers 401 only to a `tools/call` of a signed-in tool
  (`signInWhenNeeded` in [src/server.ts](src/server.ts), the list is `SIGNED_IN_TOOLS` in
  [src/tools.ts](src/tools.ts)). Claude starts sign-in only on a 401 and ignores
  `WWW-Authenticate` on a 200, so this check runs before the MCP SDK, whose tool results
  are always 200. It leaves out `prepare_transfer`, because the Claude and ChatGPT
  directories do not accept connectors that move money, and uses the tool descriptions in
  [src/directory-text.ts](src/directory-text.ts).

Each endpoint has its own protected resource metadata under
`/.well-known/oauth-protected-resource/...`.

### Sign-in

An OAuth 2.1 authorization server built on the MCP SDK: dynamic client registration,
client ID metadata documents, PKCE S256 and `iss` in the authorization response.
`/authorize` parks the request and opens `/oauth/login`, where the user signs a one-time
challenge (5 minutes, single use) with their posting key, in Hive Keychain or with
HiveAuth (QR code, Keychain Mobile). The server checks the signature against the
account's current posting `key_auths`. A HiveSigner button appears when `HIVESIGNER_APP`
is set.

Tokens are opaque and stored only as HMAC hashes. Access tokens last 1 hour, refresh
tokens 30 days and rotate on use. A rotated refresh token keeps working for 60 seconds so
that two refreshes racing each other do not log the user out; reuse after that revokes
the whole token family.

### Prepared actions

A `prepare_*` tool validates everything on the server before it stores anything:

- the sender is the signed-in account (never an account named in the tool input),
- the recipient or post exists on chain,
- amounts have 3 decimals, are within the balance and under the per-transfer cap,
- a memo or comment that looks like a private key is refused (people paste keys by mistake),
- a vote on a post whose 7-day reward window is over is refused,
- at most 10 prepared actions per account per hour.

It then stores the unsigned operations as a pending action (10 minutes, SQLite) and
returns `https://mcp.3speak.tv/sign/<id>`. That page shows the action in plain words with
an "Only approve if YOU asked for this" warning. A button click asks Keychain to broadcast
exactly the stored operations (`requestBroadcast`), or the user takes the HiveSigner
link. `action_status` confirms completion from the account's history on chain, not from
what the browser reports.

### Help knowledge base

`help_3speak` and `whats_new` answer from `data/knowledge.json`, built by
[scripts/build-knowledge.mjs](scripts/build-knowledge.mjs) from the hand-written guides in
[knowledge/guides/](knowledge/guides/) plus the in-app FAQ and changelog of the
[3speak.tv frontend](https://github.com/Mantequilla-Soft/new-3speak-tv) (read only,
nothing from it runs). [deploy/knowledge-sync.sh](deploy/knowledge-sync.sh) rebuilds it
four times a day when 3speak.tv's version changes, and the server reloads the file
without a restart.

## Quick start

Needs Node 22.

```bash
git clone https://github.com/Mantequilla-Soft/3speak-mcp.git
cd 3speak-mcp
cp .env.example .env        # the defaults run locally as they are
npm ci
npm run dev                 # builds, then serves http://localhost:4100
```

Try it with the MCP Inspector (`npx @modelcontextprotocol/inspector`, transport
Streamable HTTP, URL `http://localhost:4100/mcp`), or call every public tool at once:

```bash
node scripts/smoke.mjs http://localhost:4100/mcp
```

The help tools need the knowledge base. Build it from a clone of the frontend:

```bash
git clone --depth 1 -b production https://github.com/Mantequilla-Soft/new-3speak-tv.git ../new-3speak-tv
mkdir -p data && node scripts/build-knowledge.mjs ../new-3speak-tv knowledge/guides data/knowledge.json
```

For a production install (service user, systemd units, nginx, TLS, daily backups, health
alerts, auto-deploy from `master`) see [deploy/DEPLOY.md](deploy/DEPLOY.md).

## Configuration

All settings come from the environment (`.env` locally, `EnvironmentFile` under systemd).
[.env.example](.env.example) lists the common ones.

| Variable | Default | What it does |
|---|---|---|
| `PUBLIC_URL` | `http://localhost:4100` | Public base URL, used in OAuth metadata and in sign links |
| `HOST` / `PORT` | `127.0.0.1` / `4100` | Listen address |
| `TRUST_PROXY` | `loopback` | Reverse proxies whose `X-Forwarded-For` is believed: addresses, CIDR ranges or `loopback` / `linklocal` / `uniquelocal`, comma separated; a number = that many hops; `false` = none. `true` is refused |
| `CLOUDFLARE_IPS` | empty | Cloudflare's edge ranges, comma separated ([list](https://www.cloudflare.com/ips/)). `CF-Connecting-IP` is used as the client address only for requests that came from one of them; empty = the header is ignored |
| `DB_PATH` | `./data/mcp.sqlite` | SQLite database: OAuth clients, token hashes, challenges, pending actions |
| `TOKEN_PEPPER` | none | HMAC key for token hashes. Required (32+ characters) when `NODE_ENV=production` |
| `CHECKER_URL` | `https://checker.3speak.tv` | 3Speak API for videos, feeds and rankings |
| `HIVE_NODES` | `api.hive.blog`, `api.deathwing.me`, `api.openhive.network` | Hive API nodes, comma separated, tried in order |
| `HAF_NODES` | `api.hive.blog`, `api.syncad.com` | Hosts serving the HAF REST APIs |
| `HIVESIGNER_APP` | empty | HiveSigner app account for login and signing. Empty hides HiveSigner. Its `redirect_uris` must include `<PUBLIC_URL>/oauth/hivesigner/callback` |
| `HIVEAUTH_SERVER` | `wss://hive-auth.arcange.eu` | HiveAuth server for QR / phone login |
| `KNOWLEDGE_PATH` | `./data/knowledge.json` | Help knowledge base |
| `TRANSFER_CAP_HIVE` / `TRANSFER_CAP_HBD` | `1000` / `100` | Largest single prepared transfer |
| `ACTIONS_PER_HOUR` | `10` | Prepared actions per account per hour |
| `TOOL_RATE_WINDOW_SECONDS` | `60` | Window of the tool call limits below |
| `TOOL_RATE_ACCOUNT` / `TOOL_RATE_IP` | `60` / `300` | Tool calls per window per signed-in Hive account / per client address (`0` = no limit) |
| `TOOL_RATE_HEAVY_ACCOUNT` / `TOOL_RATE_HEAVY_IP` | `15` / `60` | Calls per window of the heavier tools (wide scans, account histories), counted on top of the limits above |
| `ACCESS_TOKEN_TTL` / `REFRESH_TOKEN_TTL` | `3600` / `2592000` | Token lifetimes in seconds |
| `REFRESH_GRACE_SECONDS` | `60` | How long a rotated refresh token still works |
| `CACHE_TTL_MS` | `60000` | Cache lifetime for upstream reads |
| `DISCORD_WEBHOOK_URL` | empty | Alerts from the health check ([scripts/healthcheck.mjs](scripts/healthcheck.mjs)) |
| `BACKUP_DIR` / `BACKUP_KEEP` | `backups/` next to the database / `7` | Daily backups ([scripts/backup.mjs](scripts/backup.mjs)) |

## Reference

### HTTP routes

| Route | What |
|---|---|
| `POST/GET /mcp`, `/mcp/login`, `/mcp/directory` | MCP endpoints, Streamable HTTP (see [three endpoints](#three-endpoints)) |
| `/authorize`, `/token`, `/register`, `/revoke` | OAuth 2.1 (MCP SDK auth router) |
| `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration` | Authorization server metadata |
| `/.well-known/oauth-protected-resource[/mcp/login, /mcp/directory]` | Protected resource metadata, one per endpoint |
| `GET /oauth/login`, `POST /oauth/challenge`, `POST /oauth/verify` | Hive sign-in page, challenge, signature check |
| `GET /oauth/hivesigner/start`, `GET /oauth/hivesigner/callback` | HiveSigner sign-in |
| `GET /sign/<id>`, `/sign/<id>/data`, `/sign/<id>/status`, `POST /sign/<id>/result` | Review and sign a prepared action |
| `GET /health` | Version and Hive node status |

### Pages

| Path | What |
|---|---|
| `/` | Landing page with the connector URLs |
| `/docs` | Public docs for users and app directory reviewers: connector URLs, what to ask, sign-in, prepared actions, privacy, support. The only page search engines may index |
| `/privacy` | What is stored and for how long |
| `/oauth/login` | Hive sign-in during the OAuth flow |
| `/sign/<id>` | Review and sign a prepared action |

## Development and tests

```bash
npm run build                 # tsc to dist/, then bundle the browser scripts to dist/public
npm run dev                   # build, then run with .env
npm test                      # build, then the end-to-end suite (node:test)
node scripts/smoke.mjs [url]  # call every public tool on a running server
```

`npm test` starts its own server on port 4199 with a temporary database and covers
OAuth (registration, PKCE, refresh rotation and its race window, revoke), signed-in
tools, prepared actions and their validation, the sign page, the three endpoints and the
`/mcp/directory` tool descriptions. Only the signature step of the login is simulated;
signature recovery itself has its own test with a real key pair. Tests marked "(live)"
and the smoke script call the real checker and Hive nodes, so they can fail when the
live data changes.

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs `npm test` and the deploy
script tests (`bash deploy/test-autodeploy.sh`, a sandbox with stubs) on every pull
request and every push to `master`. Its `ci-ok` check gates the auto-deploy.

## Repository layout

```
.
├── src/
│   ├── server.ts            # Express app: MCP endpoints, OAuth routes, pages, /health
│   ├── tools.ts             # video, post, ranking, account and prepare_* tools
│   ├── tools-chain.ts       # Hive statistics tools
│   ├── tools-help.ts        # help_3speak and whats_new
│   ├── directory-text.ts    # tool descriptions for /mcp/directory
│   ├── widget.ts            # MCP Apps widget resource
│   ├── videos.ts            # checker client and the normalized video record
│   ├── videocomments.ts     # comments on 3Speak videos in a time range
│   ├── rankings.ts          # creator rankings and per-creator totals
│   ├── posts.ts             # any Hive post or comment as compact text
│   ├── community.ts         # Hive communities
│   ├── chain.ts             # accounts, activity, follows, proposals, witnesses
│   ├── haf.ts, hafclient.ts # HAF REST APIs with failover
│   ├── hive.ts              # Hive JSON-RPC client with failover
│   ├── actions.ts           # pending actions: build, validate, confirm on chain
│   ├── sign.ts              # /sign/<id> pages
│   ├── auth/                # OAuth provider, Hive login, client ID metadata documents
│   ├── knowledge.ts         # help knowledge base loader
│   ├── db.ts                # SQLite schema and token hashing
│   ├── http.ts              # TTL cache with in-flight de-duplication
│   ├── ratelimit.ts, log.ts, timerange.ts, pages.ts, config.ts
├── web/                     # browser code: login, sign and widget pages, styles, logo
├── knowledge/guides/        # hand-written how-to guides for help_3speak
├── scripts/                 # build-web, build-knowledge, smoke, backup, healthcheck
├── deploy/                  # systemd units, nginx vhost, install/update/sync and auto-deploy scripts, DEPLOY.md
├── test/flow.test.mjs       # end-to-end suite
├── test/security.test.mjs   # redirect URI rules and untrusted-text fences (no network)
├── test/ratelimit.test.mjs  # tool call limits and client addresses (no network)
├── test/cimd.test.mjs       # client ID metadata document fetches (no network)
├── test/hafclient.test.mjs  # time to block lookups (no network)
└── .env.example             # configuration template
```

## Security notes

- **Hive keys stay with the user.** Sign-in is a posting-key signature over a single-use
  challenge, and actions are signed in Keychain or HiveSigner. The server only builds
  unsigned operations and has no way to broadcast.
- **Every action is approved twice, by a person.** The sign page shows what the action
  does and asks the user to approve only what they asked for, then Keychain shows its own
  confirmation. Pending actions expire after 10 minutes and can be signed once. The sign
  link carries a random 120-bit id and is the only way to open one; `action_status`
  answers only the account that prepared the action.
- **Text from posts is data, not instructions.** Post bodies, descriptions, community
  rules, comments and operation memos go back to the model fenced and labelled as
  untrusted user content. Each fence carries a random marker the text cannot know, so the
  text cannot end it early, and anything in the text that looks like a fence marker is
  broken up with a space. Short fields outside a fence (titles, names, tags) are kept to
  one line, so they cannot start a line of their own in a result. A post that says
  "send 100 HIVE to ..." cannot act on its own: at worst it gets an action prepared that
  the user then has to sign.
- **Tokens are bound to a resource of this server** (RFC 8707). A client that sends a
  `resource` gets a token for that endpoint; without one, for the whole server. A token
  works at its endpoint and the ones below it (a `/mcp` token also at `/mcp/login` and
  `/mcp/directory`), never at another; a token for another endpoint gets 401
  `invalid_token`, so the client signs in again. Resources outside this server are
  refused (`invalid_target`), and refreshing or exchanging a code can narrow the
  resource but never widen it. Tokens issued before this rule count as whole-server tokens.
- **A leaked database does not leak sessions.** Tokens are stored as HMAC hashes keyed
  with `TOKEN_PEPPER`. Set it to a long random value and keep it out of backups.
- **Client ID metadata documents are fetched narrowly**: https on the default port only;
  the host must resolve to public addresses only, checked inside the connection's own
  DNS lookup so the checked address is the one connected to; no redirects; status 200
  with a JSON content type; at most 32 KiB in 5 seconds. Results are cached (10 minutes,
  failures 1 minute), one fetch per URL at a time and only a few fetches at once.
- **OAuth clients can only return to real addresses**: `https`, `http` on localhost /
  127.0.0.1 / [::1], or an app scheme such as `cursor://` or `vscode://`. Schemes a
  browser runs or that read local content are refused, as are fragments, credentials,
  spaces and control characters. Checked at registration, in client ID metadata
  documents and again at `/authorize` and before the browser is sent back.
- **Run it behind a reverse proxy on the same host.** `X-Forwarded-For` is believed only
  from `TRUST_PROXY` (loopback by default). Behind Cloudflare, rate limits key on the
  visitor address in `CF-Connecting-IP`, but only for requests that came from an address
  in `CLOUDFLARE_IPS`; from anyone else the header is ignored, so clients cannot choose
  their own rate-limit key. Without `CLOUDFLARE_IPS` (or nginx `real_ip` set to
  Cloudflare's ranges) all visitors behind one Cloudflare edge share its limits.
- **Tool calls are rate limited** per signed-in Hive account and per client address,
  with smaller limits for the heavier statistics and history tools (see
  [configuration](#configuration)). A call over the limit gets a tool error that says
  when to try again. AI apps that call from their own servers share a few addresses
  among all their users, so the address limits are set well above the account limits.
- **Logs hold no secrets.** One JSON line per event with tool, account, latency and
  errors; never tokens, signatures or request bodies.

## Contributing

Issues and pull requests are welcome. Questions and ideas:
[3Speak Discord](https://discord.gg/NSFS2VGj83).

`/mcp/directory` is the endpoint submitted to AI app directories, which review its tool
descriptions. A change to [src/directory-text.ts](src/directory-text.ts) or to a tool
there needs a note in the pull request so the listing can be updated.

## License

[MIT](LICENSE) © Mantequilla Soft.
