import { config } from "./config.js";
import { cached, fetchJson } from "./http.js";
import { getAccountPosts, getPostStats, is3SpeakPost, normalizeAccountName, type BridgePost, type PostStats } from "./hive.js";

// Normalized video record returned by every tool. Checker routes return several
// slightly different shapes; everything goes through toVideo().
export type Video = {
  author: string;
  permlink: string;
  title: string;
  date: string | null;
  duration: string | null;
  views: number | null;
  thumbnail: string | null;
  url: string;
  embed: string;
  tags?: string[];
  // from the Hive post (see withStats)
  votes?: number;
  comments?: number;
  payout_hbd?: number;
  payout_pending?: boolean;
  payout_at?: string | null;
  short?: boolean;
};

const IPFS_GATEWAY = "https://ipfs-3speak.b-cdn.net/ipfs/";

/** Rewrites ipfs:// and ipfs.3speak.tv URLs (403 in browsers) to the CDN gateway. */
export function httpsImage(u: unknown): string | null {
  if (typeof u !== "string" || !u) return null;
  const s = u.trim();
  if (s.startsWith("ipfs://")) return IPFS_GATEWAY + s.slice(7);
  const m = s.match(/^https?:\/\/ipfs\.3speak\.tv\/ipfs\/(.+)$/);
  if (m) return IPFS_GATEWAY + m[1];
  if (s.startsWith("https://")) return s;
  return null;
}

export function formatDuration(sec: unknown): string | null {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return null;
  const t = Math.round(n);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const mm = h ? String(m).padStart(2, "0") : String(m);
  return (h ? `${h}:` : "") + `${mm}:${String(s).padStart(2, "0")}`;
}

export const watchUrl = (a: string, p: string) => `https://3speak.tv/watch?v=${a}/${encodeURIComponent(p)}`;
export const shortUrl = (a: string, id: string) => `https://3speak.tv/shorts?v=${a}/${encodeURIComponent(id)}`;
// play.3speak.tv/watch plays legacy and new uploads and accepts the Hive
// permlink or the video id (/embed only knows new uploads).
export const embedUrl = (a: string, id: string) => `https://play.3speak.tv/watch?v=${a}/${encodeURIComponent(id)}`;
export const channelUrl = (u: string) => `https://3speak.tv/user/${u}`;

function tagsOf(v: any): string[] | undefined {
  const raw = Array.isArray(v.tags_v2) ? v.tags_v2 : Array.isArray(v.hive_tags) ? v.hive_tags : Array.isArray(v.tags) ? v.tags : typeof v.tags === "string" ? v.tags.split(",") : [];
  const tags = [...new Set(raw.map((t: unknown) => String(t).trim().toLowerCase()).filter((t: string) => t && !/^hive-\d+$/.test(t)))] as string[];
  return tags.length ? tags.slice(0, 8) : undefined;
}

export function toVideo(v: any): Video | null {
  const author = String(v.hive_author || v.owner || v.author || "");
  const permlink = String(v.hive_permlink || v.permlink || "");
  if (!author || !permlink) return null;
  const isShort = v.short === true;
  return {
    author,
    permlink,
    title: String(v.title || v.hive_title || v.embed_title || "").trim() || "(untitled)",
    date: v.created_at || v.created || v.createdAt || null,
    duration: formatDuration(v.duration ?? v.spkvideo?.duration),
    views: typeof v.views === "number" ? v.views : null,
    thumbnail: httpsImage(v.images?.thumbnail) || httpsImage(v.thumbnail) || httpsImage(v.thumbnail_url) || httpsImage(v.images?.poster),
    url: isShort ? shortUrl(author, String(v.permlink)) : watchUrl(author, permlink),
    ...(isShort ? { short: true } : {}),
    embed: embedUrl(author, permlink),
    tags: tagsOf(v),
  };
}

