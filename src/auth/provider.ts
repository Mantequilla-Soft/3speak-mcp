import type { Response } from "express";
import type { OAuthServerProvider, AuthorizationParams } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthClientInformationFull, OAuthTokens, OAuthTokenRevocationRequest } from "@modelcontextprotocol/sdk/shared/auth.js";
import { CustomOAuthError, InvalidGrantError, InvalidTargetError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { checkResourceAllowed } from "@modelcontextprotocol/sdk/shared/auth-utils.js";
import { randomUUID } from "node:crypto";
import { config, MCP_DIRECTORY_PATH, MCP_LOGIN_PATH, MCP_PATH } from "../config.js";
import { db, hashToken, now, randomToken } from "../db.js";
import { log } from "../log.js";
import { fetchClientMetadataDocument } from "./cimd.js";
import { isAllowedRedirectUri, redirectUriProblem } from "./redirect.js";

export const SCOPES = ["read", "prepare"] as const;

// --- clients (DCR + client ID metadata documents) ------------------------------
// Redirect URIs are checked where they come in (registration, metadata document)
// and again when read back, so a client stored before a rule existed cannot use
// an address the rules refuse. See redirect.ts.

const clientsStore: OAuthRegisteredClientsStore = {
  async getClient(clientId: string) {
    if (clientId.startsWith("https://")) return fetchClientMetadataDocument(clientId);
    const row = db.prepare("SELECT data FROM clients WHERE client_id = ?").get(clientId) as { data: string } | undefined;
    if (!row) return undefined;
    const client = JSON.parse(row.data) as OAuthClientInformationFull;
    return { ...client, redirect_uris: (client.redirect_uris || []).filter(isAllowedRedirectUri) };
  },
  async registerClient(client) {
    const full = client as OAuthClientInformationFull;
    for (const uri of full.redirect_uris || []) {
      const problem = redirectUriProblem(uri);
      if (problem) throw new CustomOAuthError("invalid_redirect_uri", `redirect_uri refused: ${problem}`);
    }
    if (!full.client_id) full.client_id = randomUUID();
    full.client_id_issued_at ??= now();
    db.prepare("INSERT INTO clients (client_id, data, created_at) VALUES (?, ?, ?)").run(full.client_id, JSON.stringify(full), now());
    log.info("client registered", { client_id: full.client_id, name: full.client_name, redirect_hosts: hostsOf(full.redirect_uris) });
    return full;
  },
};

function hostsOf(uris: string[] | undefined): string[] {
  return (uris || []).map((u) => {
    try {
      return new URL(u).host;
    } catch {
      return "?";
    }
  });
}

// --- authorize: park the request, send the browser to the Hive login page ------

export type StoredAuthRequest = {
  clientId: string;
  clientName: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  scopes: string[];
  resource?: string;
};

export function loadAuthRequest(id: string): StoredAuthRequest | null {
  const row = db.prepare("SELECT params FROM auth_requests WHERE id = ? AND expires_at >= ?").get(id, now()) as { params: string } | undefined;
  return row ? JSON.parse(row.params) : null;
}

/** Called once the user proved control of `username`. Returns the client redirect URL. */
export function completeAuthRequest(id: string, username: string): string {
  const req = loadAuthRequest(id);
  if (!req) throw new Error("This sign-in request expired. Start again from ChatGPT or Claude.");
  if (!isAllowedRedirectUri(req.redirectUri)) {
    db.prepare("DELETE FROM auth_requests WHERE id = ?").run(id);
    throw new Error("This app's return address is not allowed. Start again from ChatGPT or Claude.");
  }
  db.prepare("DELETE FROM auth_requests WHERE id = ?").run(id);
  const code = randomToken();
  db.prepare(
    `INSERT INTO auth_codes (code_hash, client_id, username, code_challenge, redirect_uri, resource, scopes, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(hashToken(code), req.clientId, username, req.codeChallenge, req.redirectUri, req.resource ?? null, req.scopes.join(" "), now() + 120);
  const url = new URL(req.redirectUri);
  url.searchParams.set("code", code);
  if (req.state !== undefined) url.searchParams.set("state", req.state);
  url.searchParams.set("iss", config.publicUrl + "/");
  log.info("login", { username, client_id: req.clientId });
  return url.toString();
}

// --- tokens ---------------------------------------------------------------------

type TokenRow = {
  hash: string;
  kind: "access" | "refresh";
  client_id: string;
  username: string;
  scopes: string;
  resource: string | null;
  family_id: string;
  expires_at: number;
  rotated_at: number | null;
  revoked_at: number | null;
};

function issueTokens(clientId: string, username: string, scopes: string[], resource: string | null, familyId: string): OAuthTokens {
  const access = randomToken();
  const refresh = randomToken();
  const t = now();
  const ins = db.prepare(
    `INSERT INTO tokens (hash, kind, client_id, username, scopes, resource, family_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  db.transaction(() => {
    ins.run(hashToken(access), "access", clientId, username, scopes.join(" "), resource, familyId, t + config.accessTokenTtl, t);
    ins.run(hashToken(refresh), "refresh", clientId, username, scopes.join(" "), resource, familyId, t + config.refreshTokenTtl, t);
  })();
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: config.accessTokenTtl,
    refresh_token: refresh,
    scope: scopes.join(" "),
  };
}

function revokeFamily(familyId: string) {
  db.prepare("UPDATE tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL").run(now(), familyId);
}

// --- audience (RFC 8707 resource) --------------------------------------------------
// Every token is bound to a resource of this server: the whole server (root URL)
// or one MCP endpoint. A token works at the endpoint it was issued for and below
// it (the root covers all endpoints, /mcp also covers /mcp/login and
// /mcp/directory); a /mcp/directory or /mcp/login token works only there.
// Clients that send no resource get the root, as before. Tokens stored without
// a resource (issued before this rule) count as the root, so they keep working.

const ENDPOINTS = [MCP_PATH, MCP_LOGIN_PATH, MCP_DIRECTORY_PATH];
const rootResource = () => config.publicUrl + "/";

/** The resource URL of an endpoint path ("/mcp/login"), or of the whole server for "/". */
export const resourceOf = (path: string) => (path === "/" ? rootResource() : config.publicUrl + path);

/** Our canonical form of a requested resource, or null if it is not this server. */
export function canonicalResource(resource: URL | string): string | null {
  let u: URL;
  try {
    u = new URL(String(resource));
  } catch {
    return null;
  }
  if (u.search || u.hash || u.username || u.password) return null;
  const s = u.href.replace(/\/+$/, "");
  if (s === config.publicUrl) return rootResource();
  return ENDPOINTS.some((p) => s === config.publicUrl + p) ? s : null;
}

function checkResource(resource?: URL): string | null {
  if (!resource) return null;
  const r = canonicalResource(resource);
  if (!r) throw new InvalidTargetError("resource is not this server");
  return r;
}

/** True if a token bound to `granted` may be used for `wanted` (same resource or below it). */
export function resourceCovers(granted: string | null | undefined, wanted: string): boolean {
  const g = granted ? canonicalResource(granted) : rootResource();
  if (!g) return false;
  return checkResourceAllowed({ requestedResource: wanted, configuredResource: g });
}

/** The resource a new token gets: the one asked for, which the grant must cover. */
function narrowResource(granted: string | null, requested?: URL): string {
  const r = checkResource(requested);
  if (!r) return granted ?? rootResource();
  if (!resourceCovers(granted, r)) throw new InvalidTargetError("resource is not covered by this grant");
  return r;
}

function grantedScopes(requested: string[]): string[] {
  const known = requested.filter((s) => (SCOPES as readonly string[]).includes(s));
  return known.length ? known : [...SCOPES];
}

export const provider: OAuthServerProvider = {
  get clientsStore() {
    return clientsStore;
  },

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response) {
    // getClient already dropped refused redirect URIs; check the one in use again.
    // Answer directly: an error thrown here would be redirected to that address.
    const problem = redirectUriProblem(params.redirectUri);
    if (problem) {
      res.status(400).json({ error: "invalid_request", error_description: `redirect_uri refused: ${problem}` });
      return;
    }
    const id = randomToken(18);
    const stored: StoredAuthRequest = {
      clientId: client.client_id,
      clientName: String(client.client_name || "an MCP client").slice(0, 80),
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      state: params.state,
      scopes: grantedScopes(params.scopes || []),
      resource: checkResource(params.resource) ?? undefined,
    };
    db.prepare("INSERT INTO auth_requests (id, client_id, params, expires_at) VALUES (?, ?, ?, ?)").run(
      id,
      client.client_id,
      JSON.stringify(stored),
      now() + config.authRequestTtl,
    );
    res.redirect(302, `/oauth/login?req=${id}`);
  },

  async challengeForAuthorizationCode(_client, code) {
    const row = db.prepare("SELECT code_challenge FROM auth_codes WHERE code_hash = ?").get(hashToken(code)) as { code_challenge: string } | undefined;
    if (!row) throw new InvalidGrantError("invalid authorization code");
    return row.code_challenge;
  },

  async exchangeAuthorizationCode(client, code, _verifier, redirectUri, resource) {
    const h = hashToken(code);
    const row = db.prepare("SELECT * FROM auth_codes WHERE code_hash = ?").get(h) as any;
    if (!row || row.client_id !== client.client_id) throw new InvalidGrantError("invalid authorization code");
    if (row.used || row.expires_at < now()) throw new InvalidGrantError("authorization code expired or already used");
    if (redirectUri && redirectUri !== row.redirect_uri) throw new InvalidGrantError("redirect_uri mismatch");
    const res = narrowResource(row.resource, resource);
    const marked = db.prepare("UPDATE auth_codes SET used = 1 WHERE code_hash = ? AND used = 0").run(h);
    if (marked.changes !== 1) throw new InvalidGrantError("authorization code already used");
    return issueTokens(client.client_id, row.username, row.scopes.split(" "), res, randomUUID());
  },

  async exchangeRefreshToken(client, refreshToken, scopes, resource) {
    const row = db.prepare("SELECT * FROM tokens WHERE hash = ? AND kind = 'refresh'").get(hashToken(refreshToken)) as TokenRow | undefined;
    if (!row || row.client_id !== client.client_id) throw new InvalidGrantError("invalid refresh token");
    const t = now();
    if (row.revoked_at || row.expires_at < t) throw new InvalidGrantError("refresh token expired or revoked");
    // before the rotation below, so a refused resource leaves the token usable
    const res = narrowResource(row.resource, resource);
    if (row.rotated_at) {
      // A rotated token used again. Inside the grace window this is two
      // concurrent refreshes from the same client: allow it. Later it means the
      // token leaked: revoke the whole family.
      if (t - row.rotated_at > config.refreshGraceSeconds) {
        revokeFamily(row.family_id);
        log.warn("refresh token reuse, family revoked", { username: row.username, client_id: row.client_id });
        throw new InvalidGrantError("refresh token already used");
      }
    } else {
      db.prepare("UPDATE tokens SET rotated_at = ? WHERE hash = ?").run(t, row.hash);
    }
    const granted = row.scopes.split(" ");
    const narrowed = scopes?.length ? scopes.filter((s) => granted.includes(s)) : granted;
    return issueTokens(client.client_id, row.username, narrowed.length ? narrowed : granted, res, row.family_id);
  },

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const row = db.prepare("SELECT * FROM tokens WHERE hash = ? AND kind = 'access'").get(hashToken(token)) as TokenRow | undefined;
    if (!row || row.revoked_at || row.expires_at < now()) throw new InvalidTokenError("invalid or expired token");
    return {
      token,
      clientId: row.client_id,
      scopes: row.scopes.split(" "),
      expiresAt: row.expires_at,
      resource: new URL(row.resource ? (canonicalResource(row.resource) ?? row.resource) : rootResource()),
      extra: { username: row.username, familyId: row.family_id },
    };
  },

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest) {
    const row = db.prepare("SELECT family_id, client_id FROM tokens WHERE hash = ?").get(hashToken(request.token)) as TokenRow | undefined;
    // RFC 7009: unknown tokens are not an error
    if (row && row.client_id === client.client_id) revokeFamily(row.family_id);
  },
};

export { revokeFamily };
