import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import type { IncomingMessage, RequestOptions } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { config } from "../config.js";
import { inIpList, ipList } from "../iplist.js";
import { log } from "../log.js";
import { isAllowedRedirectUri } from "./redirect.js";

// OAuth Client ID Metadata Documents: the client_id is an https URL whose JSON
// describes the client. We fetch it, so the fetch is kept narrow:
// - https on the default port, no credentials or fragment in the URL;
// - the host must resolve to public addresses only, checked inside the
//   connection's own DNS lookup, so the address checked is the address used
//   (a second, different DNS answer cannot slip in between);
// - no redirects, status 200 only, a JSON content type, at most 32 KiB, 5 s;
// - results cached (10 min, failures 1 min), concurrent fetches of one URL
//   share one request, and only a few fetches run at a time.

const MAX_BYTES = 32 * 1024;
const TIMEOUT_MS = 5000;
const OK_TTL_MS = 10 * 60_000;
const FAIL_TTL_MS = 60_000;
const MAX_CACHED = 1000;
const MAX_PARALLEL = 16;
const MAX_CLIENT_ID_LENGTH = 1024;

// Never fetched from: "this" network, private, carrier-grade NAT, loopback,
// link-local (cloud metadata), protocol assignments, documentation, benchmark,
// 6to4 relay, multicast, reserved, broadcast; for IPv6 also the forms that carry
// an IPv4 address (IPv4-compatible, NAT64, 6to4, Teredo). IPv4-mapped IPv6
// addresses are checked as their IPv4 address.
const BLOCKED = ipList([
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "::/96",
  "::1/128",
  "64:ff9b::/96",
  "64:ff9b:1::/48",
  "100::/64",
  "2001::/32",
  "2001:2::/48",
  "2001:db8::/32",
  "2002::/16",
  "fc00::/7",
  "fe80::/10",
  "fec0::/10",
  "ff00::/8",
]);

/** True for any address a metadata document must not be fetched from (and for anything that is not an IP). */
export function isBlockedAddress(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, "");
  return isIP(bare.replace(/%.*$/, "")) === 0 || inIpList(BLOCKED, bare);
}

type Resolve = (hostname: string, cb: (err: NodeJS.ErrnoException | null, addrs: LookupAddress[]) => void) => void;
const systemResolve: Resolve = (hostname, cb) => dnsLookup(hostname, { all: true }, cb);

/**
 * A DNS lookup for the connection itself: resolves once and fails unless every
 * address is public, so the socket connects only to an address that was checked.
 */
export function guardedLookup(resolve: Resolve = systemResolve, blocked: (ip: string) => boolean = isBlockedAddress): LookupFunction {
  return ((hostname: string, options: { all?: boolean } | number | undefined, callback: (...a: any[]) => void) => {
    resolve(hostname, (err, addrs) => {
      if (err) return callback(err);
      if (!addrs?.length || addrs.some((a) => blocked(a.address))) {
        return callback(Object.assign(new Error("client_id host is not public"), { code: "ENOTPUBLIC" }));
      }
      if (typeof options === "object" && options?.all) callback(null, addrs);
      else callback(null, addrs[0].address, addrs[0].family);
    });
  }) as LookupFunction;
}

export type FetchDocumentOptions = {
  timeoutMs?: number;
  maxBytes?: number;
  lookup?: LookupFunction;
  /** For tests only: another request function (plain http) and port. */
  request?: (o: RequestOptions, cb: (res: IncomingMessage) => void) => ReturnType<typeof httpsRequest>;
  port?: number;
};

const isJsonType = (ct: string | undefined) => {
  const t = String(ct || "").split(";")[0].trim().toLowerCase();
  return t === "application/json" || /^application\/[a-z0-9.+-]+\+json$/.test(t);
};

/** GET `url` as JSON under the rules above. Rejects with a short reason. */
export function fetchJsonDocument(url: URL, o: FetchDocumentOptions = {}): Promise<unknown> {
  const maxBytes = o.maxBytes ?? MAX_BYTES;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // An IP literal skips the DNS lookup, so check it here.
  if (isIP(host) && isBlockedAddress(host)) return Promise.reject(new Error("client_id host is not public"));
  return new Promise((resolve, reject) => {
    let done = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (err: Error | null, value?: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) {
        req.destroy();
        reject(err);
      } else resolve(value);
    };
    const req = (o.request ?? httpsRequest)(
      {
        method: "GET",
        hostname: host,
        port: o.port ?? 443,
        path: url.pathname + url.search,
        headers: { accept: "application/json", "user-agent": `3speak-mcp/${config.version}` },
        lookup: o.lookup ?? guardedLookup(),
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) return finish(new Error(`HTTP ${status}: redirects are not followed`));
        if (status !== 200) return finish(new Error(`HTTP ${status}`));
        if (!isJsonType(res.headers["content-type"])) return finish(new Error("content type is not JSON"));
        if (Number(res.headers["content-length"]) > maxBytes) return finish(new Error("document too large"));
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) finish(new Error("document too large"));
          else chunks.push(c);
        });
        res.on("end", () => {
          try {
            finish(null, JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            finish(new Error("document is not valid JSON"));
          }
        });
        res.on("error", (e) => finish(e));
      },
    );
    timer = setTimeout(() => finish(new Error("timeout")), o.timeoutMs ?? TIMEOUT_MS);
    req.on("error", (e) => finish(e));
    req.end();
  });
}

