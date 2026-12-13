import type { Request } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { isIP } from "node:net";
import { config } from "./config.js";
import { inIpList, ipList } from "./iplist.js";
import { log } from "./log.js";

// The client address all limits key on. req.ip is the address that connected to
// our reverse proxy: Express believes X-Forwarded-For only from TRUST_PROXY
// (loopback by default, nginx on the same box). Behind Cloudflare that address
// is a Cloudflare edge; then the visitor address Cloudflare reports in
// CF-Connecting-IP is used, but only when the edge address is in CLOUDFLARE_IPS.
// Anyone else can send that header with any value.

const cloudflare = config.cloudflareIps.length ? ipList(config.cloudflareIps) : null;
let warned = false;

export function clientIp(req: Request): string {
  const peer = req.ip || req.socket?.remoteAddress || "unknown";
  const cf = req.headers["cf-connecting-ip"];
  if (typeof cf !== "string" || !cf) return peer;
  if (cloudflare && inIpList(cloudflare, peer)) {
    const visitor = cf.trim();
    if (isIP(visitor)) return visitor;
  } else if (!warned) {
    warned = true;
    log.warn(
      cloudflare
        ? "CF-Connecting-IP ignored: the request did not come from an address in CLOUDFLARE_IPS (the list may be out of date, or the origin was reached directly)"
        : "CF-Connecting-IP ignored: CLOUDFLARE_IPS is not set, so limits key on the proxy-reported address",
    );
  }
  return peer;
}

export function limiter(windowMs: number, limit: number) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(clientIp(req)),
  });
}

/** For the SDK's OAuth routers, which take express-rate-limit options. */
export const rateLimitKey = { keyGenerator: (req: Request) => ipKeyGenerator(clientIp(req)) };

// ---- tool calls ----------------------------------------------------------------------
// Token buckets in memory (one process): a bucket holds `limit` calls and refills
// continuously over the window, so a burst of `limit` calls is fine, after that
// about one call per window/limit.

type Bucket = { tokens: number; at: number };
export type Want = { key: string; limit: number };

export class TokenBuckets {
  private map = new Map<string, Bucket>();

  constructor(
    readonly windowMs: number,
    readonly maxKeys = 100_000,
  ) {}

  private level(key: string, limit: number, now: number): number {
    const b = this.map.get(key);
    if (!b) return limit;
    return Math.min(limit, b.tokens + ((now - b.at) * limit) / this.windowMs);
  }

  /**
   * Takes one token from every bucket in `wants`, or from none of them when one
   * is empty. Returns null when allowed, else the empty bucket with the longest
   * wait and the seconds until it has a token again. A limit of 0 or less means
   * no limit.
   */
  take(wants: Want[], now = Date.now()): { want: Want; retryAfter: number } | null {
    const states = wants.filter((w) => w.limit > 0).map((w) => ({ w, tokens: this.level(w.key, w.limit, now) }));
    let refused: { want: Want; retryAfter: number } | null = null;
    for (const s of states) {
      if (s.tokens >= 1) continue;
      const retryAfter = Math.max(1, Math.ceil(((1 - s.tokens) * this.windowMs) / s.w.limit / 1000));
      if (!refused || retryAfter > refused.retryAfter) refused = { want: s.w, retryAfter };
    }
    if (refused) return refused;
    for (const s of states) {
      // delete + set keeps the map in least-recently-used order for trim()
      this.map.delete(s.w.key);
      this.map.set(s.w.key, { tokens: s.tokens - 1, at: now });
    }
    if (this.map.size > this.maxKeys) this.trim(now);
    return null;
  }

  /** Drops buckets that are full again (the same as no bucket), then the least recently used. */
  trim(now = Date.now()) {
    for (const [k, b] of this.map) if (now - b.at >= this.windowMs) this.map.delete(k);
    while (this.map.size > this.maxKeys) this.map.delete(this.map.keys().next().value!);
  }

  get size() {
    return this.map.size;
  }
}

const toolBuckets = new TokenBuckets(config.toolRate.windowSeconds * 1000);
setInterval(() => toolBuckets.trim(), 5 * 60_000).unref();

export type ToolCaller = { account: string | null; ip: string | null };
export type ToolLimited = { scope: "account" | "address"; heavy: boolean; limit: number; retryAfter: number };

/**
 * Counts one call of a tool for the signed-in account (if any) and the client
 * address. Returns null when the call may run, else which limit it hit.
 */
export function checkToolCall(heavy: boolean, who: ToolCaller, buckets = toolBuckets): ToolLimited | null {
  const r = config.toolRate;
  const wants: (Want & { scope: ToolLimited["scope"]; heavy: boolean })[] = [];
  const ip = who.ip ? ipKeyGenerator(who.ip) : null;
  if (who.account) wants.push({ key: `acct:${who.account}`, limit: r.account, scope: "account", heavy: false });
  if (ip) wants.push({ key: `ip:${ip}`, limit: r.ip, scope: "address", heavy: false });
  if (heavy && who.account) wants.push({ key: `acct-heavy:${who.account}`, limit: r.heavyAccount, scope: "account", heavy: true });
  if (heavy && ip) wants.push({ key: `ip-heavy:${ip}`, limit: r.heavyIp, scope: "address", heavy: true });
  const refused = buckets.take(wants);
  if (!refused) return null;
  const w = refused.want as (typeof wants)[number];
  return { scope: w.scope, heavy: w.heavy, limit: w.limit, retryAfter: refused.retryAfter };
}

/** The text a rate-limited tool call returns. */
export function toolLimitedText(l: ToolLimited): string {
  const s = config.toolRate.windowSeconds;
  const per = s === 60 ? "per minute" : `per ${s} seconds`;
  const who = l.scope === "account" ? "this Hive account" : "this connection";
  const calls = l.limit === 1 ? "call" : "calls";
  const what = l.heavy ? `${calls} of the heavier statistics and history tools` : `tool ${calls}`;
  return `Rate limit reached: ${who} may make ${l.limit} ${what} ${per}. Try again in ${l.retryAfter} seconds. Tell the user to wait a moment; do not retry right away.`;
}
