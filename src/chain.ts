import { cached } from "./http.js";
import { hiveCall } from "./hive.js";
import { blockAt, haf } from "./hafclient.js";
import type { TimeRange } from "./timerange.js";

// Hive chain statistics from public node APIs: accounts, activity from
// account history, onboarding, follows, DHF proposals, witnesses.

// ---- units ------------------------------------------------------------------------

type Dgp = { fund: number; shares: number; time: string };

async function dgp(): Promise<Dgp> {
  return cached("dgp", 600_000, async () => {
    const d = await hiveCall<any>("condenser_api.get_dynamic_global_properties", []);
    return { fund: parseFloat(d.total_vesting_fund_hive), shares: parseFloat(d.total_vesting_shares), time: d.time };
  });
}

/** "123.456 VESTS" or a number of VESTS to HP. */
export async function vestsToHp(vests: string | number): Promise<number> {
  const v = typeof vests === "number" ? vests : parseFloat(vests);
  const d = await dgp();
  return (v * d.fund) / d.shares;
}

/** database_api vote totals are VESTS * 10^6 as an integer string. */
async function rawVotesToHp(raw: string | number): Promise<number> {
  return vestsToHp(Number(raw) / 1e6);
}

const amt = (a: unknown): number => (typeof a === "string" ? parseFloat(a) : a && typeof a === "object" && "amount" in (a as any) ? Number((a as any).amount) / 10 ** (a as any).precision : 0);
const sym = (a: unknown): string => (typeof a === "string" ? a.split(" ")[1] : (a as any)?.nai === "@@000000013" ? "HBD" : (a as any)?.nai === "@@000000021" ? "HIVE" : "VESTS");
const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

async function getAccounts(names: string[]): Promise<any[]> {
  const out: any[] = [];
  for (let i = 0; i < names.length; i += 100) out.push(...(await hiveCall<any[]>("condenser_api.get_accounts", [names.slice(i, i + 100)])));
  return out;
}

// ---- account history scan -----------------------------------------------------------

type HistOp = { trx_id: string; block: number; timestamp: string; op: [string, any] };

/** NAI asset objects to legacy "1.000 HIVE" strings so the counting code handles one format. */
function legacy(v: any): any {
  if (Array.isArray(v)) return v.map(legacy);
  if (v && typeof v === "object") {
    if ("nai" in v && "amount" in v) {
      const symbol = v.nai === "@@000000021" ? "HIVE" : v.nai === "@@000000013" ? "HBD" : "VESTS";
      return `${(Number(v.amount) / 10 ** v.precision).toFixed(v.precision)} ${symbol}`;
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, legacy(x)]));
  }
  return v;
}

/**
 * An account's operations between two times, from hafah (any period, also
 * long ago). Pages of 1000, newest pages first, at most `maxPages` pages; the
 * result says if older operations in the range were left out.
 */
export async function scanHistory(account: string, from: Date, to: Date, opts: { maxPages?: number; types?: number[]; raw?: boolean } = {}) {
  const maxPages = opts.maxPages ?? 40;
  const [fromBlock, toBlock] = await Promise.all([blockAt(from), blockAt(to)]);
  const base = `/hafah-api/accounts/${account}/operations?from-block=${fromBlock}&to-block=${toBlock}&page-size=1000${opts.types?.length ? `&operation-types=${opts.types.join(",")}` : ""}`;
  const first = await haf<any>(`${base}&page=1`, 300_000);
  const totalPages: number = first.total_pages || 0;
  const wanted: number[] = [];
  for (let p = totalPages; p >= 1 && wanted.length < maxPages; p--) wanted.push(p);
  const pages = new Map<number, any[]>();
  if (wanted.includes(1)) pages.set(1, first.operations_result || []);
  let next = 0;
  const todo = wanted.filter((p) => p !== 1);
  const worker = async () => {
    while (next < todo.length) {
      const p = todo[next++];
      const r = await haf<any>(`${base}&page=${p}`, 300_000);
      pages.set(p, r.operations_result || []);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, todo.length) }, worker));
  const ops: HistOp[] = [];
  for (const p of wanted) {
    for (const o of pages.get(p) || []) {
      ops.push({ trx_id: o.trx_id, block: o.block, timestamp: o.timestamp, op: [String(o.op.type).replace(/_operation$/, ""), opts.raw ? o.op.value : legacy(o.op.value)] });
    }
  }
  ops.sort((x, y) => y.block - x.block);
  const complete = wanted.length === totalPages;
  return { ops, complete, total_ops: first.total_operations ?? ops.length, oldest: ops.length ? ops[ops.length - 1].timestamp + "Z" : null, pages: wanted.length };
}

