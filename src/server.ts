import express, { type NextFunction, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createOAuthMetadata, mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { config, MCP_LOGIN_PATH, MCP_PATH } from "./config.js";
import { sweep } from "./db.js";
import { nodeStatus } from "./hive.js";
import { log } from "./log.js";
import { loginRouter } from "./auth/login.js";
import { provider, SCOPES } from "./auth/provider.js";
import { esc, page, pageCsp } from "./pages.js";
import { rateLimitKey } from "./ratelimit.js";
import { signRouter } from "./sign.js";
import { buildServer } from "./tools.js";

const here = dirname(fileURLToPath(import.meta.url));
const app = express();
app.disable("x-powered-by");
// nginx on the same box sets X-Forwarded-For
app.set("trust proxy", "loopback");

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
  service_documentation: config.publicUrl + "/",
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
    resource_documentation: config.publicUrl + "/",
  };
}
app.get(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"], (_req, res) => {
  res.json(prm(resourceUrl(MCP_PATH)));
});
app.get("/.well-known/oauth-protected-resource/mcp/login", (_req, res) => {
  res.json(prm(resourceUrl(MCP_LOGIN_PATH)));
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
// /mcp        works without login; signed-in tools ask the client to log in.
// /mcp/login  requires a token, so clients that only log in on connect (Claude) do.

type AuthedRequest = Request & { auth?: AuthInfo };

const wwwAuth = (path: string, extra = "") =>
  `Bearer resource_metadata="${config.publicUrl}/.well-known/oauth-protected-resource${path}"${extra}`;

function auth(required: boolean, path: string) {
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
      req.auth = await provider.verifyAccessToken(m[1]);
      next();
    } catch {
      res.setHeader("WWW-Authenticate", wwwAuth(path, ', error="invalid_token", error_description="The access token is invalid or expired"'));
      res.status(401).json({ error: "invalid_token" });
    }
  };
}

const allowedHosts = [new URL(config.publicUrl).host, `127.0.0.1:${config.port}`, `localhost:${config.port}`];

function mcpHandler(loginUrl: boolean) {
  return async (req: AuthedRequest, res: Response) => {
    if (req.method !== "POST") {
      // stateless server: no standalone SSE stream, no sessions to delete
      res.setHeader("Allow", "POST");
      return void res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
    }
    const server = buildServer({ loginUrl });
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
app.all(MCP_LOGIN_PATH, json, auth(true, MCP_LOGIN_PATH), mcpHandler(true));
app.all(MCP_PATH, json, auth(false, MCP_PATH), mcpHandler(false));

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
<p class="muted">This service never sees or stores your Hive keys and never signs anything for you.</p></div>`,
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
