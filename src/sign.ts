import express, { type Request, type Response } from "express";
import { limiter as makeLimiter } from "./ratelimit.js";
import { confirmOnChain, getAction, hivesignerUrl, markSubmitted, type ActionRow } from "./actions.js";
import { log } from "./log.js";
import { esc, page, pageCsp } from "./pages.js";

// /sign/<id>: shows a prepared action in plain words and lets the user approve
// it in Hive Keychain (button click -> requestBroadcast) or HiveSigner.

export const signRouter = express.Router();
const limiter = makeLimiter(60_000, 60);

const ID_RE = /^[A-Za-z0-9_-]{20}$/;
const trxLink = (id: string) => `https://hivehub.dev/tx/${encodeURIComponent(id)}`;

const KIND: Record<string, string> = { transfer: "transfer", vote: "upvote", comment: "comment", follow: "follow", unfollow: "unfollow" };

function detailsHtml(a: ActionRow): string {
  const rows = JSON.parse(a.details) as [string, string][];
  return `<dl>${rows
    .map(([k, v]) => {
      const value = k === "Link" ? `<a href="${esc(v)}" target="_blank" rel="noopener noreferrer">${esc(v.replace(/^https?:\/\//, ""))}</a>` : esc(k === "Key" ? v.toLowerCase() : v);
      return `<dt>${esc(k)}</dt><dd>${value}</dd>`;
    })
    .join("")}</dl>`;
}

const eyebrow = (a: ActionRow, state: string) =>
  `<div class="eyebrow">${a.status === "pending" || a.status === "submitted" ? '<span class="dot"></span>' : ""}prepared ${esc(KIND[a.kind] ?? a.kind)} · ${esc(state)}</div>`;

function body(a: ActionRow): string {
  if (a.status === "done") {
    return `<div class="card">${eyebrow(a, "confirmed")}<p class="summary">${esc(a.summary)}</p>${detailsHtml(a)}
<p class="status ok">confirmed on chain${a.trx_id ? ` · <a href="${esc(trxLink(a.trx_id))}" target="_blank" rel="noopener">tx ${esc(a.trx_id.slice(0, 12))}…</a>` : ""}</p>
<p class="muted">You can close this tab and go back to the chat.</p></div>`;
  }
  if (a.status === "expired" || a.status === "failed") {
    return `<div class="card">${eyebrow(a, a.status)}<p class="summary">${esc(a.summary)}</p>
<p class="muted">Nothing was signed from this page. Ask the assistant to prepare it again if you still want it.</p></div>`;
  }
  return `<div class="card" id="sign" data-id="${esc(a.id)}" data-status="${esc(a.status)}">
${eyebrow(a, a.status === "submitted" ? "submitted" : "awaiting signature")}
<h1 class="summary">${esc(a.summary)}</h1>
${detailsHtml(a)}
<div class="warn">Only approve if you asked for this. An AI assistant prepared this request, and text from videos or websites can try to trick it. Check the recipient and the amount.</div>
<button type="button" class="primary" id="kc-btn">Sign with Hive Keychain</button>
<a class="btn" id="hs-btn" href="${esc(hivesignerUrl(a))}" rel="noopener noreferrer">Sign with HiveSigner</a>
<div class="status" id="status" role="status">${a.status === "submitted" ? "submitted · waiting for the blockchain to confirm…" : ""}</div>
<p class="muted">Expires ${esc(new Date(a.expires_at * 1000).toUTCString())}. It can be signed once.</p>
</div>`;
}

signRouter.get("/sign/:id", limiter, async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", pageCsp());
  const id = String(req.params.id);
  let a = ID_RE.test(id) ? getAction(id) : null;
  if (!a) return void res.status(404).send(page("Not found", `<div class="card"><h1>Request not found</h1><p>Check the link, or ask the assistant to prepare it again.</p></div>`));
  // Back from HiveSigner: look for the op on chain right away.
  if (req.query.via === "hivesigner" && a.status !== "done") {
    try {
      a = await confirmOnChain(a);
    } catch {
      /* chain slow: the page keeps polling */
    }
  }
  res.send(page(a.summary, body(a), a.status === "pending" || a.status === "submitted" ? "sign.js" : undefined));
});

/** What the page script needs to call Keychain. Only the validated stored op. */
signRouter.get("/sign/:id/data", limiter, (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const a = ID_RE.test(String(req.params.id)) ? getAction(String(req.params.id)) : null;
  if (!a) return void res.status(404).json({ error: "not found" });
  res.json({ account: a.account, ops: JSON.parse(a.ops), key_type: a.key_type, status: a.status, kind: a.kind });
});

signRouter.post("/sign/:id/result", limiter, express.json({ limit: "2kb" }), async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  let a = ID_RE.test(String(req.params.id)) ? getAction(String(req.params.id)) : null;
  if (!a) return void res.status(404).json({ error: "not found" });
  const trx = typeof req.body?.trx_id === "string" && /^[0-9a-f]{40}$/.test(req.body.trx_id) ? req.body.trx_id : null;
  markSubmitted(a, trx);
  try {
    a = await confirmOnChain(getAction(a.id)!, trx ?? undefined);
  } catch (e) {
    log.warn("confirm failed", { id: a.id, err: String((e as Error).message) });
  }
  res.json({ status: a.status, trx_id: a.trx_id, link: a.trx_id ? trxLink(a.trx_id) : null });
});

signRouter.get("/sign/:id/status", limiter, async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  let a = ID_RE.test(String(req.params.id)) ? getAction(String(req.params.id)) : null;
  if (!a) return void res.status(404).json({ error: "not found" });
  if (a.status === "submitted") {
    try {
      a = await confirmOnChain(a, a.trx_id ?? undefined);
    } catch {
      /* try again on the next poll */
    }
  }
  res.json({ status: a.status, trx_id: a.trx_id, link: a.trx_id ? trxLink(a.trx_id) : null });
});
