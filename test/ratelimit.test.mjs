// Tool call limits per signed-in account and per client address, the smaller
// limits for heavy tools, and which client address the limits key on (trusted
// proxies, CF-Connecting-IP only from Cloudflare). Starts its own server on a
// temp DB with low limits; needs no network (the tools called fail fast on
// their input).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 4196;
const BASE = `http://localhost:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), "mcp3s-rl-"));
const env = {
  ...process.env,
  PORT: String(PORT),
  PUBLIC_URL: BASE,
  DB_PATH: join(dir, "t.sqlite"),
  TOKEN_PEPPER: "test-pepper-test-pepper-test-pepper",
  TOOL_RATE_WINDOW_SECONDS: "600",
  TOOL_RATE_ACCOUNT: "2",
  TOOL_RATE_IP: "5",
  TOOL_RATE_HEAVY_ACCOUNT: "1",
  TOOL_RATE_HEAVY_IP: "2",
  // documentation and benchmark ranges stand in for Cloudflare's
  CLOUDFLARE_IPS: "198.18.0.0/15, 2001:db8:cf::/48",
};
delete env.TRUST_PROXY;
Object.assign(process.env, env);
let proc;

before(async () => {
  proc = spawn(process.execPath, ["dist/server.js"], { env, stdio: ["ignore", "ignore", "inherit"] });
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(BASE + "/health")).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start");
});
after(() => {
  proc?.kill();
  rmSync(dir, { recursive: true, force: true });
});

const { TokenBuckets, checkToolCall, clientIp, toolLimitedText } = await import("../dist/ratelimit.js");
const { parseTrustProxy } = await import("../dist/config.js");
const { inIpList, ipList } = await import("../dist/iplist.js");

test("token buckets: burst, refill, all or nothing, no limit at 0, bounded size", () => {
  const b = new TokenBuckets(60_000, 3);
  const t0 = 1_000_000;
  const a = { key: "a", limit: 2 };
  assert.equal(b.take([a], t0), null);
  assert.equal(b.take([a], t0), null);
  const refused = b.take([a], t0);
  assert.equal(refused.want.key, "a");
  assert.equal(refused.retryAfter, 30, "one token comes back after window / limit");
  assert.equal(b.take([a], t0 + 29_000)?.retryAfter, 1);
  assert.equal(b.take([a], t0 + 30_000), null, "refilled");

  // a refused call takes nothing from the other buckets
  const full = { key: "full", limit: 1 };
  const other = { key: "other", limit: 5 };
  assert.equal(b.take([full], t0), null);
  assert.ok(b.take([other, full], t0));
  for (let i = 0; i < 5; i++) assert.equal(b.take([other], t0), null, `other still has ${5 - i}`);
  assert.ok(b.take([other], t0));

  // longest wait wins
  const slow = { key: "slow", limit: 1 };
  const fast = { key: "fast", limit: 10 };
  b.take([slow, fast], t0);
  for (let i = 0; i < 9; i++) b.take([fast], t0);
  assert.equal(b.take([fast, slow], t0).want.key, "slow");

  // limit 0 = no limit
  for (let i = 0; i < 100; i++) assert.equal(b.take([{ key: "free", limit: 0 }], t0), null);

  // never more than maxKeys buckets
  for (let i = 0; i < 50; i++) b.take([{ key: `k${i}`, limit: 5 }], t0 + 120_000);
  assert.ok(b.size <= 3, `size ${b.size}`);
});

test("checkToolCall: account and address buckets, heavy tools count twice", () => {
  const b = new TokenBuckets(600_000);
  const who = { account: "alice", ip: "203.0.113.7" };
  assert.equal(checkToolCall(false, who, b), null);
  assert.equal(checkToolCall(false, who, b), null);
  const l = checkToolCall(false, who, b);
  assert.deepEqual({ scope: l.scope, heavy: l.heavy, limit: l.limit }, { scope: "account", heavy: false, limit: 2 });
  assert.match(toolLimitedText(l), /^Rate limit reached: this Hive account may make 2 tool calls per 600 seconds\. Try again in \d+ seconds\./);
  // same address, no account: the address bucket still has room
  assert.equal(checkToolCall(false, { account: null, ip: "203.0.113.7" }, b), null);
  // heavy: one per account
  const h = { account: "bob", ip: "203.0.113.8" };
  assert.equal(checkToolCall(true, h, b), null);
  const hl = checkToolCall(true, h, b);
  assert.deepEqual({ scope: hl.scope, heavy: hl.heavy }, { scope: "account", heavy: true });
  assert.match(toolLimitedText(hl), /heavier statistics and history tools/);
  // IPv6 addresses in one /56 share a bucket
  const v6 = (ip) => checkToolCall(true, { account: null, ip }, b);
  assert.equal(v6("2001:db8:1:100::1"), null);
  assert.equal(v6("2001:db8:1:1ff::2"), null);
  assert.equal(v6("2001:db8:1:100::3").scope, "address");
});

test("ip lists: addresses and ranges, IPv4-mapped IPv6, bad entries refused", () => {
  const l = ipList(["198.18.0.0/15", " 2001:db8:cf::/48 ", "192.0.2.7", ""]);
  for (const ip of ["198.18.0.1", "198.19.255.255", "::ffff:198.18.3.4", "2001:db8:cf::1", "2001:db8:cf:ffff::1", "192.0.2.7"]) assert.ok(inIpList(l, ip), ip);
  for (const ip of ["198.20.0.1", "192.0.2.8", "2001:db8:ce::1", "127.0.0.1", "not-an-ip", ""]) assert.ok(!inIpList(l, ip), ip);
  for (const bad of ["198.18.0.0/33", "2001:db8::/129", "example.com", "1.2.3.4/8/1", "1.2.3/24", "10.0.0.0/x"]) assert.throws(() => ipList([bad]), /not an IP address/, bad);
});

test("TRUST_PROXY: loopback by default, never everyone", () => {
  assert.equal(parseTrustProxy(undefined), "loopback");
  assert.equal(parseTrustProxy("loopback, 10.0.0.0/8"), "loopback, 10.0.0.0/8");
  assert.equal(parseTrustProxy("1"), 1);
  for (const off of ["", "false", "none"]) assert.equal(parseTrustProxy(off), false);
  for (const all of ["true", "*"]) assert.throws(() => parseTrustProxy(all), /any client/);
});

test("clientIp: CF-Connecting-IP only from a Cloudflare address", () => {
  const req = (ip, cf) => ({ ip, socket: { remoteAddress: "127.0.0.1" }, headers: cf === undefined ? {} : { "cf-connecting-ip": cf } });
  assert.equal(clientIp(req("198.18.0.9", "203.0.113.5")), "203.0.113.5", "from a Cloudflare edge");
  assert.equal(clientIp(req("::ffff:198.18.0.9", "2001:db8::5")), "2001:db8::5");
  assert.equal(clientIp(req("2001:db8:cf::9", " 203.0.113.6 ")), "203.0.113.6");
  assert.equal(clientIp(req("192.0.2.1", "203.0.113.5")), "192.0.2.1", "anyone else: the header is ignored");
  assert.equal(clientIp(req("198.18.0.9", "not an ip")), "198.18.0.9", "junk in the header is ignored");
  assert.equal(clientIp(req("192.0.2.1")), "192.0.2.1");
  assert.equal(clientIp(req(undefined)), "127.0.0.1", "no req.ip: the socket address");
});

// ---- through the server ----

async function mcp(path, { token, ip, cf } = {}, method, params) {
  const r = await fetch(BASE + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(ip ? { "x-forwarded-for": ip } : {}),
      ...(cf ? { "cf-connecting-ip": cf } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { status: r.status, body: r.status === 200 ? await r.json() : await r.text() };
}
const call = async (who, name, args = {}, path = "/mcp") => (await mcp(path, who, "tools/call", { name, arguments: args })).body.result;
const text = (res) => res.content.map((c) => c.text).join("\n");
// tools that answer from their input alone (no network)
const cheap = (who) => call(who, "get_video", {});
const heavy = (who) => call(who, "account_activity", { username: "Not-Valid!" });

const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const REDIRECT = "http://localhost:9999/cb";

async function loginAs(user) {
  const reg = await fetch(BASE + "/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "t", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }) });
  const { client_id } = await reg.json();
  const u = new URL(BASE + "/authorize");
  Object.entries({ client_id, redirect_uri: REDIRECT, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", resource: BASE + "/mcp" }).forEach(([k, v]) => u.searchParams.set(k, v));
  const r = await fetch(u, { redirect: "manual" });
  const req = new URL(BASE + r.headers.get("location")).searchParams.get("req");
  const { completeAuthRequest } = await import("../dist/auth/provider.js");
  const code = new URL(completeAuthRequest(req, user)).searchParams.get("code");
  const t = await fetch(BASE + "/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id, redirect_uri: REDIRECT }) });
  assert.equal(t.status, 200);
  return (await t.json()).access_token;
}

test("every heavy tool exists", async () => {
  const { HEAVY_TOOLS } = await import("../dist/tools.js");
  const names = new Set((await mcp("/mcp", {}, "tools/list", {})).body.result.tools.map((t) => t.name));
  for (const t of HEAVY_TOOLS) assert.ok(names.has(t), t);
});

test("server: per-account limit, then per-address limit, with a clear tool error", async () => {
  const token = await loginAs("alice");
  const who = { token, ip: "198.51.100.1" };
  for (let i = 0; i < 2; i++) assert.doesNotMatch(text(await cheap(who)), /Rate limit/);
  const limited = await cheap(who);
  assert.equal(limited.isError, true);
  assert.match(text(limited), /^Rate limit reached: this Hive account may make 2 tool calls/);
  // the refused call did not use the address bucket: 3 more calls fit (5 per address)
  const anon = { ip: "198.51.100.1" };
  for (let i = 0; i < 3; i++) assert.doesNotMatch(text(await cheap(anon)), /Rate limit/, `call ${i}`);
  const byAddress = await cheap(anon);
  assert.equal(byAddress.isError, true);
  assert.match(text(byAddress), /^Rate limit reached: this connection may make 5 tool calls/);
  // another address is not affected
  assert.doesNotMatch(text(await cheap({ ip: "198.51.100.2" })), /Rate limit/);
});

test("server: heavy tools have their own, smaller limits", async () => {
  const anon = { ip: "198.51.100.3" };
  for (let i = 0; i < 2; i++) assert.doesNotMatch(text(await heavy(anon)), /Rate limit/);
  assert.match(text(await heavy(anon)), /^Rate limit reached: this connection may make 2 calls of the heavier/);
  // normal tools still work from there
  assert.doesNotMatch(text(await cheap(anon)), /Rate limit/);

  const token = await loginAs("bob");
  const who = { token, ip: "198.51.100.4" };
  assert.doesNotMatch(text(await heavy(who)), /Rate limit/);
  assert.match(text(await heavy(who)), /^Rate limit reached: this Hive account may make 1 call of the heavier/);
});

test("server: a client that is not Cloudflare cannot pick its rate-limit key", async () => {
  // nginx (loopback, trusted) reports the peer 192.0.2.10 in X-Forwarded-For;
  // the peer sends a new CF-Connecting-IP each time: all share one bucket.
  for (let i = 0; i < 5; i++) assert.doesNotMatch(text(await cheap({ ip: "192.0.2.10", cf: `203.0.113.${i + 1}` })), /Rate limit/, `call ${i}`);
  assert.match(text(await cheap({ ip: "192.0.2.10", cf: "203.0.113.99" })), /^Rate limit reached: this connection/);
  // a forged X-Forwarded-For chain does not help either: the rightmost
  // untrusted hop (what nginx saw) counts
  assert.match(text(await cheap({ ip: "203.0.113.100, 192.0.2.10" })), /^Rate limit reached: this connection/);
});

test("server: behind a Cloudflare edge, each visitor has its own bucket", async () => {
  for (let i = 0; i < 7; i++) assert.doesNotMatch(text(await cheap({ ip: "198.18.0.1", cf: `203.0.113.${100 + i}` })), /Rate limit/, `visitor ${i}`);
  // one visitor through several edges is still one visitor
  for (let i = 0; i < 5; i++) assert.doesNotMatch(text(await cheap({ ip: `198.18.0.${10 + i}`, cf: "203.0.113.200" })), /Rate limit/);
  assert.match(text(await cheap({ ip: "198.18.0.20", cf: "203.0.113.200" })), /^Rate limit reached: this connection/);
});
