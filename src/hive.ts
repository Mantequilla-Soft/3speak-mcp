import { cryptoUtils, Signature } from "@hiveio/dhive";
import { cached, fetchJson, UpstreamError } from "./http.js";
import { config } from "./config.js";
import { log } from "./log.js";

// JSON-RPC client over the public Hive nodes with failover. A node that fails a
// bridge.* call is skipped for bridge calls for a while: some nodes run hived
// without hivemind and every bridge call fails on them.

type NodeState = { url: string; downUntil: number; bridgeDownUntil: number };
const nodes: NodeState[] = config.hiveNodes.map((url) => ({ url, downUntil: 0, bridgeDownUntil: 0 }));
let preferred = 0;

export class HiveRpcError extends Error {}

function isNodeProblem(msg: string): boolean {
  return /could not find api|method not found|not enabled|internal error|bad gateway|timeout|unavailable|hivemind/i.test(msg);
}

export async function hiveCall<T = any>(method: string, params: unknown): Promise<T> {
  const isBridge = method.startsWith("bridge.");
  const now = Date.now();
  let lastErr: unknown;
  for (let i = 0; i < nodes.length; i++) {
    const idx = (preferred + i) % nodes.length;
    const node = nodes[idx];
    const skipping = node.downUntil > now || (isBridge && node.bridgeDownUntil > now);
    if (skipping && i < nodes.length - 1) continue;
    try {
      const body = await fetchJson<any>(node.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      if (body.error) {
        const msg = String(body.error.message || JSON.stringify(body.error));
        if (isNodeProblem(msg)) {
          if (isBridge) node.bridgeDownUntil = now + 5 * 60_000;
          else node.downUntil = now + 60_000;
          lastErr = new HiveRpcError(`${node.url}: ${msg}`);
          continue;
        }
        throw new HiveRpcError(msg);
      }
      preferred = idx;
      return body.result as T;
    } catch (e) {
      if (e instanceof HiveRpcError && !isNodeProblem(e.message)) throw e;
      node.downUntil = now + 30_000;
      lastErr = e;
      log.warn("hive node failed", { node: node.url, method, err: String((e as Error).message) });
    }
  }
  throw lastErr instanceof Error ? lastErr : new UpstreamError("all Hive nodes failed");
}

export function nodeStatus() {
  const now = Date.now();
  return nodes.map((n) => ({ url: n.url, up: n.downUntil <= now, bridge: n.bridgeDownUntil <= now }));
}

// --- accounts -------------------------------------------------------------

const NAME_RE = /^(?=.{3,16}$)[a-z][a-z0-9-]*[a-z0-9](\.[a-z][a-z0-9-]*[a-z0-9])*$/;

export function normalizeAccountName(input: string): string | null {
  const name = String(input || "").trim().replace(/^@/, "").toLowerCase();
  if (!NAME_RE.test(name)) return null;
  // every dot-separated segment must be at least 3 chars
  if (name.split(".").some((s) => s.length < 3)) return null;
  return name;
}

export type HiveAccount = {
  name: string;
  balance: string;
  hbd_balance: string;
  posting: { weight_threshold: number; key_auths: [string, number][]; account_auths: [string, number][] };
  posting_json_metadata?: string;
  json_metadata?: string;
};

export async function getAccount(name: string, fresh = false): Promise<HiveAccount | null> {
  const load = async () => {
    const res = await hiveCall<HiveAccount[]>("condenser_api.get_accounts", [[name]]);
    return res[0] ?? null;
  };
  return fresh ? load() : cached(`acct:${name}`, 30_000, load);
}

export function parseAsset(s: string): { amount: number; symbol: string } {
  const [a, sym] = String(s).trim().split(/\s+/);
  return { amount: Number(a), symbol: sym };
}

// --- signatures -----------------------------------------------------------

/**
 * Checks that `signature` is a signature of sha256(message) made by one of the
 * account's current posting keys (the way Keychain's requestSignBuffer and
 * HiveAuth challenges sign). Account authorities (apps granted posting) are
 * deliberately not accepted.
 */
export async function verifyPostingSignature(account: string, message: string, signature: string): Promise<boolean> {
  let recovered: string;
  try {
    recovered = Signature.fromString(signature).recover(cryptoUtils.sha256(message)).toString();
  } catch {
    return false;
  }
  const acct = await getAccount(account, true);
  if (!acct) return false;
  const threshold = acct.posting.weight_threshold;
  return acct.posting.key_auths.some(([key, weight]) => key === recovered && weight >= threshold);
}

// --- posts ----------------------------------------------------------------

export type BridgePost = {
  author: string;
  permlink: string;
  title: string;
  created: string;
  json_metadata: any;
  children: number;
  payout: number;
  net_votes?: number;
  stats?: { total_votes?: number };
};

export function is3SpeakPost(p: BridgePost): boolean {
  const md = p.json_metadata || {};
  const app = String(md.app || "");
  if (app.startsWith("3speak")) return true;
  if (md.video?.info?.platform === "3speak") return true;
  if (typeof md.video?.url === "string" && md.video.url.startsWith("https://play.3speak.tv/")) return true;
  return false;
}

export async function getAccountPosts(account: string, limit: number, start?: { author: string; permlink: string }) {
  const params: any = { sort: "posts", account, limit: Math.min(limit, 20), observer: "" };
  if (start) {
    params.start_author = start.author;
    params.start_permlink = start.permlink;
  }
  return hiveCall<BridgePost[]>("bridge.get_account_posts", params);
}

// --- account history (used to confirm signed actions) -----------------------

// operation ids: vote=0, comment=1, transfer=2, custom_json=18
const OP_FILTER_LOW = (1 << 0) | (1 << 1) | (1 << 2) | (1 << 18);

export type HistoryEntry = { trx_id: string; block: number; timestamp: string; op: [string, any] };

export async function getRecentOps(account: string, limit = 50): Promise<HistoryEntry[]> {
  const res = await hiveCall<[number, HistoryEntry][]>("condenser_api.get_account_history", [
    account,
    -1,
    limit,
    OP_FILTER_LOW,
    0,
  ]);
  return res.map(([, e]) => e);
}

// --- post stats (votes, comments, rewards) -----------------------------------------

export type PostStats = {
  votes: number;
  comments: number;
  /** total post value in HBD: pending if not paid out yet, else author + curators */
  payout_hbd: number;
  paid_out: boolean;
  payout_at: string | null;
  top_voters: string[];
  beneficiaries: { account: string; percent: number }[];
};

export async function getPostStats(author: string, permlink: string): Promise<PostStats | null> {
  return cached(`stats:${author}/${permlink}`, 60_000, async () => {
    const p = await hiveCall<any>("bridge.get_post", { author, permlink, observer: "" }).catch((e) => {
      if (e instanceof HiveRpcError) return null; // post not found
      throw e;
    });
    if (!p || p.author !== author) return null;
    const votes: { voter: string; rshares: number | string }[] = p.active_votes || [];
    return {
      votes: p.stats?.total_votes ?? votes.length,
      comments: p.children ?? 0,
      payout_hbd: Number(p.payout) || 0,
      paid_out: !!p.is_paidout,
      payout_at: p.payout_at ? p.payout_at + "Z" : null,
      top_voters: [...votes]
        .sort((a, b) => Number(b.rshares) - Number(a.rshares))
        .filter((v) => Number(v.rshares) > 0)
        .slice(0, 5)
        .map((v) => v.voter),
      beneficiaries: (p.beneficiaries || []).map((b: any) => ({ account: b.account, percent: b.weight / 100 })),
    };
  });
}
