// MCP Apps view for 3Speak tool results. Talks to the host (ChatGPT, Claude)
// through the MCP Apps SDK, with window.openai as a ChatGPT fallback.
import { App } from "@modelcontextprotocol/ext-apps/app-with-deps";

type Video = {
  author: string;
  permlink: string;
  title: string;
  date: string | null;
  duration: string | null;
  views: number | null;
  thumbnail: string | null;
  url: string;
  embed: string;
  short?: boolean;
  votes?: number;
  comments?: number;
  payout_hbd?: number;
};
type ActionView = {
  id: string;
  kind: string;
  expires_at?: string;
  summary: string;
  details: [string, string][];
  status: string;
  trx_id: string | null;
  sign_url: string;
  key_type: string;
  account: string;
};
type Structured =
  | { kind: "videos"; heading: string; videos: Video[]; single?: boolean }
  | { kind: "action"; action: ActionView }
  | { kind: string; [k: string]: unknown };

declare global {
  interface Window {
    openai?: any;
    hive_keychain?: any;
    __MCP_PUBLIC_URL: string;
  }
}

const root = document.getElementById("root")!;
const PUBLIC_URL = window.__MCP_PUBLIC_URL;

// ---- bridge --------------------------------------------------------------------
// The official MCP Apps client: handshake, pings, auto-resize after init.

const app = new App({ name: "3speak-widget", version: "2.0.0" }, {}, { autoResize: true });
app.ontoolresult = (r) => render(r.structuredContent as Structured | undefined);
app.onhostcontextchanged = (c) => c.theme && applyTheme(c.theme);

async function init() {
  try {
    await app.connect();
    const theme = app.getHostContext()?.theme;
    if (theme) applyTheme(theme);
  } catch (e) {
    console.warn("[3speak widget] MCP Apps handshake failed", e);
  }
  // ChatGPT also exposes the result directly.
  if (window.openai?.toolOutput) render(window.openai.toolOutput);
  window.addEventListener("openai:set_globals", () => window.openai?.toolOutput && render(window.openai.toolOutput));
}

function applyTheme(theme: string) {
  document.documentElement.dataset.theme = theme === "dark" ? "dark" : "light";
}

async function openLink(url: string) {
  if (!/^https:\/\//.test(url)) return;
  const r = await app.openLink({ url }).catch(() => ({ isError: true }));
  if (r?.isError) {
    if (window.openai?.openExternal) window.openai.openExternal({ href: url });
    else window.open(url, "_blank", "noopener");
  }
}

// autoResize watches the document; nothing to do by hand
function reportSize() {}

// ---- rendering -------------------------------------------------------------------

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: (Node | string | null)[]) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const k of kids) if (k != null) e.append(k);
  return e;
}

let rendered = "";
function render(sc: Structured | undefined) {
  if (!sc) return;
  const key = JSON.stringify(sc);
  if (key === rendered) return;
  rendered = key;
  root.textContent = "";
  if (sc.kind === "videos") renderVideos(sc as Extract<Structured, { kind: "videos" }>);
  else if (sc.kind === "action") renderAction((sc as { action: ActionView }).action);
  reportSize();
}

