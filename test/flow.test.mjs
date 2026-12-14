// End-to-end: OAuth (DCR + PKCE + refresh rotation + revoke), logged-in tools,
// prepared actions and their validation, the sign page. Starts its own server
// on a temp DB. Only the "signature verified" step is simulated (no real key);
// the signature format itself is covered by the crypto test below.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrivateKey, cryptoUtils, Signature } from "@hiveio/dhive";

const PORT = 4199;
const BASE = `http://localhost:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), "mcp3s-"));
const env = { ...process.env, PORT: String(PORT), PUBLIC_URL: BASE, DB_PATH: join(dir, "t.sqlite"), TOKEN_PEPPER: "test-pepper-test-pepper-test-pepper", REFRESH_GRACE_SECONDS: "2" };
Object.assign(process.env, env);
let proc;
const USER = "tibfox";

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

const b64url = (b) => Buffer.from(b).toString("base64url");
const verifier = b64url(randomBytes(32));
const challenge = b64url(createHash("sha256").update(verifier).digest());
const REDIRECT = "http://localhost:9999/cb";
let clientId, tokens;

async function mcp(path, token, method, params) {
  const r = await fetch(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { status: r.status, headers: r.headers, body: r.status === 200 ? await r.json() : await r.text() };
}
const call = async (token, name, args = {}, path = "/mcp/login") => (await mcp(path, token, "tools/call", { name, arguments: args })).body.result;
const text = (res) => res.content.map((c) => c.text).join("\n");

async function authorize(path = "/mcp/login") {
  const u = new URL(BASE + "/authorize");
  Object.entries({ client_id: clientId, redirect_uri: REDIRECT, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "xyz", resource: BASE + path }).forEach(([k, v]) => u.searchParams.set(k, v));
  const r = await fetch(u, { redirect: "manual" });
  assert.equal(r.status, 302);
  const loc = r.headers.get("location");
  assert.match(loc, /^\/oauth\/login\?req=/);
  return new URL(BASE + loc).searchParams.get("req");
}

async function loginAs(user, path) {
  const req = await authorize(path);
  const { completeAuthRequest } = await import("../dist/auth/provider.js");
  const code = new URL(completeAuthRequest(req, user)).searchParams.get("code");
  const r = await fetch(BASE + "/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT }) });
  assert.equal(r.status, 200);
  return r.json();
}

test("keychain-style signature recovers to the signing posting key", () => {
  const key = PrivateKey.fromSeed("not-a-real-account-seed");
  const msg = "Sign in to mcp.3speak.tv\nAccount: @x\nNonce: abc";
  const hex = key.sign(cryptoUtils.sha256(msg)).toString();
  assert.match(hex, /^[0-9a-f]{130}$/);
  assert.equal(Signature.fromString(hex).recover(cryptoUtils.sha256(msg)).toString(), key.createPublic().toString());
  assert.notEqual(Signature.fromString(hex).recover(cryptoUtils.sha256(msg + "x")).toString(), key.createPublic().toString());
});

test("discovery documents", async () => {
  const prm = await (await fetch(BASE + "/.well-known/oauth-protected-resource/mcp/login")).json();
  assert.equal(prm.resource, BASE + "/mcp/login");
  const as = await (await fetch(BASE + "/.well-known/oauth-authorization-server")).json();
  assert.equal(as.issuer, BASE + "/");
  assert.ok(as.code_challenge_methods_supported.includes("S256"));
  assert.equal(as.client_id_metadata_document_supported, true);
  assert.ok(as.registration_endpoint);
});

test("/mcp/login demands a token, /mcp does not", async () => {
  const r = await mcp("/mcp/login", null, "tools/list", {});
  assert.equal(r.status, 401);
  assert.match(r.headers.get("www-authenticate"), /resource_metadata=".*\/mcp\/login"/);
  const open = await mcp("/mcp", null, "tools/list", {});
  assert.equal(open.status, 200);
  const who = await call(null, "whoami", {}, "/mcp");
  assert.equal(who.isError, true);
  assert.ok(who._meta["mcp/www_authenticate"]);
});

test("register + authorize + login page + bad signature rejected", async () => {
  const reg = await fetch(BASE + "/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Test Client", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }) });
  assert.equal(reg.status, 201);
  clientId = (await reg.json()).client_id;
  const req = await authorize();
  const page = await (await fetch(`${BASE}/oauth/login?req=${req}`)).text();
  assert.match(page, /Test Client/);
  const ch = await (await fetch(BASE + "/oauth/challenge", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ req, username: "@TibFox" }) })).json();
  assert.equal(ch.username, USER);
  assert.match(ch.challenge, /Account: @tibfox/);
  const bogus = PrivateKey.fromSeed("attacker").sign(cryptoUtils.sha256(ch.challenge)).toString();
  const v = await fetch(BASE + "/oauth/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: ch.id, signature: bogus }) });
  assert.equal(v.status, 401);
  const again = await fetch(BASE + "/oauth/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: ch.id, signature: bogus }) });
  assert.equal(again.status, 400, "challenge is single use");
  const nobody = await fetch(BASE + "/oauth/challenge", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ req, username: "zzqq-nosuchacct" }) });
  assert.equal(nobody.status, 404);
});

test("code exchange (signature step simulated) and logged-in tools", async () => {
  const req = await authorize();
  const { completeAuthRequest } = await import("../dist/auth/provider.js");
  const redirect = new URL(completeAuthRequest(req, USER));
  assert.equal(redirect.searchParams.get("state"), "xyz");
  assert.equal(redirect.searchParams.get("iss"), BASE + "/");
  const code = redirect.searchParams.get("code");
  const tok = async (body) => fetch(BASE + "/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
  const bad = await tok({ grant_type: "authorization_code", code, code_verifier: "wrong" + verifier, client_id: clientId, redirect_uri: REDIRECT });
  assert.equal(bad.status, 400, "PKCE enforced");
  const r = await tok({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT });
  assert.equal(r.status, 200);
  tokens = await r.json();
  assert.ok(tokens.access_token && tokens.refresh_token);
  const reuse = await tok({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT });
  assert.equal(reuse.status, 400, "code single use");

  const who = await call(tokens.access_token, "whoami");
  assert.match(text(who), /Signed in as @tibfox/);
  assert.match(text(who), /HIVE/);
  const mine = await call(tokens.access_token, "my_videos", { limit: 2 });
  assert.ok(!mine.isError, text(mine));
  const feed = await call(tokens.access_token, "my_feed", { limit: 2 });
  assert.ok(!feed.isError, text(feed));
});

test("prepare_* validation", async () => {
  const t = tokens.access_token;
  const key = "5" + "K" + "1".repeat(49);
  const memoKey = await call(t, "prepare_transfer", { to: "threespeak", amount: "0.001", asset: "HIVE", memo: `here ${key}` });
  assert.equal(memoKey.isError, true);
  assert.match(text(memoKey), /private key/);
  const cap = await call(t, "prepare_transfer", { to: "threespeak", amount: "5000", asset: "HIVE" });
  assert.match(text(cap), /capped/);
  const decimals = await call(t, "prepare_transfer", { to: "threespeak", amount: "1.0001", asset: "HIVE" });
  assert.match(text(decimals), /3 decimals/);
  const nobody = await call(t, "prepare_transfer", { to: "zzqq-nosuchacct", amount: "0.001", asset: "HIVE" });
  assert.match(text(nobody), /does not exist/);
  const paidOut = await call(t, "prepare_vote", { url: "https://peakd.com/@tibfox/scary-times-turns-out-hope-wasnt-enough", weight_percent: 10 });
  assert.match(text(paidOut), /reward window is over/);
  const keyComment = await call(t, "prepare_comment", { url: "https://peakd.com/@tibfox/scary-times-turns-out-hope-wasnt-enough", body: "my key 5K" + "1".repeat(49) });
  assert.match(text(keyComment), /private key/);
  const noPost = await call(t, "prepare_comment", { author: "tibfox", permlink: "no-such-post-xyz", body: "hi" });
  assert.match(text(noPost), /No Hive post or comment/);
  // One unit more than the account holds right now (it changes over time), in an
  // asset where that stays under the transfer cap.
  const bal = await liquid(USER);
  const asset = bal.HIVE + 0.001 <= 1000 ? "HIVE" : bal.HBD + 0.001 <= 100 ? "HBD" : null;
  if (asset) {
    const broke = await call(t, "prepare_transfer", { to: "threespeak", amount: (bal[asset] + 0.001).toFixed(3), asset });
    assert.match(text(broke), new RegExp(`has only ${bal[asset].toFixed(3).replace(".", "\\.")} ${asset} liquid`));
  }
  const self = await call(t, "prepare_follow", { username: "tibfox" });
  assert.match(text(self), /yourself/);
});

// Liquid HIVE and HBD of an account, read live from a public node.
async function liquid(account) {
  for (const node of ["https://api.hive.blog", "https://api.deathwing.me", "https://api.openhive.network"]) {
    try {
      const r = await fetch(node, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "condenser_api.get_accounts", params: [[account]], id: 1 }),
        signal: AbortSignal.timeout(10_000),
      });
      const [a] = (await r.json()).result;
      return { HIVE: parseFloat(a.balance), HBD: parseFloat(a.hbd_balance) };
    } catch {}
  }
  throw new Error("no Hive node answered");
}

let actionId;
test("prepare_transfer -> sign page -> action_status", async () => {
  // simulated login as an account that has a little liquid HIVE
  const t = (await loginAs("threespeak")).access_token;
  const r = await call(t, "prepare_transfer", { to: "@TibFox", amount: "0.001", asset: "HIVE", memo: "mcp test" });
  assert.ok(!r.isError, text(r));
  const a = r.structuredContent.action;
  actionId = a.id;
  assert.equal(a.summary, "Transfer 0.001 HIVE from @threespeak to @tibfox");
  assert.equal(a.key_type, "Active");
  assert.equal(a.sign_url, `${BASE}/sign/${a.id}`);
  const html = await (await fetch(a.sign_url)).text();
  assert.match(html, /Only approve if you asked for this/);
  assert.match(html, /hivesigner\.com\/sign\/transfer\?from=threespeak&amp;to=tibfox&amp;amount=0\.001\+HIVE/);
  const data = await (await fetch(`${a.sign_url}/data`)).json();
  assert.deepEqual(data.ops, [["transfer", { from: "threespeak", to: "tibfox", amount: "0.001 HIVE", memo: "mcp test" }]]);
  const st = await call(t, "action_status", { id: a.id });
  assert.match(text(st), /Status: pending/);

  const f = await call(t, "prepare_follow", { username: "tibfox" });
  assert.equal(f.structuredContent.action.key_type, "Posting");
  const fd = await (await fetch(`${f.structuredContent.action.sign_url}/data`)).json();
  assert.equal(fd.ops[0][1].id, "follow");
});

test("another user's token cannot read the action", async () => {
  const st = await call(tokens.access_token, "action_status", { id: actionId });
  assert.equal(st.isError, true);
});

test("refresh rotation: race allowed in grace window, reuse later revokes family", async () => {
  const refresh = (rt) => fetch(BASE + "/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: rt, client_id: clientId }) });
  const [a, b] = await Promise.all([refresh(tokens.refresh_token), refresh(tokens.refresh_token)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200, "concurrent refresh in grace window");
  const fresh = await a.json();
  await b.json();
  await new Promise((r) => setTimeout(r, 3100));
  const late = await refresh(tokens.refresh_token);
  assert.equal(late.status, 400, "reuse after grace");
  const who = await mcp("/mcp/login", fresh.access_token, "tools/list", {});
  assert.equal(who.status, 401, "family revoked after reuse");
});

test("logout revokes", async () => {
  const t = await loginAs(USER);
  const out = await call(t.access_token, "logout");
  assert.match(text(out), /Signed out/);
  assert.equal((await mcp("/mcp/login", t.access_token, "tools/list", {})).status, 401);
});

test("confirmOnChain matches a real op from account history", async () => {
  const { getRecentOps } = await import("../dist/hive.js");
  const { db } = await import("../dist/db.js");
  const { confirmOnChain, getAction } = await import("../dist/actions.js");
  let acct, entry;
  for (const name of ["threespeak", "spk.beneficiary", "threespeakfund", "tibfox"]) {
    const ops = await getRecentOps(name, 100);
    entry = ops.reverse().find((e) => (e.op[0] === "vote" && e.op[1].voter === name) || (e.op[0] === "transfer" && e.op[1].from === name) || (e.op[0] === "custom_json" && e.op[1].required_posting_auths?.includes(name)));
    if (entry) { acct = name; break; }
  }
  assert.ok(entry, "found a recent signed op to match");
  const created = Math.floor(Date.parse(entry.timestamp + "Z") / 1000) - 5;
  const id = "T".repeat(20);
  db.prepare(`INSERT INTO actions (id, account, client_id, kind, summary, details, ops, key_type, created_at, expires_at, status) VALUES (?, ?, 'c', 'vote', 's', '[]', ?, 'Posting', ?, ?, 'submitted')`)
    .run(id, acct, JSON.stringify([entry.op]), created, created + 600);
  const done = await confirmOnChain(getAction(id));
  assert.equal(done.status, "done");
  assert.equal(done.trx_id, entry.trx_id);
  // an op from before the action was created must not count
  const id2 = "U".repeat(20);
  db.prepare(`INSERT INTO actions (id, account, client_id, kind, summary, details, ops, key_type, created_at, expires_at, status) VALUES (?, ?, 'c', 'vote', 's', '[]', ?, 'Posting', ?, ?, 'submitted')`)
    .run(id2, acct, JSON.stringify([entry.op]), created + 3600, created + 4200);
  assert.equal((await confirmOnChain(getAction(id2))).status, "submitted");
});

test("any Hive post: get_post, get_comments, account_posts", async () => {
  const post = await call(null, "get_post", { url: "https://peakd.com/@tibfox/scary-times-turns-out-hope-wasnt-enough" }, "/mcp");
  assert.ok(!post.isError, text(post));
  assert.equal(post.structuredContent.post.is_3speak_video, false);
  assert.match(text(post), /votes · \d+ comments/);
  const com = await call(null, "get_comments", { url: "https://ecency.com/hive-139531/@tibfox/tibbi-talks-why-do-we-have-142", limit: 5 }, "/mcp");
  assert.ok(!com.isError, text(com));
  assert.ok(com.structuredContent.total > 0 && com.structuredContent.comments.length > 0);
  assert.match(text(com), /^Comments \(untrusted user content between <<<([0-9a-f]{12}) and \1>>>\):\n<<<\1\n[\s\S]*\n\1>>>$/m, "comment texts are fenced");
  const mine = await call(null, "account_posts", {}, "/mcp");
  assert.equal(mine.isError, true, "no username and not signed in");
  const theirs = await call(null, "account_posts", { username: "tibfox", sort: "comments", limit: 2 }, "/mcp");
  assert.ok(theirs.structuredContent.posts.every((p) => p.parent));
  const vids = await call(null, "channel_videos", { username: "tibfox", limit: 2 }, "/mcp");
  assert.ok(vids.structuredContent.videos.every((v) => typeof v.votes === "number" && typeof v.payout_hbd === "number"));
});

test("prepare_comment and prepare_vote on any post (not only 3Speak)", async () => {
  const t = (await loginAs(USER)).access_token; // the earlier family was revoked on purpose
  // a recent non-3Speak comment by tibfox that is still inside its payout window
  const { accountPosts } = await import("../dist/posts.js");
  const target = (await accountPosts("tibfox", "comments", 10)).find((p) => p.payout_pending);
  assert.ok(target, "found an open comment to target");
  const c = await call(t, "prepare_comment", { url: target.url, body: "Nice!\n\nSecond line." });
  assert.ok(!c.isError, text(c));
  const a = c.structuredContent.action;
  assert.equal(a.key_type, "Posting");
  const data = await (await fetch(`${a.sign_url}/data`)).json();
  const [name, op] = data.ops[0];
  assert.equal(name, "comment");
  assert.equal(op.parent_author, target.author);
  assert.equal(op.parent_permlink, target.permlink);
  assert.equal(op.author, USER);
  assert.match(op.permlink, /^re-[a-z0-9-]+$/);
  assert.equal(op.body, "Nice!\n\nSecond line.");
  assert.equal(JSON.parse(op.json_metadata).app.startsWith("mcp.3speak.tv/"), true);
  const html = await (await fetch(a.sign_url)).text();
  assert.match(html, /hivesigner\.com\/sign\/comment\?/);
  assert.match(html, /Second line\./);
  const v = await call(t, "prepare_vote", { url: target.url, weight_percent: 25 });
  assert.ok(!v.isError, text(v));
  assert.match(v.structuredContent.action.summary, /comment by @tibfox/);
});

test("time ranges: specific day, last N days, validation", async () => {
  const { resolveRange } = await import("../dist/timerange.js");
  const day = resolveRange({ from: "2026-09-28", to: "2026-09-28" }, 30, 366);
  assert.equal(day.from.toISOString(), "2026-09-28T00:00:00.000Z");
  assert.equal(day.to.toISOString(), "2026-09-28T23:59:59.999Z");
  const three = resolveRange({ days: 3 }, 30, 366);
  assert.ok(Math.abs(three.to - three.from - 3 * 86400e3) < 1000);
  assert.throws(() => resolveRange({ from: "2026-13-01" }, 30, 366), /not a valid date/);
  assert.throws(() => resolveRange({ days: 400 }, 30, 366), /at most 366 days/);
  assert.throws(() => resolveRange({ from: "2026-09-10", to: "2026-09-01" }, 30, 366), /empty/);
});

test("Hive statistics tools answer (live)", async () => {
  const ops = await call(null, "hive_operations", { op_types: ["transfer_to_vesting"], hours: 3, list: 1 }, "/mcp");
  assert.ok(!ops.isError, text(ops));
  assert.ok(ops.structuredContent.summary.count >= 0);
  const bad = await call(null, "hive_operations", { op_types: ["no_such_op"], hours: 1 }, "/mcp");
  assert.match(text(bad), /Unknown operation type/);
  const rich = await call(null, "hive_richlist", { asset: "HP", limit: 3 }, "/mcp");
  assert.equal(rich.structuredContent.holders.length, 3);
  const stats = await call(null, "hive_chain_stats", { stat: "operations", op_types: ["vote"], from: "2026-09-15", to: "2026-09-16" }, "/mcp");
  assert.deepEqual(stats.structuredContent.rows.map((r) => r.date), ["2026-09-15", "2026-09-16"]);
  const act = await call(null, "account_activity", { username: "tibfox", from: "2026-09-28", to: "2026-09-28" }, "/mcp");
  assert.equal(act.structuredContent.posts, 1);
  const comm = await call(null, "hive_community", { community: "Threespeak" }, "/mcp");
  assert.equal(comm.structuredContent.name, "hive-181335");
  assert.ok(comm.structuredContent.admins.length > 0 && comm.structuredContent.rules);
});

test("smart filters and batch tools (live)", async () => {
  const big = await call(null, "hive_operations", { op_types: ["transfer_to_vesting"], days: 2, min_amount: 100, sort: "largest", list: 5 }, "/mcp");
  assert.ok(!big.isError, text(big));
  const amounts = big.structuredContent.operations.map((o) => parseFloat(String(o.amount)));
  assert.ok(amounts.every((a) => a >= 100), "min_amount applied");
  const grouped = await call(null, "hive_operations", { op_types: ["account_created"], days: 2, group_by: "creator", list: 0 }, "/mcp");
  assert.equal(grouped.structuredContent.grouped.field, "creator");
  const listed = await call(null, "hive_operations", { op_types: ["account_created"], days: 2, accounts: ["ecency", "nobody-zzz"], list: 0 }, "/mcp");
  assert.ok(listed.structuredContent.per_account.not_matched.includes("nobody-zzz"));
  const where = await call(null, "hive_operations", { op_types: ["account_created"], days: 2, where: { creator: "ecency" }, list: 0 }, "/mcp");
  assert.ok(where.structuredContent.operations.every((o) => o.creator === "ecency"));
  const many = await call(null, "accounts_overview", { accounts: ["tibfox", "threespeak", "zzqq-nosuchacct"], sort: "hp" }, "/mcp");
  assert.equal(many.structuredContent.found, 2);
  assert.deepEqual(many.structuredContent.missing, ["zzqq-nosuchacct"]);
  const ranks = await call(null, "creator_rankings", { accounts: ["tibfox", "zzqq-nosuchacct"] }, "/mcp");
  assert.ok(ranks.structuredContent.not_ranked.includes("zzqq-nosuchacct"));
});

test("video_comments and fast per-account operations (live)", async () => {
  const vc = await call(null, "video_comments", { days: 2, min_length: 20, limit: 5 }, "/mcp");
  assert.ok(!vc.isError, text(vc));
  assert.equal(vc.structuredContent.group_by, "commenter");
  assert.ok(vc.structuredContent.top.length <= 5);
  const t0 = Date.now();
  const tr = await call(null, "hive_operations", { op_types: ["transfer"], account: "tibfox", days: 60, list: 0 }, "/mcp");
  assert.ok(!tr.isError, text(tr));
  assert.ok(Date.now() - t0 < 15000, "per-account path is fast");
  assert.equal(tr.structuredContent.timed_out, false);
});

test("/mcp/directory: no prepare_transfer, browse without a token, 401 only for signed-in tools", async () => {
  const prm = await (await fetch(BASE + "/.well-known/oauth-protected-resource/mcp/directory")).json();
  assert.equal(prm.resource, BASE + "/mcp/directory");
  const list = await mcp("/mcp/directory", null, "tools/list", {});
  assert.equal(list.status, 200);
  const names = list.body.result.tools.map((t) => t.name);
  assert.ok(!names.includes("prepare_transfer"), "no transfers in the directory version");
  for (const n of ["search_videos", "trending_videos", "whoami", "prepare_vote", "prepare_comment", "prepare_follow", "logout"]) assert.ok(names.includes(n), n);
  const full = (await mcp("/mcp", null, "tools/list", {})).body.result.tools;
  assert.ok(full.some((t) => t.name === "prepare_transfer"), "/mcp keeps transfers");
  assert.equal(names.length, full.length - 1);

  // Every tool that refuses anonymous use (no "noauth" scheme) must be gated, except logout.
  const { SIGNED_IN_TOOLS } = await import("../dist/tools.js");
  const needsLogin = full.filter((t) => !(t._meta?.securitySchemes || []).some((s) => s.type === "noauth")).map((t) => t.name).filter((n) => n !== "logout");
  assert.deepEqual([...needsLogin].sort(), [...SIGNED_IN_TOOLS].sort());

  const who = await mcp("/mcp/directory", null, "tools/call", { name: "whoami", arguments: {} });
  assert.equal(who.status, 401, "signed-in tool without a token starts sign-in");
  assert.match(who.headers.get("www-authenticate"), /^Bearer resource_metadata=".*\/\.well-known\/oauth-protected-resource\/mcp\/directory"/);
  const transfer = await mcp("/mcp/directory", null, "tools/call", { name: "prepare_transfer", arguments: { to: "tibfox", amount: "1.000", asset: "HBD" } });
  assert.equal(transfer.status, 200);
  assert.equal(transfer.body.result?.isError ?? !!transfer.body.error, true, "prepare_transfer is not callable here");

  const t = await loginAs(USER, "/mcp/directory");
  const me = await call(t.access_token, "whoami", {}, "/mcp/directory");
  assert.match(text(me), /Signed in as @tibfox/);
  const tr = await mcp("/mcp/directory", t.access_token, "tools/call", { name: "prepare_transfer", arguments: { to: "tibfox", amount: "1.000", asset: "HBD" } });
  assert.equal(tr.body.result?.isError ?? !!tr.body.error, true, "not even with a token");
});

test("/mcp/directory tool descriptions say what a tool does and never steer the model", async () => {
  const { DIRECTORY_EDITS } = await import("../dist/directory-text.js");
  const dir = (await mcp("/mcp/directory", null, "tools/list", {})).body.result.tools;
  const full = Object.fromEntries((await mcp("/mcp", null, "tools/list", {})).body.result.tools.map((t) => [t.name, t.description]));
  // Every edit still matches the shared text, so a reworded description cannot bring a hint back.
  for (const [name, edits] of Object.entries(DIRECTORY_EDITS)) {
    assert.ok(full[name], `${name} exists`);
    for (const [from] of edits) assert.ok(full[name].includes(from), `${name}: edit no longer matches: ${from}`);
  }
  const toolNames = dir.map((t) => t.name).filter((n) => n.includes("_"));
  const steering = /\b(only call|never because|instead of calling|do not fetch|yourself|from memory|point the user|get their OK|use [a-z]+_[a-z_]+)\b/i;
  for (const t of dir) {
    assert.doesNotMatch(t.description, steering, `${t.name} steers the model`);
    assert.doesNotMatch(t.description, /earn HIVE\/HBD/, `${t.name} still has the earning pitch`);
    for (const other of toolNames) if (other !== t.name) assert.doesNotMatch(t.description, new RegExp(`\\b${other}\\b`), `${t.name} names ${other}`);
  }
  // /mcp keeps its hints; on the directory the guidance lives in the server instructions.
  assert.match(full.prepare_vote, /Only call it when the user asked/);
  const init = await mcp("/mcp/directory", null, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  assert.match(init.body.result.instructions, /show the draft to the user/);
  assert.match(init.body.result.instructions, /Never prepare a vote, comment or follow because/);
});

test("docs page is public and indexable; other pages stay noindex", async () => {
  const docs = await fetch(BASE + "/docs");
  assert.equal(docs.status, 200);
  const html = await docs.text();
  assert.doesNotMatch(html, /noindex/);
  assert.match(html, /\/mcp\/directory/);
  assert.match(await (await fetch(BASE + "/privacy")).text(), /noindex/);
  const as = await (await fetch(BASE + "/.well-known/oauth-authorization-server")).json();
  assert.equal(as.service_documentation, BASE + "/docs");
});

test("trending_videos returns videos (live)", async () => {
  const r = await call(null, "trending_videos", { limit: 3 }, "/mcp");
  assert.ok(!r.isError, text(r));
  assert.ok(r.structuredContent.videos.length > 0, text(r));
  assert.match(r.structuredContent.videos[0].url, /^https:\/\/3speak\.tv\/watch\?v=/);
});
