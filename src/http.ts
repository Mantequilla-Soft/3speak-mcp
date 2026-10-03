import { config } from "./config.js";

// Small TTL cache with in-flight de-duplication. The checker can be slow, so
// identical requests within the TTL share one upstream call.
type Entry = { at: number; value: Promise<unknown> };
const cache = new Map<string, Entry>();
const MAX_ENTRIES = 2000;

export async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < ttlMs) return hit.value as Promise<T>;
  const value = fn();
  cache.set(key, { at: now, value });
  // Failed calls must not stick in the cache.
  value.catch(() => {
    if (cache.get(key)?.value === value) cache.delete(key);
  });
  if (cache.size > MAX_ENTRIES) {
    for (const [k, e] of cache) {
      if (now - e.at >= ttlMs || cache.size > MAX_ENTRIES) cache.delete(k);
      if (cache.size <= MAX_ENTRIES * 0.8) break;
    }
  }
  return value;
}

export class UpstreamError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export async function fetchJson<T = any>(url: string, init: RequestInit = {}, timeoutMs = config.httpTimeoutMs): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { accept: "application/json", "user-agent": "3speak-mcp/" + config.version, ...(init.headers || {}) },
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((e) => {
    throw new UpstreamError(e?.name === "TimeoutError" ? `timeout after ${timeoutMs} ms` : String(e?.message || e));
  });
  if (!res.ok) throw new UpstreamError(`HTTP ${res.status}`, res.status);
  return (await res.json()) as T;
}
