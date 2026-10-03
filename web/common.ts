export const $ = (id: string) => document.getElementById(id) as HTMLElement;

export function setStatus(text: string, kind?: "ok" | "err") {
  const s = $("status");
  s.textContent = text;
  s.className = "status" + (kind ? " " + kind : "");
}

/** Keychain injects window.hive_keychain asynchronously: poll before giving up. */
export function waitForKeychain(ms = 2500): Promise<any | null> {
  return new Promise((resolve) => {
    const start = Date.now();
    const tick = () => {
      const kc = (window as any).hive_keychain;
      if (kc) return resolve(kc);
      if (Date.now() - start > ms) return resolve(null);
      setTimeout(tick, 100);
    };
    tick();
  });
}

export async function postJson<T = any>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}