/** Why a client_id cannot be a metadata document URL, or null when it can be fetched. */
export function clientIdUrlProblem(clientId: string): string | null {
  if (clientId.length > MAX_CLIENT_ID_LENGTH) return "client_id too long";
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return "not a URL";
  }
  if (url.protocol !== "https:") return "not https";
  if (url.username || url.password) return "credentials in the URL";
  if (url.hash || clientId.includes("#")) return "fragment in the URL";
  if (url.port) return "port in the URL";
  if (!url.hostname) return "no host";
  return null;
}

/**
 * The client described by a fetched metadata document. Throws if the document is
 * not for this client_id or lists no usable redirect URI. Redirect URIs with a
 * scheme or form we do not send browsers to are dropped (see redirect.ts).
 */
export function clientFromDocument(clientId: string, doc: any): OAuthClientInformationFull {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error("document is not a JSON object");
  if (doc.client_id !== clientId) throw new Error("client_id in document does not match its URL");
  if (!Array.isArray(doc.redirect_uris) || !doc.redirect_uris.length) throw new Error("no redirect_uris");
  if (doc.redirect_uris.some((u: unknown) => typeof u !== "string" || !URL.canParse(u))) throw new Error("bad redirect_uris");
  const redirectUris = (doc.redirect_uris as string[]).filter(isAllowedRedirectUri);
  const dropped = doc.redirect_uris.length - redirectUris.length;
  if (!redirectUris.length) throw new Error("no allowed redirect_uris");
  if (dropped) log.warn("client metadata document: redirect_uris dropped", { client_id: clientId.slice(0, 200), dropped });
  return {
    client_id: clientId,
    client_name: typeof doc.client_name === "string" ? doc.client_name.slice(0, 200) : new URL(clientId).hostname,
    redirect_uris: redirectUris,
    grant_types: doc.grant_types,
    response_types: doc.response_types,
    // Metadata-document clients are public clients here (no stored secret).
    token_endpoint_auth_method: "none",
  } as OAuthClientInformationFull;
}

type Cached = { until: number; client: OAuthClientInformationFull | undefined };
const cache = new Map<string, Cached>();
const inflight = new Map<string, Promise<OAuthClientInformationFull | undefined>>();
let running = 0;

function remember(clientId: string, client: OAuthClientInformationFull | undefined) {
  cache.delete(clientId);
  cache.set(clientId, { until: Date.now() + (client ? OK_TTL_MS : FAIL_TTL_MS), client });
  while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
}

export async function fetchClientMetadataDocument(
  clientId: string,
  fetchDoc: (url: URL) => Promise<unknown> = (url) => fetchJsonDocument(url),
): Promise<OAuthClientInformationFull | undefined> {
  const hit = cache.get(clientId);
  if (hit && Date.now() < hit.until) return hit.client;
  const pending = inflight.get(clientId);
  if (pending) return pending;
  const problem = clientIdUrlProblem(clientId);
  if (problem) {
    log.warn("client metadata document rejected", { client_id: clientId.slice(0, 200), err: problem });
    return undefined;
  }
  if (running >= MAX_PARALLEL) {
    // not cached: a busy moment should not lock a client out for long
    log.warn("client metadata document not fetched: too many fetches at once", { client_id: clientId.slice(0, 200) });
    return undefined;
  }
  const p = (async () => {
    running++;
    try {
      const client = clientFromDocument(clientId, await fetchDoc(new URL(clientId)));
      remember(clientId, client);
      return client;
    } catch (e) {
      log.warn("client metadata document rejected", { client_id: clientId.slice(0, 200), err: String((e as Error).message) });
      remember(clientId, undefined);
      return undefined;
    } finally {
      running--;
      inflight.delete(clientId);
    }
  })();
  inflight.set(clientId, p);
  return p;
}

/** For tests: forget cached documents. */
export function clearClientMetadataCache() {
  cache.clear();
}