// op ids (Hive protocol order)
const OP = { account_create: 9, claim_account: 22, create_claimed_account: 23, account_create_with_delegation: 41 };

// ---- account overview ---------------------------------------------------------------

export async function accountOverview(name: string) {
  const [[a], profile, d] = await Promise.all([
    getAccounts([name]),
    hiveCall<any>("bridge.get_profile", { account: name, observer: "" }).catch(() => null),
    dgp(),
  ]);
  if (!a) return null;
  const own = parseFloat(a.vesting_shares);
  const delegatedOut = parseFloat(a.delegated_vesting_shares);
  const received = parseFloat(a.received_vesting_shares);
  const toHp = (v: number) => round((v * d.fund) / d.shares);
  const effective = own - delegatedOut + received;
  // voting mana regenerates linearly over 5 days
  const max = effective * 1e6;
  const elapsed = Date.now() / 1000 - a.voting_manabar.last_update_time;
  const mana = max > 0 ? Math.min(100, ((Number(a.voting_manabar.current_mana) + (max * elapsed) / 432000) / max) * 100) : 0;
  return {
    name,
    created: a.created + "Z",
    recovery_account: a.recovery_account,
    reputation: profile?.reputation ?? null,
    posts: a.post_count,
    followers: profile?.stats?.followers ?? null,
    following: profile?.stats?.following ?? null,
    hp_own: toHp(own),
    hp_delegated_out: toHp(delegatedOut),
    hp_received: toHp(received),
    hp_effective: toHp(effective),
    hp_powering_down_per_week: toHp(parseFloat(a.vesting_withdraw_rate)),
    hive: a.balance,
    hbd: a.hbd_balance,
    savings_hive: a.savings_balance,
    savings_hbd: a.savings_hbd_balance,
    voting_mana_percent: round(mana, 1),
    witness_votes: a.witness_votes as string[],
    proxy: a.proxy || null,
    last_post: a.last_post + "Z",
    last_vote: a.last_vote_time + "Z",
    profile_name: profile?.metadata?.profile?.name ?? null,
    about: profile?.metadata?.profile?.about ?? null,
  };
}

// ---- activity -----------------------------------------------------------------------

type Counter = Map<string, number>;
const bump = (m: Counter, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
const top = (m: Counter, n = 10) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([account, count]) => ({ account, count }));

