// Server-rendered HTML shell for the login, sign and privacy pages.

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

// 3speak.tv dark theme tokens; brand red as the one accent, brand blue for "done".
const CSS = `
@font-face{font-family:Roboto;font-weight:400;font-display:swap;src:url(/static/fonts/roboto-400.woff2) format("woff2")}
@font-face{font-family:Roboto;font-weight:500;font-display:swap;src:url(/static/fonts/roboto-500.woff2) format("woff2")}
@font-face{font-family:Roboto;font-weight:700;font-display:swap;src:url(/static/fonts/roboto-700.woff2) format("woff2")}
:root{--bg:#0f0f0f;--surface:#1a1a1a;--raised:#242424;--input:#2d2d2d;--line:#3d3d3d;--line-soft:#2d2d2d;--fg:#f1f1f1;--fg2:#aaa;--muted:#717171;--red:#e32933;--red-hi:#ff5252;--blue:#6dc5d7;
--mono:ui-monospace,"SF Mono","JetBrains Mono","Cascadia Code",Menlo,Consolas,monospace;color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--fg);font:400 15px/1.55 Roboto,system-ui,-apple-system,"Segoe UI",Arial,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:520px;margin:0 auto;padding:28px 16px 40px}
a{color:var(--fg);text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:3px}
a:hover{text-decoration-color:var(--red-hi)}
.logo{display:block;width:max-content;margin:0 auto 22px;text-decoration:none}
.logo img{display:block;width:56px;height:auto}
.card{background:var(--surface);border:1px solid var(--line-soft);border-radius:12px;padding:22px}
.eyebrow{font:400 11px/1 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin:0 0 12px;display:flex;align-items:center;gap:8px}
.eyebrow .dot{width:6px;height:6px;border-radius:50%;background:var(--red-hi);box-shadow:0 0 6px rgba(255,82,82,.55)}
h1{font-size:20px;font-weight:700;margin:0 0 10px;line-height:1.3}
h2{font-size:14px;font-weight:700;margin:18px 0 4px}
p{margin:8px 0}
ul{margin:8px 0;padding-left:20px}li{margin:4px 0}
code{font:400 13px var(--mono);word-break:break-all}
b,strong{font-weight:400;color:var(--fg)}
.muted{color:var(--muted);font-size:13px}
label{display:block;font:400 11px var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:18px 0 6px}
input{width:100%;padding:11px 12px;border:1px solid var(--line);border-radius:8px;font:400 15px var(--mono);background:var(--input);color:var(--fg);outline:none}
input:focus{border-color:var(--red-hi);box-shadow:0 0 0 3px rgba(255,82,82,.18)}
button,.btn{display:block;width:100%;margin-top:10px;padding:12px;border-radius:8px;border:1px solid var(--line);background:var(--raised);color:var(--fg);font:400 14px Roboto,system-ui,sans-serif;cursor:pointer;text-align:center;text-decoration:none;transition:border-color .15s,background .15s}
button:hover,.btn:hover{border-color:var(--red-hi)}
button.primary,.btn.primary{background:var(--red);border-color:var(--red);color:#fff}
button.primary:hover,.btn.primary:hover{background:var(--red-hi);border-color:var(--red-hi)}
button:disabled{opacity:.5;cursor:default}
.warn{border:1px solid var(--line-soft);border-left:2px solid var(--red-hi);background:var(--bg);border-radius:6px;padding:10px 12px;margin:14px 0;font-size:13.5px;color:var(--fg2)}
.status{min-height:22px;margin-top:14px;font:400 12.5px/1.5 var(--mono);color:var(--fg2)}
.status.err{color:var(--red-hi)}.status.ok{color:var(--blue)}
.summary{font-size:18px;font-weight:700;margin:4px 0 16px;word-break:break-word;line-height:1.35}
dl{display:grid;grid-template-columns:max-content 1fr;gap:8px 18px;margin:0;padding:14px 0;border-top:1px solid var(--line-soft);border-bottom:1px solid var(--line-soft)}
dt{font:400 11px/1.9 var(--mono);color:var(--muted);text-transform:lowercase}
dd{margin:0;font-weight:400;color:var(--fg);word-break:break-word;white-space:pre-wrap;max-height:50vh;overflow:auto}
.qr{display:flex;justify-content:center;margin:14px 0}
.qr canvas,.qr img{background:#fff;padding:8px;border-radius:8px;max-width:100%}
.hidden{display:none!important}
footer{margin-top:26px;font-size:12.5px;color:var(--muted);text-align:center;line-height:1.9}
footer a{color:var(--fg2)}
`;

/** index: let search engines index the page (only the public docs). */
export function page(title: string, body: string, script?: string, index = false): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">${index ? "" : '<meta name="robots" content="noindex">'}<meta name="color-scheme" content="dark">
<link rel="icon" href="/static/3speak-logo.svg" type="image/svg+xml">
<title>${esc(title)}</title><style>${CSS}</style></head>
<body><main>
<a class="logo" href="https://3speak.tv" target="_blank" rel="noopener" aria-label="3speak.tv"><img src="/static/3speak-logo.svg" alt="3Speak"></a>
${body}
<footer>powered by the <a href="https://3speak.tv" target="_blank" rel="noopener">3speak.tv</a> team<br><a href="/docs">docs</a> · <a href="/privacy">privacy</a></footer>
</main>${script ? `<script src="/static/${script}" defer></script>` : ""}</body></html>`;
}

/**
 * CSP for our own pages. script-src stays loose on purpose: wallet extensions
 * (Keychain) inject window.hive_keychain into the page, and a strict
 * script-src can block that in some browsers. Framing is what matters most
 * for a sign page (clickjacking), so frame-ancestors is 'none'.
 */
export function pageCsp(): string {
  return ["frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "object-src 'none'"].join("; ");
}
