// Which redirect URIs an OAuth client may use. After sign-in the browser is sent
// to this address with the authorization code, so it must be a real place to
// return to, never something the browser runs or renders on this origin:
//   https:                    any host
//   http:                     loopback hosts only (native apps, RFC 8252 7.3)
//   com.example.app:/path     private-use schemes in reverse-domain form (RFC 8252 7.1)
// No fragment (RFC 6749 3.1.2) and no user:password part.
// Kept free of Node imports: the browser login script uses it too.

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const NEVER = new Set(["javascript:", "data:", "vbscript:", "file:", "blob:", "about:", "filesystem:", "view-source:"]);
const REVERSE_DOMAIN_SCHEME = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+:$/;

/** Why a redirect URI is refused, or null when it is fine. */
export function redirectUriProblem(uri: unknown): string | null {
  if (typeof uri !== "string" || !uri) return "not a string";
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return "not a URL";
  }
  if (NEVER.has(u.protocol)) return `scheme ${u.protocol} is not allowed`;
  if (u.hash || uri.includes("#")) return "must not contain a fragment";
  if (u.username || u.password) return "must not contain credentials";
  if (u.protocol === "https:") return u.hostname ? null : "no host";
  if (u.protocol === "http:") return LOOPBACK_HOSTS.has(u.hostname) ? null : "http is only allowed for localhost, 127.0.0.1 or [::1]";
  if (REVERSE_DOMAIN_SCHEME.test(u.protocol)) return null;
  return `scheme ${u.protocol} is not allowed (use https, loopback http, or a reverse-domain app scheme)`;
}

export function isAllowedRedirectUri(uri: unknown): uri is string {
  return redirectUriProblem(uri) === null;
}
