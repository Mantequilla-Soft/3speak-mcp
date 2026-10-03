import { config } from "./config.js";
import { cached } from "./http.js";
import { hiveCall, HiveRpcError } from "./hive.js";
import { hiveUrl, plainText } from "./posts.js";
import type { TimeRange } from "./timerange.js";

// Hive communities (hivemind bridge API): profile, team, rules, subscribers,
// posts and activity statistics.

const COMMUNITY_RE = /^hive-\d{4,7}$/;

/** "hive-181335", "Threespeak" or "3speak": resolves to a community name. */
export async function resolveCommunity(input: string): Promise<string | null> {
  const q = String(input || "").trim().replace(/^#/, "").toLowerCase();
  if (COMMUNITY_RE.test(q)) return q;
  if (!q) return null;
  const list = await cached(`commsearch:${q}`, 600_000, () =>
    hiveCall<any[]>("bridge.list_communities", { query: q, limit: 20, sort: "rank", observer: "" }),
  );
  const exact = list.find((c) => String(c.title).toLowerCase() === q);
  return (exact ?? list[0])?.name ?? null;
}

export async function getCommunity(name: string) {
  const c = await cached(`comm:${name}`, config.cacheTtlMs, () =>
    hiveCall<any>("bridge.get_community", { name, observer: "" }).catch((e) => {
      if (e instanceof HiveRpcError) return null;
      throw e;
    }),
  );
  if (!c) return null;
  const roles = await communityRoles(name);
  return {
    name: c.name,
    title: c.title,
    about: c.about,
    description: c.description,
    rules: c.flag_text,
    lang: c.lang,
    is_nsfw: c.is_nsfw,
    created: c.created_at ? c.created_at.replace(" ", "T") + "Z" : null,
    subscribers: c.subscribers,
    active_authors: c.num_authors, // authors with posts in the last 7 days
    pending_posts: c.num_pending, // posts still inside the 7-day payout window
    pending_payout_hbd: c.sum_pending,
    owner: roles.filter((r) => r.role === "owner").map((r) => r.account),
    admins: roles.filter((r) => r.role === "admin"),
    mods: roles.filter((r) => r.role === "mod"),
    members: roles.filter((r) => r.role === "member").length,
    muted: roles.filter((r) => r.role === "muted").length,
    link: `https://peakd.com/c/${c.name}`,
  };
}

export async function communityRoles(name: string) {
  return cached(`roles:${name}`, config.cacheTtlMs, async () => {
    const out: { account: string; role: string; title: string }[] = [];
    let last: string | undefined;
    for (let i = 0; i < 20; i++) {
      const page = await hiveCall<[string, string, string][]>("bridge.list_community_roles", { community: name, limit: 100, ...(last ? { last } : {}) });
      out.push(...page.map(([account, role, title]) => ({ account, role, title: title || "" })));
      if (page.length < 100) break;
      last = page[page.length - 1][0];
    }
    return out;
  });
}

export async function communitySubscribers(name: string, limit: number) {
  const out: { account: string; role: string; title: string | null; subscribed: string }[] = [];
  let last: string | undefined;
  while (out.length < limit) {
    const page = await hiveCall<[string, string, string | null, string][]>("bridge.list_subscribers", { community: name, limit: 100, ...(last ? { last } : {}) });
    out.push(...page.map(([account, role, title, at]) => ({ account, role, title, subscribed: at + "Z" })));
    if (page.length < 100) break;
    last = page[page.length - 1][0];
  }
  return out.slice(0, limit);
}

export async function searchCommunities(query: string | undefined, sort: "rank" | "subs" | "new", limit: number) {
  const list = await hiveCall<any[]>("bridge.list_communities", { ...(query ? { query } : {}), sort, limit: Math.min(limit, 100), observer: "" });
  return list.map((c) => ({
    name: c.name,
    title: c.title,
    about: c.about,
    subscribers: c.subscribers,
    active_authors: c.num_authors,
    pending_posts: c.num_pending,
    pending_payout_hbd: c.sum_pending,
    lang: c.lang,
    is_nsfw: c.is_nsfw,
    created: c.created_at ? c.created_at.replace(" ", "T") + "Z" : null,
  }));
}

export async function accountCommunities(account: string) {
  const list = await hiveCall<[string, string, string, string][]>("bridge.list_all_subscriptions", { account });
  return list.map(([name, title, role, label]) => ({ name, title, role, label: label || "" }));
}

type RankedSort = "trending" | "hot" | "created" | "payout" | "muted";

function postRow(p: any) {
  return {
    author: p.author,
    permlink: p.permlink,
    title: p.title,
    created: p.created + "Z",
    url: hiveUrl(p.author, p.permlink),
    votes: p.stats?.total_votes ?? (p.active_votes || []).length,
    comments: p.children ?? 0,
    payout_hbd: Number(p.payout) || 0,
    payout_pending: !p.is_paidout,
    pinned: !!p.stats?.is_pinned,
    app: p.json_metadata?.app ? String(p.json_metadata.app).slice(0, 40) : undefined,
    excerpt: plainText(String(p.body || "")).slice(0, 160),
  };
}

export async function communityPosts(name: string, sort: RankedSort, limit: number) {
  const out: ReturnType<typeof postRow>[] = [];
  let start: { author: string; permlink: string } | undefined;
  while (out.length < limit) {
    const page = await hiveCall<any[]>("bridge.get_ranked_posts", {
      sort,
      tag: name,
      limit: 20,
      observer: "",
      ...(start ? { start_author: start.author, start_permlink: start.permlink } : {}),
    });
    const fresh = start ? page.slice(1) : page;
    out.push(...fresh.map(postRow));
    if (page.length < 20 || !fresh.length) break;
    start = page[page.length - 1];
  }
  return out.slice(0, limit);
}

/**
 * Activity of a community over the last N days from its newest posts: posts,
 * unique authors, comments, votes, rewards, top authors and a daily series.
 */
export async function communityActivity(name: string, range: TimeRange) {
  const sinceMs = range.from.getTime();
  const untilMs = range.to.getTime();
  const posts: ReturnType<typeof postRow>[] = [];
  let start: { author: string; permlink: string } | undefined;
  let complete = false;
  // newest first: pages before the range are skipped, at most 150 pages (3000 posts)
  for (let i = 0; i < 150; i++) {
    const page = await hiveCall<any[]>("bridge.get_ranked_posts", {
      sort: "created",
      tag: name,
      limit: 20,
      observer: "",
      ...(start ? { start_author: start.author, start_permlink: start.permlink } : {}),
    });
    const fresh = (start ? page.slice(1) : page).map(postRow);
    let older = false;
    for (const p of fresh) {
      if (p.pinned) continue; // pinned posts come first regardless of date
      if (Date.parse(p.created) < sinceMs) {
        older = true;
        break;
      }
      if (Date.parse(p.created) <= untilMs) posts.push(p);
    }
    if (older || page.length < 20) {
      complete = true;
      break;
    }
    start = page[page.length - 1];
  }
  const byAuthor = new Map<string, { posts: number; payout_hbd: number; comments: number }>();
  const daily = new Map<string, { posts: number; authors: Set<string>; payout_hbd: number }>();
  let comments = 0, votes = 0, payout = 0;
  for (const p of posts) {
    comments += p.comments;
    votes += p.votes;
    payout += p.payout_hbd;
    const a = byAuthor.get(p.author) ?? { posts: 0, payout_hbd: 0, comments: 0 };
    a.posts++;
    a.payout_hbd += p.payout_hbd;
    a.comments += p.comments;
    byAuthor.set(p.author, a);
    const d = daily.get(p.created.slice(0, 10)) ?? { posts: 0, authors: new Set<string>(), payout_hbd: 0 };
    d.posts++;
    d.authors.add(p.author);
    d.payout_hbd += p.payout_hbd;
    daily.set(p.created.slice(0, 10), d);
  }
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return {
    community: name,
    range: range.label,
    complete,
    covered_from: posts.length ? posts[posts.length - 1].created : null,
    posts: posts.length,
    unique_authors: byAuthor.size,
    comments,
    votes,
    payout_hbd: r2(payout),
    top_authors: [...byAuthor.entries()]
      .sort((a, b) => b[1].posts - a[1].posts || b[1].payout_hbd - a[1].payout_hbd)
      .slice(0, 15)
      .map(([account, v]) => ({ account, posts: v.posts, comments: v.comments, payout_hbd: r2(v.payout_hbd) })),
    top_posts: [...posts].sort((a, b) => b.payout_hbd - a.payout_hbd).slice(0, 5).map(({ excerpt, ...p }) => p),
    daily: [...daily.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, v]) => ({ date, posts: v.posts, authors: v.authors.size, payout_hbd: r2(v.payout_hbd) })),
  };
}
