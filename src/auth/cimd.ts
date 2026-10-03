import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { log } from "../log.js";

// OAuth Client ID Metadata Documents: the client_id is an https URL whose JSON
// describes the client. We fetch it, so guard against SSRF: https only, public
// addresses only, small body, short timeout, no redirects.

const cache = new Map<string, { at: number; client: OAuthClientInformationFull | undefined }>();
const TTL = 10 * 60_000;
const MAX_BYTES = 32 * 1024;

function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith("::ffff:")) return isPrivateAddress(v6.slice(7));
  return v6 === "::1" || v6 === "::" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80");
}

export async function fetchClientMetadataDocument(clientId: string): Promise<OAuthClientInformationFull | undefined> {
  const hit = cache.get(clientId);
  if (hit && Date.now() - hit.at < TTL) return hit.client;
  let client: OAuthClientInformationFull | undefined;
  try {
    const url = new URL(clientId);
    if (url.protocol !== "https:" || url.username || url.password || url.hash || url.port) throw new Error("bad client_id url");
    const addrs = await lookup(url.hostname, { all: true });
    if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error("client_id host is not public");
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (text.length > MAX_BYTES) throw new Error("document too large");
    const doc = JSON.parse(text);
    if (doc.client_id !== clientId) throw new Error("client_id in document does not match its URL");
    if (!Array.isArray(doc.redirect_uris) || !doc.redirect_uris.length) throw new Error("no redirect_uris");
    if (doc.redirect_uris.some((u: unknown) => typeof u !== "string" || !URL.canParse(u))) throw new Error("bad redirect_uris");
    client = {
      client_id: clientId,
      client_name: typeof doc.client_name === "string" ? doc.client_name : url.hostname,
      redirect_uris: doc.redirect_uris,
      grant_types: doc.grant_types,
      response_types: doc.response_types,
      // Metadata-document clients are public clients here (no stored secret).
      token_endpoint_auth_method: "none",
    } as OAuthClientInformationFull;
  } catch (e) {
    log.warn("client metadata document rejected", { client_id: clientId.slice(0, 200), err: String((e as Error).message) });
    client = undefined;
  }
  cache.set(clientId, { at: Date.now(), client });
  return client;
}