export async function accountActivity(name: string, range: TimeRange) {
  const scan = await scanHistory(name, range.from, range.to, { maxPages: 40 });
  const posts = new Set<string>(), comments = new Set<string>(), commentsReceived = new Set<string>();
  const votesCastTo: Counter = new Map(), votesFrom: Counter = new Map(), commentersFrom: Counter = new Map(), opCounts: Counter = new Map();
  const daily = new Map<string, { posts: number; comments: number; votes_cast: number; votes_received: number; comments_received: number }>();
  const day = (ts: string) => {
    const k = ts.slice(0, 10);
    if (!daily.has(k)) daily.set(k, { posts: 0, comments: 0, votes_cast: 0, votes_received: 0, comments_received: 0 });
    return daily.get(k)!;
  };
  let votesCast = 0, votesReceived = 0, downvotesCast = 0, downvotesReceived = 0;
  let follows = 0, unfollows = 0, mutes = 0, reblogs = 0;
  const followed: string[] = [];
  const transfersIn: Record<string, number> = {}, transfersOut: Record<string, number> = {};
  let transfersInCount = 0, transfersOutCount = 0;
  const rewards = { author_hbd: 0, author_hive: 0, author_hp: 0, curation_hp: 0, beneficiary_hp: 0, beneficiary_hbd: 0, beneficiary_hive: 0, producer_hp: 0 };
  const witnessVotes: { witness: string; approve: boolean; at: string }[] = [];
  const proposalVotes: { proposals: number[]; approve: boolean; at: string }[] = [];
  const delegations: { to: string; hp: number; at: string }[] = [];
  const created: string[] = [];
  let claimed = 0;
  const d = await dgp();
  const hp = (v: string) => round((parseFloat(v) * d.fund) / d.shares);

  for (const e of scan.ops) {
    const [type, o] = e.op;
    bump(opCounts, type);
    switch (type) {
      case "comment": {
        const key = `${o.author}/${o.permlink}`;
        if (o.author === name) {
          if (o.parent_author === "") {
            if (!posts.has(key)) day(e.timestamp).posts++;
            posts.add(key);
          } else {
            if (!comments.has(key)) day(e.timestamp).comments++;
            comments.add(key);
          }
        } else if (o.parent_author === name) {
          if (!commentsReceived.has(key)) {
            day(e.timestamp).comments_received++;
            bump(commentersFrom, o.author);
          }
          commentsReceived.add(key);
        }
        break;
      }
      case "vote":
        if (o.voter === name) {
          if (o.weight < 0) downvotesCast++;
          else if (o.weight > 0) {
            votesCast++;
            bump(votesCastTo, o.author);
            day(e.timestamp).votes_cast++;
          }
        } else if (o.author === name) {
          if (o.weight < 0) downvotesReceived++;
          else if (o.weight > 0) {
            votesReceived++;
            bump(votesFrom, o.voter);
            day(e.timestamp).votes_received++;
          }
        }
        break;
      case "custom_json":
        if (o.id === "follow" && (o.required_posting_auths || []).includes(name)) {
          try {
            const [kind, body] = JSON.parse(o.json);
            if (kind === "reblog") reblogs++;
            else if (kind === "follow") {
              const what = body.what || [];
              if (what.includes("blog")) {
                follows++;
                if (followed.length < 50) followed.push(body.following);
              } else if (what.includes("ignore")) mutes++;
              else unfollows++;
            }
          } catch {
            /* malformed json */
          }
        }
        break;
      case "transfer":
      case "recurrent_transfer":
        if (o.to === name) {
          transfersInCount++;
          transfersIn[sym(o.amount)] = round((transfersIn[sym(o.amount)] ?? 0) + amt(o.amount));
        } else if (o.from === name) {
          transfersOutCount++;
          transfersOut[sym(o.amount)] = round((transfersOut[sym(o.amount)] ?? 0) + amt(o.amount));
        }
        break;
      case "author_reward":
        if (o.author === name) {
          rewards.author_hbd += amt(o.hbd_payout);
          rewards.author_hive += amt(o.hive_payout);
          rewards.author_hp += hp(o.vesting_payout);
        }
        break;
      case "curation_reward":
        if (o.curator === name) rewards.curation_hp += hp(o.reward);
        break;
      case "comment_benefactor_reward":
        if (o.benefactor === name) {
          rewards.beneficiary_hp += hp(o.vesting_payout);
          rewards.beneficiary_hbd += amt(o.hbd_payout);
          rewards.beneficiary_hive += amt(o.hive_payout);
        }
        break;
      case "producer_reward":
        if (o.producer === name) rewards.producer_hp += hp(o.vesting_shares);
        break;
      case "account_witness_vote":
        if (o.account === name) witnessVotes.push({ witness: o.witness, approve: o.approve, at: e.timestamp + "Z" });
        break;
      case "update_proposal_votes":
        if (o.voter === name) proposalVotes.push({ proposals: o.proposal_ids, approve: o.approve, at: e.timestamp + "Z" });
        break;
      case "delegate_vesting_shares":
        if (o.delegator === name) delegations.push({ to: o.delegatee, hp: hp(o.vesting_shares), at: e.timestamp + "Z" });
        break;
      case "create_claimed_account":
      case "account_create":
      case "account_create_with_delegation":
        if (o.creator === name) created.push(o.new_account_name);
        break;
      case "claim_account":
        if (o.creator === name) claimed++;
        break;
    }
  }
  for (const k of Object.keys(rewards) as (keyof typeof rewards)[]) rewards[k] = round(rewards[k]);
  return {
    account: name,
    range: range.label,
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    covered_from: scan.complete ? range.from.toISOString() : scan.oldest,
    complete: scan.complete,
    ops_scanned: scan.ops.length,
    ops_in_range: scan.total_ops,
    posts: posts.size,
    comments: comments.size,
    comments_received: commentsReceived.size,
    votes_cast: votesCast,
    downvotes_cast: downvotesCast,
    votes_received: votesReceived,
    downvotes_received: downvotesReceived,
    unique_accounts_voted: votesCastTo.size,
    unique_voters: votesFrom.size,
    top_voted: top(votesCastTo),
    top_voters: top(votesFrom),
    top_commenters: top(commentersFrom),
    follows,
    unfollows,
    mutes,
    reblogs,
    followed_sample: followed,
    transfers_in: { count: transfersInCount, ...transfersIn },
    transfers_out: { count: transfersOutCount, ...transfersOut },
    rewards,
    witness_votes: witnessVotes,
    proposal_votes: proposalVotes,
    delegations,
    accounts_created: created,
    account_tokens_claimed: claimed,
    daily: [...daily.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, v]) => ({ date, ...v })),
    op_counts: Object.fromEntries([...opCounts.entries()].sort((a, b) => b[1] - a[1])),
  };
}