const shortUrl = (u: string) => u.replace(/^https?:\/\//, "");
const KIND_LABEL: Record<string, string> = { transfer: "transfer", vote: "upvote", comment: "comment", follow: "follow", unfollow: "unfollow" };

function header(left: string, right?: string) {
  return el("div", { class: "hdr" }, el("span", { class: "brand" }, el("img", { src: `${PUBLIC_URL}/static/3speak-logo.svg`, alt: "" }), "3SPEAK"), el("span", { class: "hdr-l" }, left), right ? el("span", { class: "hdr-r" }, right) : null);
}

function renderVideos(sc: { heading: string; videos: Video[]; single?: boolean }) {
  root.append(header(sc.single ? "video" : `${sc.videos.length} video${sc.videos.length === 1 ? "" : "s"}`));
  const player = el("div", { class: "player hidden" });
  root.append(player);
  if (!sc.videos.length) {
    root.append(el("p", { class: "empty" }, "no videos found"));
    return;
  }
  const grid = el("div", { class: "grid" });
  for (const v of sc.videos) {
    const img = v.thumbnail ? el("img", { src: v.thumbnail, alt: "", loading: "lazy", referrerpolicy: "no-referrer" }) : null;
    img?.addEventListener("error", () => img.replaceWith(el("div", { class: "noimg" }, "▶")));
    const stats =
      v.votes != null
        ? el("div", { class: "stats" }, `${v.votes} votes`, el("i", {}, "·"), `${v.comments ?? 0} comments`, v.payout_hbd != null ? el("i", {}, "·") : null, v.payout_hbd != null ? `${v.payout_hbd.toFixed(2)} HBD` : null)
        : null;
    const card = el(
      "button",
      { class: "card", type: "button", title: v.title },
      el("div", { class: "thumb" }, img ?? el("div", { class: "noimg" }, "▶"), v.duration ? el("span", { class: "dur" }, v.duration) : null),
      el(
        "div",
        { class: "body" },
        el("div", { class: "title" }, v.title),
        el("div", { class: "meta" }, `@${v.author}`, v.date ? el("i", {}, "·") : null, v.date ? v.date.slice(0, 10) : null, v.views != null ? el("i", {}, "·") : null, v.views != null ? `${v.views} views` : null),
        stats,
      ),
    );
    card.addEventListener("click", () => play(player, v));
    grid.append(card);
  }
  root.append(grid);
  if (sc.single) play(player, sc.videos[0]);
}

function play(player: HTMLElement, v: Video) {
  player.textContent = "";
  player.classList.remove("hidden");
  const frame = el("iframe", {
    src: v.embed,
    allow: "autoplay; fullscreen; picture-in-picture; encrypted-media",
    allowfullscreen: "",
    title: v.title,
    class: v.short ? "frame short" : "frame",
  });
  const open = el("button", { type: "button", class: "link" }, "open on 3speak.tv ↗");
  open.addEventListener("click", () => openLink(v.url));
  player.append(frame, el("div", { class: "playerbar" }, el("span", { class: "ptitle" }, v.title), open));
  player.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function statusLabel(a: ActionView): [string, string] {
  if (a.status === "done") return ["confirmed", "ok"];
  if (a.status === "submitted") return ["submitted", "wait"];
  if (a.status === "expired") return ["expired", "off"];
  if (a.status === "failed") return ["failed", "off"];
  return ["awaiting signature", "wait"];
}

function renderAction(a: ActionView) {
  const [label, cls] = statusLabel(a);
  const box = el("div", { class: "action" });
  box.append(header(`prepared ${KIND_LABEL[a.kind] ?? a.kind}`, ""));
  box.querySelector(".hdr-r")?.remove();
  box.firstElementChild!.append(el("span", { class: `pill ${cls}` }, label));
  box.append(el("div", { class: "summary" }, a.summary));

  const rows = el("div", { class: "kv" });
  let text: string | null = null;
  for (const [k, v] of a.details) {
    if (k === "Text") {
      text = v;
      continue;
    }
    const value = k === "Link" ? shortUrl(v) : k === "Key" ? v.toLowerCase() : v;
    rows.append(el("div", { class: "k" }, k.toLowerCase()), el("div", { class: "v" }, value));
  }
  box.append(rows);
  if (text !== null) box.append(el("div", { class: "k block" }, "text"), el("pre", { class: "text" }, text));

  const status = el("div", { class: "status" });
  if (a.status === "done") {
    status.textContent = `tx ${a.trx_id ?? ""}`;
    status.classList.add("ok");
    box.append(status);
  } else if (a.status === "expired" || a.status === "failed") {
    status.textContent = "nothing was signed";
    box.append(status);
  } else {
    box.append(el("div", { class: "warn" }, el("b", {}, "!"), " only approve if you asked for this"));
    const btn = el("button", { type: "button", class: "primary" }, "review & sign  →");
    btn.addEventListener("click", () => openLink(a.sign_url));
    const mins = a.expires_at ? Math.max(0, Math.round((Date.parse(a.expires_at) - Date.now()) / 60000)) : null;
    box.append(btn, el("div", { class: "foot" }, `opens a sign page · hive keychain or hivesigner${mins != null ? ` · expires in ${mins} min` : ""}`), status);
    // Experiment: if Keychain is injected into this sandboxed frame, offer direct signing.
    setTimeout(() => {
      if (!window.hive_keychain) return;
      const direct = el("button", { type: "button", class: "secondary" }, "approve here with keychain");
      direct.addEventListener("click", () => signInline(a, direct, status));
      btn.after(direct);
      reportSize();
    }, 1200);
  }
  root.append(box);
}

async function signInline(a: ActionView, btn: HTMLButtonElement, status: HTMLElement) {
  btn.disabled = true;
  status.textContent = "Waiting for Keychain…";
  try {
    const data = await (await fetch(`${PUBLIC_URL}/sign/${a.id}/data`)).json();
    window.hive_keychain.requestBroadcast(data.account, data.ops, data.key_type, async (r: any) => {
      if (!r?.success) {
        status.textContent = r?.message || "Cancelled in Keychain.";
        btn.disabled = false;
        return;
      }
      const trx = r.result?.id || r.result?.tx_id || null;
      status.textContent = "Signed. Confirming on chain…";
      await fetch(`${PUBLIC_URL}/sign/${a.id}/result`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ trx_id: trx }) });
      status.textContent = "Signed and broadcast.";
      status.classList.add("ok");
    });
  } catch {
    status.textContent = "Could not reach Keychain here. Use the button above.";
    btn.disabled = false;
  }
}

init();
