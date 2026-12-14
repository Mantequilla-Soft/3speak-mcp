import { readFileSync } from "node:fs";

// All runtime settings come from the environment (.env via systemd EnvironmentFile).
// Secrets (TOKEN_PEPPER) are generated on the box and never logged.

function num(name: string, def: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return def;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
}

function list(name: string, def: string[]): string[] {
  const v = process.env[name];
  if (!v) return def;
  return v.split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * Express "trust proxy": the reverse proxies in front of this server whose
 * X-Forwarded-For is believed. Addresses, CIDR ranges or the names loopback,
 * linklocal, uniquelocal, comma separated; a number = that many hops; empty,
 * "false" or "none" = no proxy (the socket address is the client). "true"
 * would let any client choose its own address, so it is refused.
 */
export function parseTrustProxy(value: string | undefined): string | number | false {
  const v = (value ?? "loopback").trim();
  if (v === "" || v === "false" || v === "none") return false;
  if (/^\d+$/.test(v)) return Number(v);
  if (v === "true" || v === "*") throw new Error("TRUST_PROXY=true would let any client choose its address: list the proxy addresses instead (default loopback)");
  return v;
}

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const publicUrl = (process.env.PUBLIC_URL || "http://localhost:4100").replace(/\/+$/, "");

export const config = {
  version: pkg.version,
  port: num("PORT", 4100),
  host: process.env.HOST || "127.0.0.1",
  publicUrl,
  // Proxies in front of this server (nginx on the same box by default).
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  // Cloudflare's edge ranges (https://www.cloudflare.com/ips/). CF-Connecting-IP
  // is used as the client address only when the request came from one of them.
  // Empty = CF-Connecting-IP is ignored.
  cloudflareIps: list("CLOUDFLARE_IPS", []),
  dbPath: process.env.DB_PATH || "./data/mcp.sqlite",
  // Help knowledge base, rebuilt by deploy/knowledge-sync.sh (see src/knowledge.ts).
  knowledgePath: process.env.KNOWLEDGE_PATH || "./data/knowledge.json",
  // HMAC key for hashing tokens at rest. Required in production.
  tokenPepper: process.env.TOKEN_PEPPER || "",
  checkerUrl: (process.env.CHECKER_URL || "https://checker.3speak.tv").replace(/\/+$/, ""),
  hiveNodes: list("HIVE_NODES", [
    "https://api.hive.blog",
    "https://api.deathwing.me",
    "https://api.openhive.network",
  ]),
  // HiveSigner OAuth login needs a registered app account. Empty = button hidden.
  hivesignerApp: process.env.HIVESIGNER_APP || "",
  hiveAuthServer: process.env.HIVEAUTH_SERVER || "wss://hive-auth.arcange.eu",

  accessTokenTtl: num("ACCESS_TOKEN_TTL", 3600),
  refreshTokenTtl: num("REFRESH_TOKEN_TTL", 30 * 24 * 3600),
  // How long a rotated-out refresh token still works (concurrent refresh race).
  refreshGraceSeconds: num("REFRESH_GRACE_SECONDS", 60),
  challengeTtl: 300,
  authRequestTtl: 900,

  actionTtl: 600,
  actionsPerHour: num("ACTIONS_PER_HOUR", 10),
  // Per-transfer caps. ASK the owner before raising.
  transferCapHive: num("TRANSFER_CAP_HIVE", 1000),
  transferCapHbd: num("TRANSFER_CAP_HBD", 100),

  httpTimeoutMs: 8000,
  cacheTtlMs: num("CACHE_TTL_MS", 60_000),

  // Tool calls allowed per window, per signed-in Hive account and per client
  // address (0 = no limit). Heavy tools (wide scans, account histories) also
  // count against the smaller heavy limits. AI apps that call from their own
  // servers share a few addresses among all their users: keep the address
  // limits well above the account limits.
  toolRate: {
    windowSeconds: num("TOOL_RATE_WINDOW_SECONDS", 60),
    account: num("TOOL_RATE_ACCOUNT", 60),
    ip: num("TOOL_RATE_IP", 300),
    heavyAccount: num("TOOL_RATE_HEAVY_ACCOUNT", 15),
    heavyIp: num("TOOL_RATE_HEAVY_IP", 60),
  },
};

export const isProd = process.env.NODE_ENV === "production";

if (isProd && config.tokenPepper.length < 32) {
  throw new Error("TOKEN_PEPPER must be set (32+ chars) in production");
}

export const MCP_PATH = "/mcp";
export const MCP_LOGIN_PATH = "/mcp/login";
// For app directories: no prepare_transfer, sign-in asked only by signed-in tools (401).
export const MCP_DIRECTORY_PATH = "/mcp/directory";
