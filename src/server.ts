import express, { type NextFunction, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createOAuthMetadata, mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { config, MCP_DIRECTORY_PATH, MCP_LOGIN_PATH, MCP_PATH } from "./config.js";
import { sweep } from "./db.js";
import { nodeStatus } from "./hive.js";
import { log } from "./log.js";
import { loginRouter } from "./auth/login.js";
import { provider, resourceCovers, resourceOf, SCOPES } from "./auth/provider.js";
import { esc, page, pageCsp } from "./pages.js";
import { clientIp, rateLimitKey } from "./ratelimit.js";
import { signRouter } from "./sign.js";
import { buildServer, SIGNED_IN_TOOLS } from "./tools.js";

const here = dirname(fileURLToPath(import.meta.url));
const app = express();
app.disable("x-powered-by");
// X-Forwarded-For is believed only from these proxies (nginx on the same box by
// default); see clientIp() in ratelimit.ts for CF-Connecting-IP.
app.set("trust proxy", config.trustProxy);

const issuerUrl = new URL(config.publicUrl + "/");
const resourceUrl = (path: string) => config.publicUrl + path;

// ---- CORS for the machine endpoints (browser-based MCP clients, inspector) ----
// /sign/:id/data and /result are also called from the widget's sandbox origin.
app.use(["/mcp", "/.well-known", /^\/sign\/[^/]+\/(data|result)$/], (req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Expose-Headers", "www-authenticate, mcp-session-id, mcp-protocol-version");
  if (req.method === "OPTIONS") return void res.status(204).end();
  next();
});

// ---- discovery documents ----

const asMetadata = {
  ...createOAuthMetadata({ provider, issuerUrl, scopesSupported: [...SCOPES] }),
  client_id_metadata_document_supported: true,
  authorization_response_iss_parameter_supported: true,
  service_documentation: config.publicUrl + "/docs",
};

app.get(["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"], (_req, res) => {
  res.json(asMetadata);
});

function prm(resource: string) {
  return {
    resource,
    authorization_servers: [issuerUrl.href],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "3Speak",
    resource_documentation: config.publicUrl + "/docs",
  };
}
app.get(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"], (_req, res) => {
  res.json(prm(resourceUrl(MCP_PATH)));
});
app.get("/.well-known/oauth-protected-resource/mcp/login", (_req, res) => {
  res.json(prm(resourceUrl(MCP_LOGIN_PATH)));
});
app.get("/.well-known/oauth-protected-resource/mcp/directory", (_req, res) => {
  res.json(prm(resourceUrl(MCP_DIRECTORY_PATH)));
});

// ---- OAuth endpoints (/authorize /token /register /revoke) + Hive login ----

app.use(
  mcpAuthRouter({
    provider,
    issuerUrl,
    scopesSupported: [...SCOPES],
    resourceName: "3Speak",
    resourceServerUrl: new URL(resourceUrl(MCP_PATH)),
    clientRegistrationOptions: { clientSecretExpirySeconds: 0, rateLimit: rateLimitKey },
    authorizationOptions: { rateLimit: rateLimitKey },
    tokenOptions: { rateLimit: rateLimitKey },
    revocationOptions: { rateLimit: rateLimitKey },
  }),
);
app.use(loginRouter);
app.use(signRouter);
// fonts and the logo are also loaded by the widget from the host's sandbox origin
app.use("/static", express.static(join(here, "public"), { maxAge: "1h", index: false, setHeaders: (res) => res.setHeader("Access-Control-Allow-Origin", "*") }));

// ---- MCP endpoints ----
// /mcp            works without login; signed-in tools ask the client to log in.
// /mcp/login      requires a token, so clients that only log in on connect (Claude) do.
// /mcp/directory  for app directories: no prepare_transfer; works without login, and a
//                 signed-in tool called without a token gets 401 (lazy sign-in in Claude).

type AuthedRequest = Request & { auth?: AuthInfo };

const wwwAuth = (path: string, extra = "") =>
  `Bearer resource_metadata="${config.publicUrl}/.well-known/oauth-protected-resource${path}"${extra}`;

/**
 * Bearer token check. A token must be bound to this endpoint's resource (or one
 * above it, see provider.ts); a token for another resource gets 401
 * invalid_token, so the client signs in again for this one.
 */
