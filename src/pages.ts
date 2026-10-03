// Server-rendered HTML shell for the login, sign and privacy pages.

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const CSS = `
:root{--bg:#f6f7fb;--card:#fff;--fg:#14161c;--muted:#5d6475;--line:#e3e6ee;--accent:#e31337;--accent-fg:#fff;--warn-bg:#fff4e5;--warn-fg:#7a4100;--ok:#137a3a;--err:#b3261e}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#181b22;--fg:#eceef3;--muted:#a1a8b8;--line:#2a2f3a;--warn-bg:#3a2a12;--warn-fg:#ffd9a0;--ok:#5fd38d;--err:#ff8a80}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:520px;margin:0 auto;padding:32px 16px 64px}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:18px;margin-bottom:20px}
.brand span{color:var(--accent)}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:22px}
h1{font-size:22px;margin:0 0 8px}
p{margin:8px 0}
.muted{color:var(--muted);font-size:14px}
label{display:block;font-weight:600;margin:16px 0 6px}
input{width:100%;padding:11px 12px;border:1px solid var(--line);border-radius:10px;font-size:16px;background:var(--bg);color:var(--fg)}
button,.btn{display:block;width:100%;margin-top:12px;padding:12px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--fg);font-size:16px;font-weight:600;cursor:pointer;text-align:center;text-decoration:none}
button.primary,.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-fg)}
button:disabled{opacity:.55;cursor:default}
.warn{background:var(--warn-bg);color:var(--warn-fg);border-radius:10px;padding:12px 14px;margin:14px 0;font-weight:600}
.status{min-height:24px;margin-top:14px;font-size:15px}
.status.err{color:var(--err)}.status.ok{color:var(--ok)}
.summary{font-size:20px;font-weight:700;margin:6px 0 14px;word-break:break-word}
dl{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;margin:0}
dt{color:var(--muted)}dd{margin:0;font-weight:600;word-break:break-word;white-space:pre-wrap;max-height:50vh;overflow:auto}
.qr{display:flex;justify-content:center;margin:14px 0}
.qr canvas,.qr img{background:#fff;padding:8px;border-radius:8px;max-width:100%}
.hidden{display:none}
footer{margin-top:22px;font-size:13px;color:var(--muted);text-align:center}
footer a{color:inherit}
`;

export function page(title: string, body: string, script?: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex">
<title>${esc(title)}</title><style>${CSS}</style></head>
<body><main>
<div class="brand">▶ <div>3Speak <span>MCP</span></div></div>
${body}
<footer><a href="/privacy">Privacy</a> · <a href="https://3speak.tv">3speak.tv</a></footer>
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