// ---- onboarding ---------------------------------------------------------------------

export async function onboardedAccounts(creator: string, range: TimeRange) {
  const scan = await scanHistory(creator, range.from, range.to, {
    maxPages: 60,
    types: [OP.account_create, OP.claim_account, OP.create_claimed_account, OP.account_create_with_delegation],
  });
  const createdList: { name: string; at: string; method: string }[] = [];
  let claimed = 0;
  for (const e of scan.ops) {
    const [type, o] = e.op;
    if (type === "claim_account" && o.creator === creator) claimed++;
    else if (o.creator === creator && o.new_account_name) {
      createdList.push({ name: o.new_account_name, at: e.timestamp + "Z", method: type === "create_claimed_account" ? "claimed token" : "paid fee" });
    }
  }
  const accts = new Map((await getAccounts(createdList.map((c) => c.name))).map((a) => [a.name, a]));
  const now = Date.now();
  const rows = createdList.map((c) => {
    const a = accts.get(c.name);
    const lastPost = a?.last_post && !a.last_post.startsWith("1970") ? a.last_post + "Z" : null;
    const lastVote = a?.last_vote_time && !a.last_vote_time.startsWith("1970") ? a.last_vote_time + "Z" : null;
    const lastActive = [lastPost, lastVote].filter(Boolean).sort().pop() ?? null;
    return {
      ...c,
      recovery_account: a?.recovery_account ?? null,
      posts: a?.post_count ?? 0,
      last_active: lastActive,
      active_last_30d: lastActive ? now - Date.parse(lastActive) < 30 * 86400_000 : false,
    };
  });
  const perMonth: Record<string, number> = {};
  for (const r of rows) perMonth[r.at.slice(0, 7)] = (perMonth[r.at.slice(0, 7)] ?? 0) + 1;
  return {
    creator,
    range: range.label,
    complete: scan.complete,
    covered_from: scan.complete ? range.from.toISOString() : scan.oldest,
    created: rows.length,
    account_tokens_claimed: claimed,
    ever_posted: rows.filter((r) => r.posts > 0).length,
    active_last_30d: rows.filter((r) => r.active_last_30d).length,
    recovery_still_creator: rows.filter((r) => r.recovery_account === creator).length,
    per_month: perMonth,
    accounts: rows,
  };
}

// ---- follows --------------------------------------------------------------------------

/** Follow relations between an account's followers and followings (loads both lists, up to 20000 each). */
export async function followRelations(name: string, relation: "mutual" | "not_following_back" | "fans") {
  const [fol, ing] = await Promise.all([follows(name, "followers", 20000), follows(name, "following", 20000)]);
  const followers = new Set(fol.list);
  const following = new Set(ing.list);
  const list =
    relation === "mutual"
      ? fol.list.filter((a) => following.has(a))
      : relation === "not_following_back"
        ? ing.list.filter((a) => !followers.has(a))
        : fol.list.filter((a) => !following.has(a));
  return { account: name, followers: fol.followers, following: fol.following, relation, count: list.length, list };
}

export async function follows(name: string, type: "followers" | "following", limit: number) {
  const counts = await hiveCall<any>("condenser_api.get_follow_count", [name]);
  const method = type === "followers" ? "condenser_api.get_followers" : "condenser_api.get_following";
  const list: string[] = [];
  let start: string | null = null;
  while (list.length < limit) {
    const page: any[] = await hiveCall<any[]>(method, [name, start, "blog", Math.min(1000, limit - list.length + (start ? 1 : 0))]);
    const names = page.map((f) => (type === "followers" ? f.follower : f.following)).filter((n) => n !== start);
    if (!names.length) break;
    list.push(...names);
    start = names[names.length - 1];
    if (page.length < 1000) break;
  }
  return { account: name, followers: counts.follower_count, following: counts.following_count, type, list: list.slice(0, limit) };
}