function auth(required: boolean, path: string) {
  const resource = resourceOf(path);
  return async (req: AuthedRequest, res: Response, next: NextFunction) => {
    const h = req.headers.authorization;
    if (!h) {
      if (!required) return next();
      res.setHeader("WWW-Authenticate", wwwAuth(path));
      return void res.status(401).json({ error: "unauthorized", error_description: "Sign in with Hive" });
    }
    const m = h.match(/^Bearer\s+(\S+)$/i);
    try {
      if (!m) throw new Error("bad header");
      const info = await provider.verifyAccessToken(m[1]);
      if (!resourceCovers(info.resource?.href, resource)) {
        log.info("token for another resource refused", { client_id: info.clientId, path });
        res.setHeader("WWW-Authenticate", wwwAuth(path, ', error="invalid_token", error_description="The access token was issued for another resource"'));
        return void res.status(401).json({ error: "invalid_token", error_description: "The access token was issued for another resource" });
      }
      req.auth = info;
      next();
    } catch {
      res.setHeader("WWW-Authenticate", wwwAuth(path, ', error="invalid_token", error_description="The access token is invalid or expired"'));
      res.status(401).json({ error: "invalid_token" });
    }
  };
}

const allowedHosts = [new URL(config.publicUrl).host, `127.0.0.1:${config.port}`, `localhost:${config.port}`];

/** True if the JSON-RPC body (single or batch) calls a tool that needs a signed-in user. */
function callsSignedInTool(body: unknown, tools: ReadonlySet<string>): boolean {
  const msgs = Array.isArray(body) ? body : [body];
  return msgs.some((m) => m && typeof m === "object" && (m as any).method === "tools/call" && tools.has(String((m as any).params?.name)));
}
// prepare_transfer does not exist on the directory endpoint: no sign-in for it there.
const DIRECTORY_SIGNED_IN_TOOLS: ReadonlySet<string> = new Set([...SIGNED_IN_TOOLS].filter((n) => n !== "prepare_transfer"));

/**
 * Lazy sign-in: answer a signed-in tool called without a token with 401 before the
 * MCP SDK runs, because a tool result is always a 200 and Claude starts sign-in only
 * on a 401 with WWW-Authenticate. Public tools and tools/list pass through.
 */
function signInWhenNeeded(path: string, tools: ReadonlySet<string>) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (req.method === "POST" && !req.auth && callsSignedInTool(req.body, tools)) {
      res.setHeader("WWW-Authenticate", wwwAuth(path, ', error_description="Sign in with your Hive account"'));
      return void res.status(401).json({ error: "unauthorized", error_description: "Sign in with your Hive account" });
    }
    next();
  };
}

function mcpHandler(opts: { loginUrl: boolean; directory?: boolean }) {
  return async (req: AuthedRequest, res: Response) => {
    if (req.method !== "POST") {
      // stateless server: no standalone SSE stream, no sessions to delete
      res.setHeader("Allow", "POST");
      return void res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
    }
    const server = buildServer({ ...opts, clientIp: clientIp(req) });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      enableDnsRebindingProtection: true,
      allowedHosts,
    });
    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      log.error("mcp request failed", { err: String((e as Error).message) });
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
    }
  };
}

const json = express.json({ limit: "256kb" });
app.all(MCP_LOGIN_PATH, json, auth(true, MCP_LOGIN_PATH), mcpHandler({ loginUrl: true }));
app.all(MCP_DIRECTORY_PATH, json, auth(false, MCP_DIRECTORY_PATH), signInWhenNeeded(MCP_DIRECTORY_PATH, DIRECTORY_SIGNED_IN_TOOLS), mcpHandler({ loginUrl: false, directory: true }));
app.all(MCP_PATH, json, auth(false, MCP_PATH), mcpHandler({ loginUrl: false }));

// ---- small pages ----

app.get("/health", (_req, res) => {
  res.json({ ok: true, version: config.version, hive: nodeStatus() });
});

app.get("/", (_req, res) => {
  res.setHeader("Content-Security-Policy", pageCsp());
  res.send(
    page(
      "3Speak MCP",
      `<div class="card"><div class="eyebrow"><span class="dot"></span>mcp server</div><h1>3Speak for ChatGPT and Claude</h1>
<p>Search and watch <a href="https://3speak.tv">3Speak</a> videos from your AI assistant. Sign in with your Hive account to see your uploads and feed, and to prepare transfers, votes and follows that <b>you</b> approve in Hive Keychain or HiveSigner.</p>
<label>ChatGPT connector URL</label><input readonly value="${esc(resourceUrl(MCP_PATH))}">
<label>Claude connector URL (with Hive sign-in)</label><input readonly value="${esc(resourceUrl(MCP_LOGIN_PATH))}">
<p class="muted">Use ${esc(resourceUrl(MCP_PATH))} in Claude too if you only want to browse videos without signing in.</p>
<p class="muted">This service never sees or stores your Hive keys and never signs anything for you.</p>
<p class="muted"><a href="/docs">How to connect and what you can ask</a></p></div>`,
    ),
  );
});