/** First line of a short's post text (after the embed URL), as its title. */
function firstLine(body: unknown): string | null {
  if (typeof body !== "string") return null;
  const line = body
    .replace(/https:\/\/play\.3speak\.tv\/embed\?v=\S+/g, "")
    .split("\n")
    .map((l) => l.replace(/[#*_>`[\]]/g, "").trim())
    .find((l) => l.length > 0);
  if (!line) return null;
  return line.length > 90 ? line.slice(0, 89) + "…" : line;
}

function slugTitle(permlink: string): string {
  const t = permlink.replace(/-\d+$/, "").replace(/-+/g, " ").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) + "…" : "";
}

function toShort(s: any): Video | null {
  const author = String(s.owner || "");
  const id = String(s.permlink || "");
  if (!author || !id) return null;
  // embed_url is "@owner/<hive permlink>"
  const hivePermlink = String(s.embed_url || "").split("/")[1] || id;
  return {
    author,
    permlink: hivePermlink,
    // no title in this feed: the permlink is a slug of the first ~27 title chars
    title: String(s.embed_title || "").trim() || slugTitle(hivePermlink) || "(short)",
    date: s.createdAt || null,
    duration: null,
    views: typeof s.views === "number" ? s.views : null,
    thumbnail: httpsImage(s.thumbnail_url),
    url: shortUrl(author, id),
    embed: embedUrl(author, id),
    short: true,
  };
}

const clampLimit = (n: number | undefined, def = 10, max = 20) => Math.max(1, Math.min(max, Math.floor(n ?? def)));

async function checker(path: string): Promise<any> {
  return cached(`chk:${path}`, config.cacheTtlMs, () => fetchJson(config.checkerUrl + path));
}

const compact = (vs: (Video | null)[]) => vs.filter((v): v is Video => v !== null);

// --- public API used by the tools --------------------------------------------

export async function searchVideos(o: { query: string; sort?: "relevance" | "date"; tag?: string; limit?: number; page?: number }) {
  const q = new URLSearchParams({ q: o.query, limit: String(clampLimit(o.limit)), page: String(o.page ?? 1), sort: o.sort ?? "relevance" });
  if (o.tag) q.set("tag", o.tag.replace(/^#/, ""));
  const r = await checker(`/search?${q}`);
  return { total: Number(r.total) || 0, videos: compact((r.results || []).filter((x: any) => x.type !== "user").map(toVideo)) };
}

// Trending = the ranked feed 3speak.tv shows (/feeds/trendingSorted). The checker's
// plain /feeds/trending only reads legacy videos flagged `trending` and is empty now.
const FEED_PATH = { trending: "/feeds/trendingSorted", new: "/feeds/new" } as const;

export async function feed(kind: "trending" | "new", limit?: number, page = 1) {
  const r = await checker(`${FEED_PATH[kind]}?limit=${clampLimit(limit)}&page=${page}`);
  return compact((r.videos || []).map(toVideo));
}

export async function shorts(limit?: number, page = 1) {
  const r = await checker(`/shorts?limit=${clampLimit(limit)}&page=${page}`);
  const list = (r.shorts || []).filter((s: any) => !s.unlisted);
  // The shorts feed has no titles: fetch them (cached) and fall back to the slug.
  const titles = await Promise.allSettled(
    list.map((s: any) => checker(`/videodetails/${s.owner}/${encodeURIComponent(s.permlink)}`).then((d: any) => d?.hive_title || d?.title || firstLine(d?.hive_body))),
  );
  return compact(
    list.map((s: any, i: number) => {
      const t = titles[i];
      return toShort(t.status === "fulfilled" && t.value ? { ...s, embed_title: t.value } : s);
    }),
  );
}

export async function related(author: string, permlink: string, limit?: number) {
  const r = await checker(`/feeds/related/${author}/${encodeURIComponent(permlink)}?limit=${clampLimit(limit)}`);
  return compact((r.videos || []).map(toVideo)).slice(0, clampLimit(limit));
}

export async function personalFeed(username: string, limit?: number, page = 1) {
  const r = await checker(`/feed/${username}?limit=${clampLimit(limit)}&page=${page}`);
  return compact((r.videos || []).map(toVideo));
}

export async function channelCounts(username: string): Promise<{ videos?: number; shorts?: number; views?: number } | null> {
  try {
    return await checker(`/user/${username}/counts`);
  } catch {
    return null;
  }
}

export type VideoDetails = Video & {
  description: string | null;
  community: string | null;
  language: string | null;
  top_voters?: string[];
  beneficiaries?: { account: string; percent: number }[];
};

export async function videoDetails(author: string, permlink: string): Promise<VideoDetails | null> {
  let r: any;
  try {
    r = await checker(`/videodetails/${author}/${encodeURIComponent(permlink)}`);
  } catch (e: any) {
    if (e?.status === 404) return null;
    throw e;
  }
  if (!r || !r.owner) return null;
  const v = toVideo(r)!;
  // new-style records carry the Hive post body, which starts with the embed URL
  const rawDesc = typeof r.description === "string" ? r.description : typeof r.hive_body === "string" ? r.hive_body : "";
  const desc = rawDesc.replace(/^\s*https:\/\/play\.3speak\.tv\/embed\?v=\S+\s*/, "").trim();
  const st = await getPostStats(v.author, v.permlink).catch(() => null);
  return {
    ...applyStats(v, st),
    top_voters: st?.top_voters,
    beneficiaries: st?.beneficiaries,
    description: desc ? (desc.length > 1500 ? desc.slice(0, 1500) + "…" : desc) : null,
    community: r.community_title || null,
    language: r.language || null,
  };
}

/**
 * A channel's own uploads. Uses the checker route behind the 3speak.tv channel
 * page; falls back to scanning the account's Hive posts.
 * status=published is required: without it the route also lists unpublished
 * and deleted uploads, so filter again here.
 */
export async function channelVideos(username: string, limit?: number): Promise<Video[]> {
  const want = clampLimit(limit);
  try {
    const r = await checker(`/api/my-videos?username=${username}&limit=${want}&offset=0&status=published&sort=newest`);
    const list = (r?.data?.videos || []).filter((v: any) => v.status === "published" && v.unlisted !== true && v.listed_on_3speak !== false);
    if (Array.isArray(r?.data?.videos)) return compact(list.map(toVideo));
  } catch {
    /* fall through to Hive */
  }
  return channelVideosFromHive(username, want);
}

async function channelVideosFromHive(username: string, want: number): Promise<Video[]> {
  return cached(`chan:${username}:${want}`, config.cacheTtlMs, async () => {
    const out: Video[] = [];
    let start: BridgePost | undefined;
    // Scan at most 3 pages of 20 posts: channels mix videos with text posts.
    for (let page = 0; page < 3 && out.length < want; page++) {
      const posts = await getAccountPosts(username, 20, start ? { author: start.author, permlink: start.permlink } : undefined);
      const fresh = start ? posts.slice(1) : posts;
      if (!fresh.length) break;
      for (const p of fresh) {
        if (p.author !== username || !is3SpeakPost(p)) continue;
        const info = p.json_metadata?.video?.info || {};
        const img = p.json_metadata?.image?.[0] || info.sourceMap?.find?.((s: any) => s.type === "thumbnail")?.url;
        out.push({
          author: p.author,
          permlink: p.permlink,
          title: p.title || info.title || "(untitled)",
          date: p.created ? p.created + "Z" : null,
          duration: formatDuration(info.duration),
          views: null,
          thumbnail: httpsImage(img),
          url: watchUrl(p.author, p.permlink),
          embed: embedUrl(p.author, p.permlink),
        });
        if (out.length >= want) break;
      }
      start = posts[posts.length - 1];
      if (posts.length < 20) break;
    }
    return out;
  });
}

// --- Hive post stats ---------------------------------------------------------------

function applyStats(v: Video, st: PostStats | null): Video {
  if (!st) return v;
  return { ...v, votes: st.votes, comments: st.comments, payout_hbd: st.payout_hbd, payout_pending: !st.paid_out, payout_at: st.payout_at };
}

/**
 * Adds votes, comments and rewards from each video's Hive post. Cached per
 * post; a node failure just leaves the stats out.
 */
export async function withStats(videos: Video[], concurrency = 6): Promise<Video[]> {
  const out = [...videos];
  let next = 0;
  const worker = async () => {
    while (next < out.length) {
      const i = next++;
      const st = await getPostStats(out[i].author, out[i].permlink).catch(() => null);
      out[i] = applyStats(out[i], st);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, out.length) }, worker));
  return out;
}

// --- parsing user input ---------------------------------------------------------

/** Accepts "author/permlink", "@author/permlink" or any 3Speak/Hive front-end URL. */
export function parseVideoRef(input: { author?: string; permlink?: string; url?: string }): { author: string; permlink: string } | null {
  if (input.author && input.permlink) {
    const a = normalizeAccountName(input.author);
    const p = String(input.permlink).trim();
    return a && /^[a-z0-9-]{1,255}$/i.test(p) ? { author: a, permlink: p } : null;
  }
  const raw = String(input.url || input.permlink || input.author || "").trim();
  if (!raw) return null;
  let path = raw;
  try {
    const u = new URL(raw);
    path = u.searchParams.get("v") || u.pathname;
  } catch {
    // not a URL: "author/permlink" or "@author/permlink"
  }
  const m = decodeURIComponent(path).match(/@?([a-z0-9.-]{3,16})\/([a-z0-9-]{1,255})\/?$/i);
  if (!m) return null;
  const a = normalizeAccountName(m[1]);
  return a ? { author: a, permlink: m[2] } : null;
}