// ---- DHF proposals -----------------------------------------------------------------------

export async function proposals(status: "votable" | "active" | "inactive" | "expired" | "all", limit: number) {
  const [res, ret, [fund]] = await Promise.all([
    hiveCall<any>("database_api.list_proposals", { start: [], limit: Math.min(limit, 200), order: "by_total_votes", order_direction: "descending", status }),
    hiveCall<any>("database_api.find_proposals", { proposal_ids: [0] }),
    getAccounts(["hive.fund"]),
  ]);
  const returnVotes = Number(ret.proposals?.[0]?.total_votes ?? 0);
  const now = Date.now();
  const list = await Promise.all(
    (res.proposals || []).map(async (p: any) => {
      const running = Date.parse(p.start_date + "Z") <= now && Date.parse(p.end_date + "Z") >= now;
      return {
        id: p.id,
        subject: p.subject,
        creator: p.creator,
        receiver: p.receiver,
        daily_pay_hbd: amt(p.daily_pay),
        start: p.start_date + "Z",
        end: p.end_date + "Z",
        votes_hp: Math.round(await rawVotesToHp(p.total_votes)),
        status: p.status,
        funded: p.id !== 0 && running && Number(p.total_votes) > returnVotes,
        link: `https://peakd.com/@${p.creator}/${p.permlink}`,
      };
    }),
  );
  return {
    treasury_hbd: fund?.hbd_balance ?? null,
    return_proposal_hp: Math.round(await rawVotesToHp(returnVotes)),
    funded_daily_total_hbd: round(list.filter((p) => p.funded).reduce((s, p) => s + p.daily_pay_hbd, 0)),
    proposals: list,
  };
}

/** Governance weight: own VESTS plus proxied VESTS (delegations do not count). */
function governanceVests(a: any): number {
  const proxied = (a.proxied_vsf_votes || []).reduce((s: number, v: any) => s + Number(v), 0) / 1e6;
  return parseFloat(a.vesting_shares) + proxied;
}

async function weighVoters(names: string[]) {
  const d = await dgp();
  const accts = await getAccounts(names);
  return accts
    .map((a) => ({ account: a.name, hp: Math.round((governanceVests(a) * d.fund) / d.shares), proxy: a.proxy || null }))
    .sort((x, y) => y.hp - x.hp);
}

export async function proposalVoters(id: number, maxVoters: number) {
  const names: string[] = [];
  let start: [number, string] = [id, ""];
  while (names.length < maxVoters) {
    const r = await hiveCall<any>("database_api.list_proposal_votes", { start, limit: 1000, order: "by_proposal_voter", order_direction: "ascending", status: "all" });
    const page = (r.proposal_votes || []).filter((v: any) => v.proposal.id === id);
    const fresh = page.map((v: any) => v.voter).filter((v: string) => v !== start[1]);
    names.push(...fresh);
    if (page.length < (r.proposal_votes || []).length || (r.proposal_votes || []).length < 1000 || !fresh.length) break;
    start = [id, names[names.length - 1]];
  }
  const voters = await weighVoters(names.slice(0, maxVoters));
  return { proposal_id: id, voters_counted: voters.length, truncated: names.length >= maxVoters, voters };
}

// ---- witnesses ----------------------------------------------------------------------------

const NULL_KEY = "STM1111111111111111111111111111111114T1Anm";

export async function witnessRanking(limit: number) {
  const list = await hiveCall<any[]>("condenser_api.get_witnesses_by_vote", ["", Math.min(limit, 100)]);
  return Promise.all(
    list.map(async (w, i) => ({
      rank: i + 1,
      owner: w.owner,
      votes_hp: Math.round(await rawVotesToHp(w.votes)),
      version: w.running_version,
      missed_blocks: w.total_missed,
      last_block: w.last_confirmed_block_num,
      hbd_feed: w.hbd_exchange_rate ? `${w.hbd_exchange_rate.base} / ${w.hbd_exchange_rate.quote}` : null,
      feed_updated: w.last_hbd_exchange_update ? w.last_hbd_exchange_update + "Z" : null,
      disabled: w.signing_key === NULL_KEY,
      url: w.url,
    })),
  );
}

