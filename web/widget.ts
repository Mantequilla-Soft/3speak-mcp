// MCP Apps view for 3Speak tool results. Talks to the host (ChatGPT, Claude)
// over the MCP Apps postMessage bridge, with window.openai as a fallback.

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

let nextId = 1;
const pending = new Map<number, (v: any) => void>();

function post(msg: object) {
  window.parent.postMessage({ jsonrpc: "2.0", ...msg }, "*");
}
function request(method: string, params: object): Promise<any> {
  const id = nextId++;
  post({ id, method, params });
  return new Promise((resolve) => {
    pending.set(id, resolve);
    setTimeout(() => pending.has(id) && (pending.delete(id), resolve(undefined)), 4000);
  });
}

window.addEventListener("message", (ev) => {
  if (ev.source !== window.parent) return;
  const m = ev.data;
  if (!m || m.jsonrpc !== "2.0") return;
  if (m.id !== undefined && pending.has(m.id)) {
    pending.get(m.id)!(m.result ?? m.error);
    pending.delete(m.id);
    return;
  }
  if (m.method === "ui/notifications/tool-result") render(m.params?.structuredContent);
  if (m.method === "ui/notifications/host-context-changed" && m.params?.theme) applyTheme(m.params.theme);
});

async function init() {
  const res = await request("ui/initialize", {
    appInfo: { name: "3speak-widget", version: "1.0.0" },
    appCapabilities: {},
    protocolVersion: "2026-01-26",
  });
  if (res && !res.code) {
    post({ method: "ui/notifications/initialized", params: {} });
    if (res.hostContext?.theme) applyTheme(res.hostContext.theme);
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
  const r = await request("ui/open-link", { url });
  if (r === undefined || r?.isError || r?.code) {
    if (window.openai?.openExternal) window.openai.openExternal({ href: url });
    else window.open(url, "_blank", "noopener");
  }
}

let lastHeight = 0;
function reportSize() {
  const h = Math.ceil(document.documentElement.scrollHeight);
  if (Math.abs(h - lastHeight) < 2) return;
  lastHeight = h;
  post({ method: "ui/notifications/size-changed", params: { height: h } });
}
new ResizeObserver(reportSize).observe(document.body);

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

function renderVideos(sc: { heading: string; videos: Video[]; single?: boolean }) {
  const player = el("div", { class: "player hidden" });
  root.append(player);
  if (!sc.videos.length) {
    root.append(el("p", { class: "muted" }, "No videos found."));
    return;
  }
  const grid = el("div", { class: "grid" });
  for (const v of sc.videos) {
    const img = v.thumbnail ? el("img", { src: v.thumbnail, alt: "", loading: "lazy", referrerpolicy: "no-referrer" }) : null;
    img?.addEventListener("error", () => img.replaceWith(el("div", { class: "noimg" }, "▶")));
    const card = el(
      "button",
      { class: "card", type: "button", title: v.title },
      el("div", { class: "thumb" }, img ?? el("div", { class: "noimg" }, "▶"), v.duration ? el("span", { class: "dur" }, v.duration) : null),
      el("div", { class: "title" }, v.title),
      el("div", { class: "meta" }, `@${v.author}` + (v.views != null ? ` · ${v.views} views` : "") + (v.date ? ` · ${v.date.slice(0, 10)}` : "")),
      v.votes != null
        ? el("div", { class: "meta" }, `▲ ${v.votes} · 💬 ${v.comments ?? 0}` + (v.payout_hbd != null ? ` · ${v.payout_hbd.toFixed(2)} HBD` : ""))
        : null,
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
  const open = el("button", { type: "button", class: "link" }, "Open on 3Speak ↗");
  open.addEventListener("click", () => openLink(v.url));
  player.append(frame, el("div", { class: "playerbar" }, el("span", { class: "ptitle" }, v.title), open));
  player.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function renderAction(a: ActionView) {
  const box = el("div", { class: "action" });
  box.append(el("div", { class: "summary" }, a.summary));
  const dl = el("dl");
  for (const [k, v] of a.details) dl.append(el("dt", {}, k), el("dd", {}, v));
  box.append(dl);
  const status = el("div", { class: "status" });
  if (a.status === "done") {
    status.textContent = `Done. Transaction ${a.trx_id?.slice(0, 12)}…`;
    status.classList.add("ok");
    box.append(status);
  } else if (a.status === "expired") {
    status.textContent = "Expired. Nothing was signed.";
    box.append(status);
  } else {
    box.append(el("div", { class: "warn" }, "Only approve if YOU asked for this."));
    const btn = el("button", { type: "button", class: "primary" }, "Sign in Hive Keychain");
    btn.addEventListener("click", () => openLink(a.sign_url));
    box.append(btn, el("div", { class: "muted small" }, "Opens a secure page where you check it and approve in Keychain or HiveSigner."), status);
    // Experiment: if Keychain is injected into this sandboxed frame, offer direct signing.
    setTimeout(() => {
      if (!window.hive_keychain) return;
      const direct = el("button", { type: "button" }, "Approve here with Keychain");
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
