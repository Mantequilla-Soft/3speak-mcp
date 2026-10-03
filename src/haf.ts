import { scanHistory, vestsToHp } from "./chain.js";
import { blockAt, haf, naiAmount, opTypeIds, opTypes, round } from "./hafclient.js";
import { UserError } from "./timerange.js";

// HAF REST APIs (hafah-api, balance-api, hafbe-api) on public nodes:
// chain-wide queries the classic node APIs cannot answer, e.g. rich lists,
// all operations of a type in a time range, daily/monthly chain statistics.

// ---- rich list ------------------------------------------------------------------------

export async function richList(asset: "HIVE" | "HBD" | "HP", where: "liquid" | "savings", page: number, pageSize: number) {
  const coin = asset === "HP" ? "VESTS" : asset;
  const type = where === "savings" && asset !== "HP" ? "savings_balance" : "balance";
  const r = await haf<any>(`/balance-api/top-holders?coin-type=${coin}&balance-type=${type}&page=${page}&page-size=${pageSize}`, 300_000);
  const holders = await Promise.all(
    (r.holders_result || []).map(async (h: any) => ({
      rank: h.rank,
      account: h.account,
      amount: asset === "HP" ? Math.round(await vestsToHp(Number(h.value) / 1e6)) : round(Number(h.value) / 1000),
    })),
  );
  return { asset, where: asset === "HP" ? "own Hive Power (not counting delegations)" : where, total_accounts: r.total_accounts, page, holders };
}

// ---- operations in a time range ---------------------------------------------------------

export type OpRow = { timestamp: string; block: number; trx_id: string; type: string; value: any };

/**
 * All operations of the given types between two times (chain-wide, or only
 * those touching `account`), oldest first, up to `maxOps`. Walks the range in
 * 2000-block slices (the API limit), 4 slices at a time.
 */
/** Every account name appearing as a string value in an operation (any field, nested). */
export function accountsIn(v: unknown, out = new Set<string>()): Set<string> {
  if (typeof v === "string") {
    if (/^[a-z][a-z0-9.-]{2,15}$/.test(v)) out.add(v);
  } else if (Array.isArray(v)) v.forEach((x) => accountsIn(x, out));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      if (k === "json") {
        // custom_json payloads (follows, reblogs) name accounts inside a JSON string
        try {
          accountsIn(JSON.parse(String(x)), out);
        } catch {
          /* not JSON */
        }
      } else if (!["memo", "permlink", "parent_permlink", "body", "title", "json_metadata", "id"].includes(k)) accountsIn(x, out);
    }
  }
  return out;
}

export type OpFilter = (o: OpRow) => boolean;

// Tool calls must answer well within the client's timeout (Claude gives up
// after roughly 30-60 s): chain-wide scans stop after this and say so.
const SCAN_BUDGET_MS = 20_000;

