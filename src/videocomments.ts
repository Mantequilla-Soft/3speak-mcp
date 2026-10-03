import { config } from "./config.js";
import { cached, fetchJson } from "./http.js";
import { hiveCall, HiveRpcError } from "./hive.js";
import { plainText } from "./posts.js";
import type { TimeRange } from "./timerange.js";
import { watchUrl } from "./videos.js";

// Comments on 3Speak videos in a time range, computed on the server in one go:
// list the videos from the checker's new-videos feed, fetch the threads of
// those that have comments, then filter and group the comments.

type FeedVideo = { author: string; permlink: string; title: string; created: string; comments: number | null };

/** 3Speak videos published between two times, newest first (from /feeds/new). */
async function videosBetween(from: Date, to: Date, maxPages = 60): Promise<{ videos: FeedVideo[]; complete: boolean }> {
  const out: FeedVideo[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const r = await cached(`chk:/feeds/new?limit=50&page=${page}`, 120_000, () => fetchJson<any>(`${config.checkerUrl}/feeds/new?limit=50&page=${page}`));
    const list: any[] = r.videos || [];
    if (!list.length) return { videos: out, complete: true };
    for (const v of list) {
      const created = Date.parse(v.created_at || v.created);
      if (created > to.getTime()) continue;
      if (created < from.getTime()) return { videos: out, complete: true };
      out.push({
        author: v.owner || v.author,
        permlink: v.permlink,
        title: v.title || "",
        created: new Date(created).toISOString(),
        comments: typeof v.stats?.num_comments === "number" ? v.stats.num_comments : null,
      });
    }
  }
  return { videos: out, complete: false };
}

async function discussion(author: string, permlink: string): Promise<Record<string, any> | null> {
  return cached(`disc:${author}/${permlink}`, 180_000, () =>
    hiveCall<Record<string, any>>("bridge.get_discussion", { author, permlink, observer: "" }).catch((e) => {
      if (e instanceof HiveRpcError) return null;
      throw e;
    }),
  );
}

export type VideoCommentOptions = {
  range: TimeRange;
  /** videos published up to this many days before the range start are included too */
  videoLookbackDays: number;
  minLength: number;
  excludeAuthors: Set<string>;
  includeCreatorReplies: boolean;
  topLevelOnly: boolean;
  creators?: Set<string>;
  groupBy: "commenter" | "video" | "creator";
  limit: number;
};

export async function videoComments(o: VideoCommentOptions) {
  const videoFrom = new Date(o.range.from.getTime() - o.videoLookbackDays * 86400_000);
  const { videos: all, complete } = await videosBetween(videoFrom, o.range.to);
  const videos = all.filter((v) => (!o.creators || o.creators.has(v.author)) && v.comments !== 0);

  type Row = { author: string; permlink: string; video: FeedVideo; created: string; length: number; depth: number; text: string };
  const rows: Row[] = [];
  let scanned = 0;
  let threadsFailed = 0;
  let next = 0;
  const worker = async () => {
    while (next < videos.length) {
      const v = videos[next++];
      const map = await discussion(v.author, v.permlink).catch(() => null);
      if (!map) {
        threadsFailed++;
        continue;
      }
      scanned++;
      const rootDepth = map[`${v.author}/${v.permlink}`]?.depth ?? 0;
      for (const [key, c] of Object.entries(map)) {
        if (key === `${v.author}/${v.permlink}`) continue;
        const created = Date.parse(c.created + "Z");
        if (created < o.range.from.getTime() || created > o.range.to.getTime()) continue;
        const depth = (c.depth ?? 1) - rootDepth;
        if (o.topLevelOnly && depth !== 1) continue;
        if (o.excludeAuthors.has(c.author)) continue;
        if (!o.includeCreatorReplies && c.author === v.author) continue;
        const text = plainText(String(c.body || ""));
        if (text.length < o.minLength) continue;
        rows.push({ author: c.author, permlink: c.permlink, video: v, created: c.created + "Z", length: text.length, depth, text });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, videos.length) }, worker));

  type Group = { key: string; comments: number; chars: number; videos: Set<string>; people: Set<string>; title?: string; url?: string };
  const groups = new Map<string, Group>();
  for (const r of rows) {
    const key = o.groupBy === "commenter" ? r.author : o.groupBy === "creator" ? r.video.author : `${r.video.author}/${r.video.permlink}`;
    const g = groups.get(key) ?? { key, comments: 0, chars: 0, videos: new Set<string>(), people: new Set<string>() };
    g.comments++;
    g.chars += r.length;
    g.videos.add(`${r.video.author}/${r.video.permlink}`);
    g.people.add(o.groupBy === "commenter" ? r.video.author : r.author);
    if (o.groupBy === "video") {
      g.title = r.video.title;
      g.url = watchUrl(r.video.author, r.video.permlink);
    }
    groups.set(key, g);
  }
  const sorted = [...groups.values()].sort((a, b) => b.comments - a.comments || b.chars - a.chars);
  const top = sorted.slice(0, o.limit).map((g) => ({
    [o.groupBy]: g.key,
    comments: g.comments,
    avg_length: Math.round(g.chars / g.comments),
    ...(o.groupBy === "commenter" ? { videos_commented: g.videos.size, creators_commented: g.people.size } : {}),
    ...(o.groupBy === "creator" ? { videos: g.videos.size, unique_commenters: g.people.size } : {}),
    ...(o.groupBy === "video" ? { title: g.title, url: g.url, unique_commenters: g.people.size } : {}),
  }));
  const rest = sorted.slice(o.limit);
  return {
    range: o.range.label,
    videos_considered: all.length,
    videos_with_comments_scanned: scanned,
    threads_failed: threadsFailed,
    feed_complete: complete,
    total_comments: rows.length,
    unique_commenters: new Set(rows.map((r) => r.author)).size,
    group_by: o.groupBy,
    groups: sorted.length,
    top,
    others: rest.length ? { groups: rest.length, comments: rest.reduce((s, g) => s + g.comments, 0) } : null,
    sample: rows
      .sort((a, b) => b.created.localeCompare(a.created))
      .slice(0, 10)
      .map((r) => ({ author: r.author, on: `${r.video.author}/${r.video.permlink}`, created: r.created, text: r.text.slice(0, 140) })),
  };
}