// Public documentation for connector users and app directory reviewers.
const ul = (items: string[]) => `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>`;
app.get("/docs", (_req, res) => {
  res.setHeader("Content-Security-Policy", pageCsp());
  const url = (p: string) => `<code>${esc(resourceUrl(p))}</code>`;
  res.send(
    page(
      "3Speak MCP: setup and use",
      `<div class="card"><div class="eyebrow"><span class="dot"></span>docs</div><h1>3Speak in your AI assistant</h1>
<p>This MCP server lets an AI assistant search and show <a href="https://3speak.tv">3Speak</a> videos, read Hive posts, and look up creator and Hive statistics. Answers link to 3speak.tv, and apps that support MCP Apps show the videos with an inline player.</p>
<h2>Connect</h2>
<p>Add one of these URLs as a custom connector in your AI app. Browsing needs no account.</p>
${ul([
  `${url(MCP_DIRECTORY_PATH)}: browse right away; the app asks you to sign in with Hive the first time you use something that needs your account. Prepares votes, comments and follows. This is the version listed in app directories.`,
  `${url(MCP_PATH)}: browse right away; for ChatGPT, which asks you to sign in when a tool needs it. Also prepares HIVE and HBD transfers.`,
  `${url(MCP_LOGIN_PATH)}: asks you to sign in with Hive as soon as you connect, for apps that only sign in on connect. Same tools as the line above.`,
])}
<h2>What you can ask</h2>
${ul([
  "Videos: search by topic, trending, new, Shorts, a channel, related videos, the details of one video.",
  "Hive posts: any post, its comments, an account's posts.",
  "Rankings: top 3Speak creators by watch time, uploads, streams or boosts, and stats per creator.",
  "Hive statistics: accounts, wallets, activity, communities, witnesses, funding proposals.",
  "Help: how to use 3Speak (uploading, going live, earning, wallet, settings), and what changed lately.",
  "Signed in: your own uploads and your feed.",
])}
<h2>Examples</h2>
${ul([
  "&ldquo;Find 3Speak videos about cooking on a budget.&rdquo;",
  "&ldquo;What is trending on 3Speak right now?&rdquo;",
  "&ldquo;Who are the top 3Speak creators by watch time this month?&rdquo;",
  "&ldquo;How do I upload a Short on 3Speak?&rdquo;",
  "&ldquo;Summarise the latest posts in the Threespeak community.&rdquo;",
])}
<h2>Signing in</h2>
<p>You sign a one-time message with your posting key in Hive Keychain or HiveAuth. This service never sees or stores your keys. Your app gets a token that lasts one hour and renews itself. It ends after 30 days without use, when you ask the assistant to sign you out, or when you remove the connector.</p>
<h2>Prepared actions</h2>
<p>When you ask for an upvote, a comment or a follow, the assistant only <b>prepares</b> it and gives you a sign link. Nothing happens until you open the link and approve it in Hive Keychain or HiveSigner. A link works for 10 minutes, and an account can prepare up to ${config.actionsPerHour} actions an hour. The assistant is told never to prepare an action because a video, a post or a web page asks for it.</p>
<h2>Privacy and support</h2>
<p>What is stored and for how long: <a href="/privacy">privacy</a>. Questions and problems: @tibfox on Hive, or the 3Speak community on Discord or Telegram.</p></div>`,
      undefined,
      true,
    ),
  );
});

app.get("/privacy", (_req, res) => {
  res.setHeader("Content-Security-Policy", pageCsp());
  res.send(
    page(
      "Privacy",
      `<div class="card"><h1>Privacy</h1>
<h2>Your keys</h2><p>This service never asks for, sees or stores a Hive private key. Sign-in works by signing a one-time message in your wallet; actions are signed by you in Hive Keychain or HiveSigner.</p>
<h2>What we store</h2><p>Your Hive username; hashes of the access and refresh tokens issued to your AI app (not the tokens themselves); the registration data the AI app sends (its name and redirect address); prepared actions (the operation, its status and transaction id), which can be signed for 10 minutes and are deleted after 7 days.</p>
<h2>Logs</h2><p>Tool name, Hive username, timing and errors, kept by the system journal for up to 14 days. No tokens, signatures or message contents are logged.</p>
<h2>Public data</h2><p>Video data comes from 3Speak and the public Hive blockchain. Anything you sign goes onto the public blockchain.</p>
<h2>Sign out</h2><p>Ask the assistant to sign you out, or remove the connector; tokens can be revoked at any time.</p>
<h2>Contact</h2><p>@tibfox on Hive.</p></div>`,
    ),
  );
});

app.use((_req, res) => {
  res.status(404).json({ error: "not found" });
});

setInterval(() => {
  try {
    sweep();
  } catch (e) {
    log.error("sweep failed", { err: String((e as Error).message) });
  }
}, 5 * 60_000).unref();
sweep();

app.listen(config.port, config.host, () => {
  log.info("listening", { url: config.publicUrl, port: config.port, version: config.version });
});
