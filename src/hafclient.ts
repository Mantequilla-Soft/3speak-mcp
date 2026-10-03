import { cached, fetchJson } from "./http.js";
import { UserError } from "./timerange.js";

// Low-level client for the HAF REST APIs (hafah-api, balance-api, hafbe-api)
// on public nodes, with failover and caching.

const BASES = (process.env.HAF_NODES || "https://api.hive.blog,https://api.syncad.com").split(",").map((s) => s.trim().replace(/\/+$/, ""));
let preferred = 0;

export async function haf<T = any>(path: string, ttlMs = 60_000): Promise<T> {
  return cached(`haf:${path}`, ttlMs, async () => {
    let last: unknown;
    for (let i = 0; i < BASES.length; i++) {
      const idx = (preferred + i) % BASES.length;
      try {
        const r = await fetchJson<T>(BASES[idx] + path, {}, 20_000);
        preferred = idx;
        return r;
      } catch (e) {
        last = e;
      }
    }
    throw last;
  });
}

// ---- helpers -----------------------------------------------------------------------

/** NAI asset object or legacy string to { amount, symbol } with HP for VESTS when asked. */
export function naiAmount(a: any): { amount: number; symbol: string } {
  if (a && typeof a === "object" && "nai" in a) {
    const symbol = a.nai === "@@000000021" ? "HIVE" : a.nai === "@@000000013" ? "HBD" : "VESTS";
    return { amount: Number(a.amount) / 10 ** a.precision, symbol };
  }
  if (typeof a === "string") {
    const [x, s] = a.split(" ");
    return { amount: Number(x), symbol: s };
  }
  return { amount: 0, symbol: "?" };
}

export const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

let opTypeCache: { byName: Map<string, number>; byId: Map<number, string> } | null = null;

export async function opTypes() {
  if (opTypeCache) return opTypeCache;
  const list = await haf<{ op_type_id: number; operation_name: string }[]>("/hafah-api/operation-types?partial-operation-name=", 86400_000);
  const byName = new Map<string, number>();
  const byId = new Map<number, string>();
  for (const t of list) {
    const short = t.operation_name.replace(/_operation$/, "");
    byName.set(short, t.op_type_id);
    byId.set(t.op_type_id, short);
  }
  opTypeCache = { byName, byId };
  return opTypeCache;
}

export async function opTypeIds(names: string[]): Promise<number[]> {
  const { byName } = await opTypes();
  return names.map((n) => {
    const id = byName.get(n.replace(/_operation$/, "").trim());
    if (id === undefined) throw new UserError(`Unknown operation type "${n}". Known: ${[...byName.keys()].join(", ")}`);
    return id;
  });
}

/** Block number at a time, from the head block and 3 s blocks (exact to a few blocks). */
export async function blockAt(t: Date): Promise<number> {
  const head = await haf<number>("/hafah-api/headblock", 3000);
  const hdr = await haf<{ timestamp: string }>(`/hafah-api/blocks/${head}/header`, 3000);
  const headMs = Date.parse(hdr.timestamp + "Z");
  return Math.max(1, Math.min(head, head - Math.round((headMs - t.getTime()) / 3000)));
}

