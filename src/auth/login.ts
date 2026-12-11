import express, { type Request, type Response } from "express";
import { limiter as makeLimiter } from "../ratelimit.js";
import { config } from "../config.js";
import { db, now, randomToken } from "../db.js";
import { getAccount, normalizeAccountName, verifyPostingSignature } from "../hive.js";
import { fetchJson } from "../http.js";
import { log } from "../log.js";
import { esc, page, pageCsp } from "../pages.js";
import { completeAuthRequest, loadAuthRequest } from "./provider.js";
import { isAllowedRedirectUri } from "./redirect.js";

// The Hive login page behind /oauth/authorize. The user proves control of an
// account by signing a one-time challenge with their posting key (Keychain or
// HiveAuth), or via HiveSigner OAuth when an app account is configured.

export const loginRouter = express.Router();

const limiter = makeLimiter(10 * 60_000, 40);

/** Where the user returns to, for the page text: the web host, or the app scheme with its host. */
function hostOf(u: string): string {
  try {
    const url = new URL(u);
    if (url.protocol === "https:" || url.protocol === "http:") return url.host;
    const scheme = url.protocol.slice(0, -1);
    return url.host ? `${scheme}://${url.host}` : scheme;
  } catch {
    return "?";
  }
}

loginRouter.get("/oauth/login", (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", pageCsp());
  const id = String(req.query.req || "");
  const ar = loadAuthRequest(id);
  if (!ar) {
    res.status(400).send(page("Sign-in expired", `<div class="card"><h1>This sign-in link expired</h1><p>Start the connection again from ChatGPT or Claude.</p></div>`));
    return;
  }
  if (!isAllowedRedirectUri(ar.redirectUri)) {
    res.status(400).send(page("Sign-in refused", `<div class="card"><h1>This sign-in cannot continue</h1><p>The app asked to return to an address that is not allowed.</p></div>`));
    return;
  }
  const hs = config.hivesignerApp
    ? `<button type="button" id="hs-btn">Sign in with HiveSigner</button>`
    : "";
  res.send(
    page(
      "Sign in with Hive",
      `<div class="card" id="login" data-req="${esc(id)}" data-has="${esc(config.hiveAuthServer)}">
  <div class="eyebrow"><span class="dot"></span>hive login</div>
  <h1>Sign in with Hive</h1>
  <p><b>${esc(ar.clientName)}</b> wants to use 3Speak as your Hive account.
  You will return to <b>${esc(hostOf(ar.redirectUri))}</b>.</p>
  <p class="muted">You sign a one-time login message with your posting key. This site never sees your keys and cannot move funds. Actions like transfers or votes are only ever prepared; you approve each one yourself in your wallet.</p>
  <label for="username">Hive username</label>
  <input id="username" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="yourname" maxlength="17">
  <button type="button" class="primary" id="kc-btn">Sign in with Hive Keychain</button>
  <button type="button" id="has-btn">Sign in with HiveAuth (phone, QR)</button>
  ${hs}
  <div id="has-box" class="hidden">
    <p class="muted">Scan with Hive Keychain Mobile or another HiveAuth wallet, or on this phone tap the button.</p>
    <div class="qr" id="has-qr"></div>
    <a class="btn" id="has-link" href="#">Open wallet app</a>
  </div>
  <div class="status" id="status" role="status"></div>
</div>`,
      "login.js",
    ),
  );
});