/** Few accounts: read each account's own history (fast) instead of scanning the chain. */
async function opsForAccounts(ids: number[], from: Date, to: Date, maxOps: number, accounts: Set<string>, filter?: OpFilter) {
  const seen = new Set<string>();
  const rows: OpRow[] = [];
  let partial = false;
  const fromBlock = await blockAt(from);
  const toBlock = await blockAt(to);
  for (const account of accounts) {
    // an account that does not exist makes hafah answer with an error: skip it
    const scan = await scanHistory(account, from, to, { types: ids, raw: true, maxPages: 20 }).catch(() => null);
    if (!scan) continue;
    if (!scan.complete) partial = true;
    for (const e of scan.ops) {
      const row: OpRow = { timestamp: e.timestamp + "Z", block: e.block, trx_id: e.trx_id, type: e.op[0], value: e.op[1] };
      // the same op shows up in the history of every account it touches
      const key = `${row.trx_id}:${row.block}:${row.type}:${JSON.stringify(row.value)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (filter && !filter(row)) continue;
      rows.push(row);
    }
  }
  rows.sort((x, y) => x.block - y.block);
  return { from_block: fromBlock, to_block: toBlock, ops: rows.slice(-maxOps), truncated: partial || rows.length > maxOps, timed_out: false, covered_from: null as string | null };
}

export async function operationsInRange(types: string[], from: Date, to: Date, maxOps: number, accounts?: Set<string>, filter?: OpFilter) {
  const ids = await opTypeIds(types);
  if (accounts?.size && accounts.size <= 25) return opsForAccounts(ids, from, to, maxOps, accounts, filter);
  const deadline = Date.now() + SCAN_BUDGET_MS;
  let timedOut = false;
  const fromBlock = await blockAt(from);
  const toBlock = await blockAt(to);
  if (toBlock - fromBlock > 28800 * 31) throw new UserError("Time range too long for listing single operations: at most 31 days. Use hive_chain_stats for longer periods.");
  const slices: [number, number][] = [];
  for (let b = fromBlock; b <= toBlock; b += 2000) slices.push([b, Math.min(b + 1999, toBlock)]);
  // newest first: if the time budget runs out, the recent part is complete
  slices.reverse();
  const results: OpRow[][] = new Array(slices.length);
  let total = 0;
  let truncated = false;
  let next = 0;
  const worker = async () => {
    while (next < slices.length && !truncated) {
      if (Date.now() > deadline) {
        timedOut = true;
        return;
      }
      const i = next++;
      const [a, b] = slices[i];
      const rows: OpRow[] = [];
      let begin: string | undefined;
      let start = a;
      for (;;) {
        const q = `from-block=${start}&to-block=${b}&operation-types=${ids.join(",")}&page-size=10000${begin ? `&operation-begin=${begin}` : ""}`;
        const r = await haf<any>(`/hafah-api/operations?${q}`, 600_000);
        for (const o of r.ops || []) {
          const v = o.op?.value ?? {};
          if (accounts?.size) {
            const involved = accountsIn(v);
            if (![...involved].some((a) => accounts.has(a))) continue;
          }
          const row: OpRow = { timestamp: o.timestamp + "Z", block: o.block, trx_id: o.trx_id, type: String(o.op?.type || "").replace(/_operation$/, ""), value: v };
          if (filter && !filter(row)) continue;
          rows.push(row);
        }
        if ((r.ops || []).length < 10000 || !r.next_operation_begin || r.next_block_range_begin > b) break;
        begin = r.next_operation_begin;
        start = r.next_block_range_begin;
      }
      results[i] = rows;
      total += rows.length;
      if (total >= maxOps) truncated = true;
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, slices.length) }, worker));
  const all = results.filter(Boolean).flat().sort((x, y) => x.block - y.block);
  // covered = the contiguous newest slices that finished
  let coveredFromBlock = toBlock;
  for (let i = 0; i < slices.length && results[i]; i++) coveredFromBlock = slices[i][0];
  const coveredFrom = new Date(to.getTime() - (toBlock - coveredFromBlock) * 3000).toISOString();
  const kept = all.length > maxOps ? all.slice(-maxOps) : all;
  return { from_block: fromBlock, to_block: toBlock, ops: kept, truncated: truncated || timedOut || all.length > maxOps, timed_out: timedOut, covered_from: timedOut ? coveredFrom : null };
}

const ACCOUNT_KEYS = ["from", "account", "voter", "author", "creator", "owner", "delegator", "curator", "producer", "follower"];

/** For a list of accounts: which ones appear in the operations, with counts and amounts. */
export async function perListedAccount(ops: OpRow[], accounts: Set<string>) {
  const m = new Map<string, { count: number; sums: Record<string, number>; roles: Set<string> }>();
  for (const o of ops) {
    const amountField = ["amount", "vesting_shares", "reward", "hbd_payout", "hive_payout", "vesting_payout", "payment"].find((k) => o.value[k] && typeof o.value[k] === "object");
    const amt = amountField ? naiAmount(o.value[amountField]) : null;
    const value = amt ? (amt.symbol === "VESTS" ? await vestsToHp(amt.amount) : amt.amount) : 0;
    const sym = amt ? (amt.symbol === "VESTS" ? "HP" : amt.symbol) : null;
    for (const a of accountsIn(o.value)) {
      if (!accounts.has(a)) continue;
      const e = m.get(a) ?? { count: 0, sums: {}, roles: new Set<string>() };
      e.count++;
      for (const [k, x] of Object.entries(o.value)) if (x === a) e.roles.add(k);
      if (sym) e.sums[sym] = (e.sums[sym] ?? 0) + value;
      m.set(a, e);
    }
  }
  const matched = [...m.entries()]
    .map(([account, e]) => ({ account, count: e.count, roles: [...e.roles], ...Object.fromEntries(Object.entries(e.sums).map(([k, v]) => [k, round(v)])) }))
    .sort((x: any, y: any) => {
      const k = Object.keys(x).find((key) => !["account", "count", "roles"].includes(key));
      return (k ? (y[k] ?? 0) - (x[k] ?? 0) : 0) || y.count - x.count;
    });
  return { matched, not_matched: [...accounts].filter((a) => !m.has(a)) };
}

/** Totals for a list of operations: count per type, sums per asset, top accounts. */
export async function summarizeOps(ops: OpRow[]) {
  const perType: Record<string, number> = {};
  const sums: Record<string, number> = {};
  const byAccount = new Map<string, { count: number; sums: Record<string, number> }>();
  for (const o of ops) {
    perType[o.type] = (perType[o.type] ?? 0) + 1;
    const key = ACCOUNT_KEYS.find((k) => typeof o.value[k] === "string") ?? null;
    const acct = key ? o.value[key] : (o.value.required_posting_auths?.[0] ?? o.value.required_auths?.[0] ?? null);
    const amountField = ["amount", "vesting_shares", "reward", "hbd_payout", "hive_payout", "vesting_payout", "payment"].find((k) => o.value[k] && typeof o.value[k] === "object");
    const entry = acct ? (byAccount.get(acct) ?? { count: 0, sums: {} }) : null;
    if (entry) entry.count++;
    if (amountField) {
      const { amount, symbol } = naiAmount(o.value[amountField]);
      const s = symbol === "VESTS" ? "HP" : symbol;
      const v = symbol === "VESTS" ? await vestsToHp(amount) : amount;
      sums[s] = (sums[s] ?? 0) + v;
      if (entry) entry.sums[s] = (entry.sums[s] ?? 0) + v;
    }
    if (entry && acct) byAccount.set(acct, entry);
  }
  const mainAsset = Object.keys(sums)[0];
  const top = [...byAccount.entries()]
    .sort((a, b) => (mainAsset ? (b[1].sums[mainAsset] ?? 0) - (a[1].sums[mainAsset] ?? 0) : 0) || b[1].count - a[1].count)
    .slice(0, 20)
    .map(([account, v]) => ({ account, count: v.count, ...Object.fromEntries(Object.entries(v.sums).map(([k, x]) => [k, round(x)])) }));
  return {
    count: ops.length,
    per_type: perType,
    totals: Object.fromEntries(Object.entries(sums).map(([k, v]) => [k, round(v)])),
    unique_accounts: byAccount.size,
    top_accounts: top,
  };
}

/** Compact op for display: amounts as "1.000 HIVE", VESTS left as is. */
export function compactOp(o: OpRow): Record<string, unknown> {
  const out: Record<string, unknown> = { time: o.timestamp, type: o.type };
  for (const [k, v] of Object.entries(o.value)) {
    if (v && typeof v === "object" && "nai" in (v as any)) {
      const { amount, symbol } = naiAmount(v);
      out[k] = `${amount} ${symbol}`;
    } else if (typeof v === "string" && v.length > 200) out[k] = v.slice(0, 200) + "…";
    else out[k] = v;
  }
  out.trx = o.trx_id;
  return out;
}

// ---- aggregated chain statistics ----------------------------------------------------------

export type Granularity = "daily" | "monthly" | "yearly";

function periodOf(d: Date, g: Granularity): string {
  const iso = d.toISOString();
  return g === "daily" ? iso.slice(0, 10) : g === "monthly" ? iso.slice(0, 7) : iso.slice(0, 4);
}

/**
 * The two APIs date their buckets differently: hafbe-api by the bucket END
 * (plus a running bucket stamped with the current time), balance-api by the
 * bucket START. Both become the period the numbers cover, e.g. "2026-10-02".
 */
function relabel(rows: any[], g: Granularity, style: "end" | "start", from: Date, to: Date) {
  const now = periodOf(new Date(), g);
  const out = rows.map((r) => {
    const d = new Date(String(r.date).endsWith("Z") ? r.date : r.date + "Z");
    const atMidnight = /T00:00:00(\.0+)?Z?$/.test(String(r.date));
    const period = style === "end" && atMidnight ? periodOf(new Date(d.getTime() - 1), g) : periodOf(d, g);
    return { ...r, date: period, ...(period === now ? { partial: true } : {}) };
  });
  const lo = periodOf(from, g);
  const hi = periodOf(to, g);
  const seen = new Set<string>();
  return out.filter((r) => r.date >= lo && r.date <= hi && !seen.has(r.date) && seen.add(r.date));
}

export async function chainStats(kind: string, granularity: Granularity, from: Date, to: Date, opNames?: string[]) {
  const rows = await chainStatsRaw(kind, granularity, from, to, opNames);
  const style = ["operations", "transactions", "new_accounts", "hbd"].includes(kind) ? "end" : "start";
  return relabel(rows, granularity, style, from, to);
}

async function chainStatsRaw(kind: string, granularity: Granularity, from: Date, to: Date, opNames?: string[]): Promise<any[]> {
  // one extra bucket on each side so relabelled edges are complete
  const pad = granularity === "daily" ? 86400_000 : granularity === "monthly" ? 31 * 86400_000 : 366 * 86400_000;
  const fromBlock = await blockAt(new Date(from.getTime() - pad));
  const toBlock = await blockAt(new Date(Math.min(Date.now(), to.getTime() + pad)));
  const range = `granularity=${granularity}&direction=asc&from-block=${fromBlock}&to-block=${toBlock}`;
  switch (kind) {
    case "operations": {
      const { byId } = await opTypes();
      const ids = opNames?.length ? await opTypeIds(opNames) : [];
      const r = await haf<any[]>(`/hafbe-api/operation-type-statistics?${range}${ids.length ? `&op-types=${ids.join(",")}` : ""}`, 300_000);
      return r.map((row) => ({
        date: row.date,
        transactions: row.total_transactions,
        operations: row.total_operations,
        ...Object.fromEntries((row.operations || []).map((o: any) => [byId.get(o.op_type_id) ?? `op${o.op_type_id}`, o.op_count])),
      }));
    }
    case "transactions":
      return haf<any[]>(`/hafbe-api/transaction-statistics?${range}`, 300_000);
    case "new_accounts": {
      const r = await haf<any[]>(`/hafbe-api/total_wallet_addresses?${range}`, 300_000);
      return r.map((x) => ({ date: x.date, new_accounts: x.new_wallets, total_accounts: x.total_wallets }));
    }
    case "power_ups_downs": {
      const r = await haf<any[]>(`/balance-api/vesting-stats?${range}`, 300_000);
      return Promise.all(
        r.map(async (x) => ({
          date: x.date,
          power_ups: x.power_up_count,
          power_up_hive: round(naiAmount(x.power_up_hive).amount),
          power_downs_started: x.power_down_init_count,
          power_down_started_hp: Math.round(await vestsToHp(naiAmount(x.power_down_init_vests).amount)),
          power_down_payouts: x.power_down_fill_count,
          power_down_paid_hive: round(naiAmount(x.power_down_fill_hive).amount),
        })),
      );
    }
    case "transfers_hive":
    case "transfers_hbd": {
      const coin = kind === "transfers_hive" ? "HIVE" : "HBD";
      const r = await haf<any[]>(`/balance-api/transfer-statistics?coin-type=${coin}&${range}`, 300_000);
      return r.map((x) => {
        const row: Record<string, unknown> = { date: String(x.date) };
        for (const [k, v] of Object.entries(x)) if (k !== "date") row[k] = v && typeof v === "object" && "nai" in (v as any) ? round(naiAmount(v).amount) : v;
        return row;
      });
    }
    case "hbd": {
      // snapshots at the bucket end; amounts in thousandths
      const r = await haf<any[]>(`/hafbe-api/hbd/status?${range}`, 300_000);
      return r.map((x) => ({
        date: x.period,
        hbd_supply: round(Number(x.hbd_supply) / 1000),
        virtual_supply_hive: round(Number(x.virtual_supply) / 1000),
        debt_ratio_percent: Number(x.debt_ratio_pct),
        hbd_savings_interest_percent: Number(x.hbd_interest_rate) / 100,
      }));
    }
  }
  throw new UserError(`Unknown statistic "${kind}"`);
}

// ---- one account's wallet ---------------------------------------------------------------------

export async function accountWallet(account: string, months: number) {
  const [bal, dels, rec] = await Promise.all([
    haf<any>(`/balance-api/accounts/${account}/balances`, 30_000),
    haf<any>(`/balance-api/accounts/${account}/delegations`, 30_000).catch(() => null),
    haf<any>(`/balance-api/accounts/${account}/recurrent-transfers`, 30_000).catch(() => null),
  ]);
  const hp = async (vests: string | number) => round(await vestsToHp(Number(vests) / 1e6));
  const history = async (coin: "HIVE" | "HBD" | "VESTS") => {
    const r = await haf<any[]>(`/balance-api/accounts/${account}/aggregated-history?coin-type=${coin}&granularity=monthly&direction=desc`, 600_000);
    return Promise.all(
      r.slice(0, months).map(async (x) => {
        const conv = async (v: string) => (coin === "VESTS" ? await hp(v) : round(Number(v) / 1000));
        return { month: x.date.slice(0, 7), balance: await conv(x.balance.balance), savings: coin === "VESTS" ? undefined : await conv(x.balance.savings_balance) };
      }),
    );
  };
  const [hiveH, hbdH, hpH] = await Promise.all([history("HIVE"), history("HBD"), history("VESTS")]);
  return {
    account,
    hive: round(bal.hive_balance / 1000),
    hbd: round(bal.hbd_balance / 1000),
    hive_savings: round(bal.hive_savings / 1000),
    hbd_savings: round(bal.hbd_savings / 1000),
    hp_own: await hp(bal.vesting_shares),
    hp_delegated_out: await hp(bal.delegated_vests),
    hp_received: await hp(bal.received_vests),
    powering_down_per_week_hp: await hp(bal.vesting_withdraw_rate),
    lifetime_curation_rewards_hp: round(Number(bal.curation_rewards) / 1000),
    lifetime_author_rewards_hp: round(Number(bal.posting_rewards) / 1000),
    delegations_out: (dels?.outgoing_delegations || []).length ? await Promise.all((dels.outgoing_delegations || []).slice(0, 50).map(async (d: any) => ({ to: d.delegatee, hp: await hp(d.amount) }))) : [],
    delegations_in: (dels?.incoming_delegations || []).length ? await Promise.all((dels.incoming_delegations || []).slice(0, 50).map(async (d: any) => ({ from: d.delegator, hp: await hp(d.amount) }))) : [],
    recurrent_transfers: (rec?.outgoing_recurrent_transfers || []).slice(0, 50),
    monthly_history: hiveH.map((h, i) => ({ month: h.month, hive: h.balance, hive_savings: h.savings, hbd: hbdH[i]?.balance, hbd_savings: hbdH[i]?.savings, hp: hpH[i]?.balance })),
  };
}

// ---- smart filters --------------------------------------------------------------------

const AMOUNT_FIELDS = ["amount", "vesting_shares", "reward", "hbd_payout", "hive_payout", "vesting_payout", "payment", "daily_pay"];

/** The main amount of an op: { value, symbol } with VESTS as HP (sync, using a cached ratio). */
export function mainAmount(o: OpRow, vestsPerHp: number): { value: number; symbol: string } | null {
  const f = AMOUNT_FIELDS.find((k) => o.value[k] && typeof o.value[k] === "object");
  if (!f) return null;
  const { amount, symbol } = naiAmount(o.value[f]);
  return symbol === "VESTS" ? { value: amount / vestsPerHp, symbol: "HP" } : { value: amount, symbol };
}

export async function vestsPerHp(): Promise<number> {
  return 1 / (await vestsToHp(1));
}

export type SmartFilter = {
  min_amount?: number;
  max_amount?: number;
  asset?: "HIVE" | "HBD" | "HP";
  where?: Record<string, string | number | boolean>;
  self?: "only" | "exclude";
  text_contains?: string;
};

/** Builds a predicate from the smart filter options (all must match). */
export async function buildFilter(f: SmartFilter): Promise<OpFilter | undefined> {
  const active = f.min_amount != null || f.max_amount != null || f.asset || (f.where && Object.keys(f.where).length) || f.self || f.text_contains;
  if (!active) return undefined;
  const ratio = await vestsPerHp();
  const needle = f.text_contains?.toLowerCase();
  return (o) => {
    if (f.min_amount != null || f.max_amount != null || f.asset) {
      const a = mainAmount(o, ratio);
      if (!a) return false;
      if (f.asset && a.symbol !== f.asset) return false;
      if (f.min_amount != null && a.value < f.min_amount) return false;
      if (f.max_amount != null && a.value > f.max_amount) return false;
    }
    if (f.where) {
      for (const [k, want] of Object.entries(f.where)) {
        let got = o.value[k];
        if (got && typeof got === "object" && "nai" in got) got = naiAmount(got).amount;
        if (Array.isArray(got) ? !got.map(String).includes(String(want)) : String(got) !== String(want)) return false;
      }
    }
    if (f.self) {
      const a = o.value.from ?? o.value.delegator ?? o.value.creator;
      const b = o.value.to ?? o.value.delegatee ?? o.value.new_account_name;
      const same = a !== undefined && a === b;
      if (f.self === "only" ? !same : same) return false;
    }
    if (needle) {
      const hay = [o.value.memo, o.value.json, o.value.id, o.value.title, o.value.body].filter((x) => typeof x === "string").join("\n").toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  };
}

/** Groups operations by any field (or custom_json id / json action) with counts and amount sums. */
export async function groupOps(ops: OpRow[], field: string, limit = 50) {
  const ratio = await vestsPerHp();
  const m = new Map<string, { count: number; sums: Record<string, number> }>();
  for (const o of ops) {
    let key = o.value[field];
    if (key && typeof key === "object") key = "nai" in key ? `${naiAmount(key).amount} ${naiAmount(key).symbol}` : JSON.stringify(key);
    if (field === "json_action" && typeof o.value.json === "string") {
      try {
        const j = JSON.parse(o.value.json);
        key = Array.isArray(j) ? String(j[0]) : (j.action ?? j.type ?? j.op ?? "?");
      } catch {
        key = "?";
      }
    }
    const k = key === undefined || key === null || key === "" ? "(none)" : String(key);
    const e = m.get(k) ?? { count: 0, sums: {} };
    e.count++;
    const a = mainAmount(o, ratio);
    if (a) e.sums[a.symbol] = (e.sums[a.symbol] ?? 0) + a.value;
    m.set(k, e);
  }
  const rows = [...m.entries()].map(([key, e]) => ({ key, count: e.count, ...Object.fromEntries(Object.entries(e.sums).map(([s2, v]) => [s2, round(v)])) }));
  const amountKey = (r: any) => Object.keys(r).find((k) => !["key", "count"].includes(k));
  rows.sort((x: any, y: any) => {
    const k = amountKey(x) ?? amountKey(y);
    return (k ? (y[k] ?? 0) - (x[k] ?? 0) : 0) || y.count - x.count;
  });
  return { field, groups: rows.length, rows: rows.slice(0, limit) };
}

/** Sorts operations: newest (default), oldest or largest by main amount. */
export async function sortOps(ops: OpRow[], sort: "newest" | "oldest" | "largest"): Promise<OpRow[]> {
  if (sort === "oldest") return [...ops].sort((a, b) => a.block - b.block);
  if (sort === "newest") return [...ops].sort((a, b) => b.block - a.block);
  const ratio = await vestsPerHp();
  return [...ops].sort((a, b) => (mainAmount(b, ratio)?.value ?? 0) - (mainAmount(a, ratio)?.value ?? 0));
}
