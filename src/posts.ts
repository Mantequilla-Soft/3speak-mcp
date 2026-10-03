import { config } from "./config.js";
import { cached } from "./http.js";
import { hiveCall, HiveRpcError, is3SpeakPost } from "./hive.js";
import { watchUrl } from "./videos.js";

// Any Hive post or comment, whatever front end or format wrote it.

export type PostSummary = {
  author: string;
  permlink: string;
  title: string;
  created: string;
  url: string;
  is_3speak_video: boolean;
  watch_url?: string;
  community?: string;
  tags?: string[];
  app?: string;
  votes: number;
  comments: number;
  payout_hbd: number;
  payout_pending: boolean;
  payout_at: string | null;
  reblogged_by?: string[];
  parent?: string; // for comments: "@author/permlink" of the parent
};

export type FullPost = PostSummary & { body: string; body_truncated: boolean; beneficiaries: { account: string; percent: number }[] };

export type CommentNode = {
  author: string;
  permlink: string;
  depth: number; // 1 = reply to the post
  created: string;
  body: string;
  votes: number;
  replies: number;
  payout_hbd: number;
  hidden?: boolean; // muted or heavily downvoted; front ends hide these
};

/** Markdown/HTML to compact plain text for the model. */
export function plainText(body: string): string {
  return body
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "[image]")
    .replace(/<img[^>]*>/gi, "[image]")
    .replace(/<\/?(center|div|p|br|span|sup|sub|b|i|u|strong|em|h\d|hr|table|tr|td|th|tbody|thead|blockquote|ul|ol|li|a)[^>]*>/gi, " ")
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "$1 ($2)")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function truncate(s: string, max: number): [string, boolean] {
  return s.length > max ? [s.slice(0, max) + "…", true] : [s, false];
}

export function hiveUrl(author: string, permlink: string): string {
  return `https://peakd.com/@${author}/${permlink}`;
}

function summarize(p: any): PostSummary {
  const md = p.json_metadata || {};
  const is3s = is3SpeakPost(p);
  return {
    author: p.author,
    permlink: p.permlink,
    title: p.title || (p.depth > 0 ? `(comment) ${plainText(String(p.body || "")).slice(0, 60)}` : "(untitled)"),
    created: p.created ? p.created + "Z" : "",
    url: hiveUrl(p.author, p.permlink),
    is_3speak_video: is3s,
    ...(is3s ? { watch_url: watchUrl(p.author, p.permlink) } : {}),
    ...(p.community_title ? { community: p.community_title } : {}),
    ...(Array.isArray(md.tags) && md.tags.length ? { tags: md.tags.slice(0, 8).map(String) } : {}),
    ...(md.app ? { app: String(md.app).slice(0, 40) } : {}),
    votes: p.stats?.total_votes ?? (p.active_votes || []).length,
    comments: p.children ?? 0,
    payout_hbd: Number(p.payout) || 0,
    payout_pending: !p.is_paidout,
    payout_at: p.payout_at ? p.payout_at + "Z" : null,
    ...(p.reblogged_by?.length ? { reblogged_by: p.reblogged_by } : {}),
    ...(p.depth > 0 && p.parent_author ? { parent: `@${p.parent_author}/${p.parent_permlink}` } : {}),
  };
}

export async function getPost(author: string, permlink: string, maxBody = 6000): Promise<FullPost | null> {
  const p = await cached(`post:${author}/${permlink}`, 60_000, () =>
    hiveCall<any>("bridge.get_post", { author, permlink, observer: "" }).catch((e) => {
      if (e instanceof HiveRpcError) return null;
      throw e;
    }),
  );
  if (!p || p.author !== author) return null;
  const [body, cut] = truncate(plainText(String(p.body || "")), maxBody);
  return {
    ...summarize(p),
    body,
    body_truncated: cut,
    beneficiaries: (p.beneficiaries || []).map((b: any) => ({ account: b.account, percent: b.weight / 100 })),
  };
}

/**
 * The comment thread under a post (any depth), in thread order: each comment
 * followed by its replies. `sort` orders siblings.
 */
export async function getComments(
  author: string,
  permlink: string,
  opts: { limit: number; sort: "top" | "new" | "old"; maxBody?: number },
): Promise<{ total: number; comments: CommentNode[] } | null> {
  const map = await cached(`disc:${author}/${permlink}`, 60_000, () =>
    hiveCall<Record<string, any>>("bridge.get_discussion", { author, permlink, observer: "" }).catch((e) => {
      if (e instanceof HiveRpcError) return null;
      throw e;
    }),
  );
  const root = map?.[`${author}/${permlink}`];
  if (!map || !root) return null;
  const rootDepth = root.depth ?? 0;
  const key = (c: any) => `${c.author}/${c.permlink}`;
  const order = (keys: string[]) => {
    const items = keys.map((k) => map[k]).filter(Boolean);
    if (opts.sort === "top") items.sort((a, b) => (Number(b.payout) || 0) - (Number(a.payout) || 0) || (b.stats?.total_votes ?? 0) - (a.stats?.total_votes ?? 0));
    else if (opts.sort === "new") items.sort((a, b) => String(b.created).localeCompare(String(a.created)));
    else items.sort((a, b) => String(a.created).localeCompare(String(b.created)));
    return items;
  };
  const out: CommentNode[] = [];
  const walk = (node: any) => {
    for (const c of order(node.replies || [])) {
      if (out.length >= opts.limit) return;
      out.push({
        author: c.author,
        permlink: c.permlink,
        depth: (c.depth ?? 1) - rootDepth,
        created: c.created + "Z",
        body: truncate(plainText(String(c.body || "")), opts.maxBody ?? 600)[0],
        votes: c.stats?.total_votes ?? (c.active_votes || []).length,
        replies: c.children ?? 0,
        payout_hbd: Number(c.payout) || 0,
        ...(c.stats?.gray || c.stats?.hide ? { hidden: true } : {}),
      });
      walk(c);
    }
  };
  walk(root);
  return { total: Object.keys(map).length - 1, comments: out };
}

export type AccountPostSort = "posts" | "blog" | "comments" | "replies";

export async function accountPosts(account: string, sort: AccountPostSort, limit: number): Promise<PostSummary[]> {
  const list = await cached(`acctposts:${account}:${sort}:${limit}`, config.cacheTtlMs, () =>
    hiveCall<any[]>("bridge.get_account_posts", { sort, account, limit: Math.min(limit, 20), observer: "" }),
  );
  return list.map(summarize);
}
