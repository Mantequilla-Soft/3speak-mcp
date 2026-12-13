// Which redirect URIs an OAuth client may use. After sign-in the browser is sent
// to this address with the authorization code, so it must be a place to return
// to, never something the browser runs or that reads local content:
//   https:                    any host
//   http:                     loopback hosts only (native apps, RFC 8252 7.3)
//   cursor:, vscode:, ...     other app schemes (RFC 8252 7.1), except the deny list
// No fragment (RFC 6749 3.1.2), no user:password part, no spaces or control
// characters anywhere (the URL parser would silently drop some of them).
// Kept free of Node imports: the browser login script uses it too.

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const DENIED = new Set(["javascript:", "data:", "vbscript:", "file:", "blob:", "about:", "filesystem:", "view-source:", "ws:", "wss:", "ftp:"]);
const SCHEME = /^[a-z][a-z0-9+.-]*:$/;
const SPACE_OR_CONTROL = /[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200f\u2028\u2029\u202f\u205f\u3000\ufeff]/;

/** Why a redirect URI is refused, or null when it is fine. */
export function redirectUriProblem(uri: unknown): string | null {
  if (typeof uri !== "string" || !uri) return "not a string";
  if (SPACE_OR_CONTROL.test(uri)) return "must not contain spaces or control characters";
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return "not a URL";
  }
  if (DENIED.has(u.protocol) || !SCHEME.test(u.protocol)) return `scheme ${u.protocol} is not allowed`;
  if (u.hash || uri.includes("#")) return "must not contain a fragment";
  if (u.username || u.password) return "must not contain credentials";
  if (u.protocol === "https:") return u.hostname ? null : "no host";
  if (u.protocol === "http:") return LOOPBACK_HOSTS.has(u.hostname) ? null : "http is only allowed for localhost, 127.0.0.1 or [::1]";
  return null;
}

export function isAllowedRedirectUri(uri: unknown): uri is string {
  return redirectUriProblem(uri) === null;
}
