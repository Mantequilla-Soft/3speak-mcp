import { config } from "./config.js";
import { cached, fetchJson } from "./http.js";
import { toVideo, withStats, type Video } from "./videos.js";

// 3Speak creator rankings (the leaderboard on 3speak.tv/leaderboard) and
// per-creator totals of what their videos earned on Hive.

export const METRICS = {
  video_watch_time: "video_watch_secs",
  short_watch_time: "short_watch_secs",
  video_uploads: "video_uploads",
  short_uploads: "short_uploads",
  tags_given: "tags_given",
  streams: "streams",
  stream_time: "stream_secs",
  stream_peak_viewers: "stream_peak_viewers",
  stream_viewers: "stream_viewers",
  boosts_received: "boosts_received",
  boost_amount_received: "boost_amount_received",
  boosts_given: "boosts_given",
  boost_amount_given: "boost_amount_given",
} as const;
export type Metric = keyof typeof METRICS;
export const WINDOWS = ["7d", "30d", "365d", "all"] as const;
export type Window = (typeof WINDOWS)[number];

export type RankingEntry = {
  rank: number;
  user: string;
  video_uploads: number;
  short_uploads: number;
  video_watch_secs: number;
  short_watch_secs: number;
  tags_given: number;
  streams: number;
  stream_secs: number;
  stream_peak_viewers: number;
  stream_viewers: number;
  boosts_received: number;
  boost_amount_received: number;
  boosts_given: number;
  boost_amount_given: number;
};

export type Rankings = {
  metric: Metric;
  window: Window;
  topic: string | null;
  from: string | null;
  to: string | null;
  total: number;
  watch_tracked_since: string | null;
  entries: RankingEntry[];
};

export async function rankings(o: { metric: Metric; window: Window; topic?: string; limit: number; page?: number }): Promise<Rankings> {
  const q = new URLSearchParams({ window: o.window, metric: METRICS[o.metric], limit: String(o.limit), page: String(o.page ?? 1) });
  const path = o.topic ? `/leaderboard/topic?topic=${encodeURIComponent(o.topic)}&${q}` : `/leaderboard?${q}`;
  const r = await cached(`chk:${path}`, config.cacheTtlMs, () => fetchJson<any>(config.checkerUrl + path));
  return {
    metric: o.metric,
    window: o.window,
    topic: o.topic ?? null,
    from: r.from ?? null,
    to: r.to ?? null,
    total: Number(r.total) || 0,
    watch_tracked_since: r.watch_tracked_since ?? null,
    entries: (r.entries || []) as RankingEntry[],
  };
}

export async function topics(): Promise<string[]> {
  const r = await cached("chk:/leaderboard/topics", 3600_000, () => fetchJson<any>(config.checkerUrl + "/leaderboard/topics"));
  return r.topics || [];
}

export type CreatorPostStats = {
  user: string;
  since: string | null;
  videos: number;
  comments: number;
  votes: number;
  rewards_hbd: number;
  rewards_pending_hbd: number;
  top_video?: { title: string; url: string; rewards_hbd: number; comments: number };
};

/**
 * Totals over the creator's videos published between `since` and `until`
 * (null = open end; reads at most the latest 1000 videos): comments, votes and rewards (post value in HBD,
 * author + curators, pending included) from each video's Hive post.
 */
export async function creatorPostStats(user: string, since: string | null, until: string | null = null): Promise<CreatorPostStats> {
  return cached(`cstats:${user}:${since}:${until}`, config.cacheTtlMs, async () => {
    const sinceMs = since ? Date.parse(since) : 0;
    const untilMs = until ? Date.parse(until) : Infinity;
    const vids: Video[] = [];
    for (let offset = 0; offset < 1000; offset += 50) {
      const r = await fetchJson<any>(`${config.checkerUrl}/api/my-videos?username=${user}&limit=50&offset=${offset}&status=published&sort=newest`);
      const page = (r?.data?.videos || []).filter((v: any) => v.status === "published" && v.unlisted !== true && v.listed_on_3speak !== false);
      let older = false;
      for (const raw of page) {
        const v = toVideo(raw);
        if (!v) continue;
        if (v.date && Date.parse(v.date) < sinceMs) {
          older = true;
          break;
        }
        if (!v.date || Date.parse(v.date) <= untilMs) vids.push(v);
      }
      if (older || (r?.data?.videos || []).length < 50) break;
    }
    const withS = await withStats(vids);
    let comments = 0, votes = 0, rewards = 0, pending = 0;
    let top: Video | undefined;
    for (const v of withS) {
      comments += v.comments ?? 0;
      votes += v.votes ?? 0;
      rewards += v.payout_hbd ?? 0;
      if (v.payout_pending) pending += v.payout_hbd ?? 0;
      if (!top || (v.payout_hbd ?? 0) > (top.payout_hbd ?? 0)) top = v;
    }
    return {
      user,
      since,
      videos: withS.length,
      comments,
      votes,
      rewards_hbd: Math.round(rewards * 1000) / 1000,
      rewards_pending_hbd: Math.round(pending * 1000) / 1000,
      ...(top ? { top_video: { title: top.title, url: top.url, rewards_hbd: top.payout_hbd ?? 0, comments: top.comments ?? 0 } } : {}),
    };
  });
}

export function hours(secs: number): string {
  const h = Math.floor(secs / 3600);
  const m = Math.round((secs % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
}

export function windowStart(w: Window): string | null {
  const days = { "7d": 7, "30d": 30, "365d": 365, all: 0 }[w];
  return days ? new Date(Date.now() - days * 86400_000).toISOString() : null;
}

/** Positions of given creators on a leaderboard (reads up to 3000 ranked creators). */
export async function rankingsFor(accounts: string[], o: { metric: Metric; window: Window; topic?: string }) {
  const want = new Set(accounts);
  const first = await rankings({ ...o, limit: 100, page: 1 });
  const pages = Math.min(30, Math.ceil(first.total / 100));
  const found: RankingEntry[] = first.entries.filter((e) => want.has(e.user));
  let next = 2;
  const worker = async () => {
    while (next <= pages && found.length < want.size) {
      const p = next++;
      const r = await rankings({ ...o, limit: 100, page: p });
      found.push(...r.entries.filter((e) => want.has(e.user)));
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  found.sort((a, b) => a.rank - b.rank);
  return { ...first, entries: found, not_ranked: accounts.filter((a) => !found.some((e) => e.user === a)), scanned: Math.min(first.total, pages * 100) };
}