export async function witnessVoters(witness: string, maxVoters: number) {
  const names: string[] = [];
  let start: [string, string] = [witness, ""];
  while (names.length < maxVoters) {
    const r = await hiveCall<any>("database_api.list_witness_votes", { start, limit: 1000, order: "by_witness_account" });
    const all = r.votes || [];
    const page = all.filter((v: any) => v.witness === witness).map((v: any) => v.account).filter((a: string) => a !== start[1]);
    names.push(...page);
    if (all.length < 1000 || all.some((v: any) => v.witness !== witness) || !page.length) break;
    start = [witness, names[names.length - 1]];
  }
  const voters = await weighVoters(names.slice(0, maxVoters));
  return { witness, voters_counted: voters.length, truncated: names.length >= maxVoters, total_hp: voters.reduce((s, v) => s + (v.proxy ? 0 : v.hp), 0), voters };
}

// ---- many accounts at once ------------------------------------------------------------

export type AccountsFilter = {
  min_hp?: number;
  max_hp?: number;
  created_after?: Date;
  created_before?: Date;
  active_within_days?: number;
  inactive_for_days?: number;
};

/** Key facts for up to 500 accounts in a few calls, with filters and sorting. */
export async function accountsOverview(names: string[], f: AccountsFilter, sort: "hp" | "created" | "last_active" | "posts" | "hive" | "hbd" | "name") {
  const d = await dgp();
  const toHp = (v: string) => (parseFloat(v) * d.fund) / d.shares;
  const now = Date.now();
  const rows = (await getAccounts(names)).map((a) => {
    const hpOwn = toHp(a.vesting_shares);
    const effective = hpOwn - toHp(a.delegated_vesting_shares) + toHp(a.received_vesting_shares);
    const lastPost = a.last_post?.startsWith("1970") ? null : a.last_post + "Z";
    const lastVote = a.last_vote_time?.startsWith("1970") ? null : a.last_vote_time + "Z";
    const lastActive = [lastPost, lastVote].filter(Boolean).sort().pop() ?? null;
    return {
      name: a.name as string,
      created: a.created + "Z",
      recovery_account: a.recovery_account as string,
      hp_own: Math.round(hpOwn * 1000) / 1000,
      hp_effective: Math.round(effective * 1000) / 1000,
      hive: parseFloat(a.balance),
      hbd: parseFloat(a.hbd_balance),
      savings_hbd: parseFloat(a.savings_hbd_balance),
      posts: a.post_count as number,
      last_post: lastPost,
      last_vote: lastVote,
      last_active: lastActive,
      days_since_active: lastActive ? Math.floor((now - Date.parse(lastActive)) / 86400_000) : null,
      powering_down: parseFloat(a.vesting_withdraw_rate) > 0,
      proxy: a.proxy || null,
    };
  });
  const missing = names.filter((n) => !rows.some((r) => r.name === n));
  const kept = rows.filter((r) => {
    if (f.min_hp != null && r.hp_own < f.min_hp) return false;
    if (f.max_hp != null && r.hp_own > f.max_hp) return false;
    if (f.created_after && Date.parse(r.created) < f.created_after.getTime()) return false;
    if (f.created_before && Date.parse(r.created) > f.created_before.getTime()) return false;
    if (f.active_within_days != null && (r.days_since_active == null || r.days_since_active > f.active_within_days)) return false;
    if (f.inactive_for_days != null && r.days_since_active != null && r.days_since_active < f.inactive_for_days) return false;
    return true;
  });
  const by: Record<string, (a: any, b: any) => number> = {
    hp: (a, b) => b.hp_own - a.hp_own,
    created: (a, b) => b.created.localeCompare(a.created),
    last_active: (a, b) => String(b.last_active).localeCompare(String(a.last_active)),
    posts: (a, b) => b.posts - a.posts,
    hive: (a, b) => b.hive - a.hive,
    hbd: (a, b) => b.hbd + b.savings_hbd - (a.hbd + a.savings_hbd),
    name: (a, b) => a.name.localeCompare(b.name),
  };
  kept.sort(by[sort]);
  const sum = (k: "hp_own" | "hive" | "hbd" | "savings_hbd") => Math.round(kept.reduce((s, r) => s + r[k], 0) * 1000) / 1000;
  return {
    requested: names.length,
    found: rows.length,
    matched: kept.length,
    missing,
    totals: { hp_own: sum("hp_own"), hive: sum("hive"), hbd: sum("hbd"), savings_hbd: sum("savings_hbd") },
    accounts: kept,
  };
}