// Step 1: a one-time challenge bound to this auth request and username.
loginRouter.post("/oauth/challenge", limiter, express.json({ limit: "4kb" }), async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const ar = loadAuthRequest(String(req.body?.req || ""));
  if (!ar) return void res.status(400).json({ error: "This sign-in request expired. Start again from ChatGPT or Claude." });
  const username = normalizeAccountName(req.body?.username);
  if (!username) return void res.status(400).json({ error: "That is not a valid Hive username." });
  try {
    if (!(await getAccount(username))) return void res.status(404).json({ error: `@${username} does not exist on Hive.` });
  } catch {
    return void res.status(503).json({ error: "Could not reach the Hive network. Try again in a moment." });
  }
  const id = randomToken(18);
  const expires = now() + config.challengeTtl;
  const challenge = [
    `Sign in to ${new URL(config.publicUrl).host}`,
    `Account: @${username}`,
    `For: ${ar.clientName}`,
    `Nonce: ${randomToken(16)}`,
    `Expires: ${new Date(expires * 1000).toISOString()}`,
  ].join("\n");
  db.prepare("INSERT INTO challenges (id, auth_request_id, username, challenge, expires_at) VALUES (?, ?, ?, ?, ?)").run(
    id,
    String(req.body.req),
    username,
    challenge,
    expires,
  );
  res.json({ id, username, challenge });
});

// Step 2: the signed challenge. Single use; checked against current posting keys.
loginRouter.post("/oauth/verify", limiter, express.json({ limit: "4kb" }), async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const id = String(req.body?.id || "");
  const signature = String(req.body?.signature || "");
  const row = db.prepare("SELECT * FROM challenges WHERE id = ?").get(id) as any;
  if (!row || row.used || row.expires_at < now()) return void res.status(400).json({ error: "This login message expired. Try again." });
  // burn it before the (slow) chain lookup so it cannot be raced
  const burned = db.prepare("UPDATE challenges SET used = 1 WHERE id = ? AND used = 0").run(id);
  if (burned.changes !== 1) return void res.status(400).json({ error: "This login message was already used." });
  let ok = false;
  try {
    ok = /^[0-9a-f]{130}$/i.test(signature) && (await verifyPostingSignature(row.username, row.challenge, signature));
  } catch {
    return void res.status(503).json({ error: "Could not reach the Hive network to check the signature. Try again." });
  }
  if (!ok) {
    log.warn("login signature rejected", { username: row.username });
    return void res.status(401).json({ error: `That signature is not from a current posting key of @${row.username}.` });
  }
  try {
    res.json({ redirect: completeAuthRequest(row.auth_request_id, row.username) });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

// --- HiveSigner (optional) ----------------------------------------------------------

loginRouter.get("/oauth/hivesigner/start", (req: Request, res: Response) => {
  const id = String(req.query.req || "");
  if (!config.hivesignerApp || !loadAuthRequest(id)) return void res.status(400).send("expired");
  const u = new URL("https://hivesigner.com/oauth2/authorize");
  u.searchParams.set("client_id", config.hivesignerApp);
  u.searchParams.set("redirect_uri", `${config.publicUrl}/oauth/hivesigner/callback`);
  u.searchParams.set("scope", "login");
  u.searchParams.set("state", id);
  res.redirect(302, u.toString());
});

loginRouter.get("/oauth/hivesigner/callback", limiter, async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const id = String(req.query.state || "");
  const token = String(req.query.access_token || "");
  const fail = (msg: string) => res.status(400).send(page("Sign-in failed", `<div class="card"><h1>Sign-in failed</h1><p>${esc(msg)}</p></div>`));
  if (!config.hivesignerApp || !loadAuthRequest(id) || !token) return void fail("This sign-in request expired. Start again from ChatGPT or Claude.");
  try {
    // The token must be one HiveSigner issued for OUR app, not one replayed from another app.
    const payload = JSON.parse(Buffer.from(token.split(".")[1] || "", "base64url").toString() || "{}");
    if (payload.proxy !== config.hivesignerApp) return void fail("HiveSigner returned a token for a different app.");
    const me = await fetchJson<any>("https://hivesigner.com/api/me", { method: "POST", headers: { authorization: token } });
    const username = normalizeAccountName(me?.user || me?.account?.name);
    if (!username) return void fail("HiveSigner did not confirm an account.");
    res.redirect(302, completeAuthRequest(id, username));
  } catch (e) {
    log.warn("hivesigner login failed", { err: String((e as Error).message) });
    fail("HiveSigner could not confirm the sign-in. Try again or use Keychain / HiveAuth.");
  }
});
