import { readFileSync, statSync } from "node:fs";
import { config } from "./config.js";
import { log } from "./log.js";

// The help knowledge base: hand-written how-to guides (knowledge/guides/*.md),
// the in-app FAQ and the user-facing changelog of the production frontend.
// scripts/build-knowledge.mjs writes it; deploy/knowledge-sync.sh rebuilds it
// when 3speak.tv's APP_VERSION changes. Reloaded here when the file changes,
// so a rebuild needs no restart.

export type Section = {
  id: string;
  title: string;
  text: string;
  keywords: string[];
  category: string;
  source: "guide" | "faq";
  link?: string;
};
export type ChangelogEntry = { version: string; category: string; date: string; summary: string };
export type Knowledge = {
  builtAt: string;
  frontendVersion: string;
  guideVersions: Record<string, string | null>;
  support: { discord: string; telegram: string; x: string; faq: string };
  sections: Section[];
  changelog: ChangelogEntry[];
};

type Indexed = Section & { kw: Set<string>; kwPhrases: string[]; titleT: Set<string>; textT: Set<string> };

let cache: { mtimeMs: number; kb: Knowledge; index: Indexed[]; idf: Map<string, number> } | null = null;
let lastStat = 0;

const STOP = new Set(
  "a an and are as at be but by can do does for from get got have how i if in into is it its me my of on or so that the their them then there this to up use using was way we what when where which who why will with you your 3speak speak".split(" "),
);

// Words people use for the same thing as the guide's wording. Applied to the
// query only (after stemming); the canonical word is what the guides say.
const SYNONYMS: Record<string, string> = {
  make: "create", creat: "create", register: "signup", sign: "signup", join: "signup", remove: "delete", erase: "delete",
  vid: "video", clip: "clip", reel: "short", tiktok: "short", vertical: "short", portrait: "short",
  stream: "live", livestream: "live", broadcast: "live", golive: "live",
  money: "earn", paid: "earn", payout: "earn", reward: "earn", income: "earn", monetize: "earn",
  pic: "picture", photo: "picture", avatar: "picture", pfp: "picture",
  password: "key", keys: "key", login: "log", logout: "log", signin: "log",
  podcast: "podcast", music: "audio", song: "audio", sound: "audio",
  porn: "nsfw", adult: "nsfw", explicit: "nsfw",
  donate: "tip", donation: "tip", subscribe: "follow", subscription: "membership", dark: "theme", light: "theme",
};

const stem = (w: string) =>
  w.length > 4 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 5 && w.endsWith("ing") ? w.slice(0, -3) : w.length > 4 && w.endsWith("ed") ? w.slice(0, -2) : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;

/** Lowercase words, light stemming (plural / -ing / -ed), no stop words. */
export function tokens(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !STOP.has(w)).map(stem);
}

/** Query words plus their synonyms. */
function queryTokens(s: string): string[] {
  const out = new Set<string>();
  for (const t of tokens(s.replace(/go live/gi, "golive").replace(/sign ?up/gi, "signup"))) {
    out.add(t);
    if (SYNONYMS[t]) out.add(stem(SYNONYMS[t]));
  }
  return [...out];
}

export function loadKnowledge(): Knowledge | null {
  const now = Date.now();
  if (cache && now - lastStat < 30_000) return cache.kb;
  lastStat = now;
  try {
    const st = statSync(config.knowledgePath);
    if (cache && cache.mtimeMs === st.mtimeMs) return cache.kb;
    const kb = JSON.parse(readFileSync(config.knowledgePath, "utf8")) as Knowledge;
    const index = kb.sections.map((s) => ({
      ...s,
      kw: new Set(s.keywords.flatMap(tokens)),
      kwPhrases: s.keywords.map((k) => tokens(k).join(" ")).filter((k) => k.includes(" ")),
      titleT: new Set(tokens(s.title)),
      textT: new Set(tokens(s.text)),
    }));
    // Inverse document frequency: a word in few sections tells more than "video".
    const df = new Map<string, number>();
    for (const s of index) for (const t of new Set([...s.kw, ...s.titleT, ...s.textT])) df.set(t, (df.get(t) ?? 0) + 1);
    const N = Math.max(index.length, 1);
    const idf = new Map<string, number>([...df].map(([t, n]) => [t, Math.log(1 + N / n)]));
    idf.set("", Math.log(1 + N));
    cache = { mtimeMs: st.mtimeMs, kb, index, idf };
    log.info("knowledge loaded", { version: kb.frontendVersion, sections: kb.sections.length, changelog: kb.changelog.length });
    return kb;
  } catch (e) {
    if (!cache) log.warn("knowledge not available", { path: config.knowledgePath, err: String((e as Error)?.message || e) });
    return cache?.kb ?? null;
  }
}

export function searchSections(query: string, limit = 4): { section: Section; score: number }[] {
  if (!loadKnowledge() || !cache) return [];
  const q = queryTokens(query);
  if (!q.length) return [];
  const qJoined = ` ${tokens(query).join(" ")} `;
  const { index, idf } = cache;
  const scored = index.map((s) => {
    let score = 0;
    for (const t of q) {
      const w = idf.get(t) ?? idf.get("") ?? 1; // a word no section has weighs like the rarest
      if (s.kw.has(t)) score += 3 * w;
      if (s.titleT.has(t)) score += 2 * w;
      if (s.textT.has(t)) score += 1 * w;
    }
    for (const p of s.kwPhrases) if (qJoined.includes(` ${p} `)) score += 4;
    if (s.source === "guide") score *= 1.1; // guides name buttons and places; prefer them on ties
    return { s, score };
  });
  const best = scored.filter((x) => x.score >= 3).sort((a, b) => b.score - a.score);
  if (!best.length) return [];
  // Drop weak tail matches: keep what scores at least 40% of the best hit.
  const floor = best[0].score * 0.4;
  return best
    .filter((x) => x.score >= floor)
    .slice(0, limit)
    .map(({ s, score }) => {
      const { kw, kwPhrases, titleT, textT, ...section } = s;
      return { section, score };
    });
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** The oldest version any guide file was checked against: changes after it may not be in the guides. */
export function guidesVerifiedAt(kb: Knowledge): string | null {
  const v = Object.values(kb.guideVersions).filter((x): x is string => !!x);
  return v.length ? v.sort(compareVersions)[0] : null;
}

/** Changelog entries newer than `since`, in these categories or matching the query words. */
export function relevantChanges(kb: Knowledge, opts: { since?: string | null; categories?: string[]; query?: string; limit?: number }): ChangelogEntry[] {
  const q = new Set(opts.query ? tokens(opts.query) : []);
  const cats = new Set(opts.categories ?? []);
  return kb.changelog
    .filter((c) => !opts.since || compareVersions(c.version, opts.since) > 0)
    .filter((c) => cats.has(c.category) || (q.size > 0 && tokens(c.summary).filter((t) => q.has(t)).length >= 2))
    .slice(0, opts.limit ?? 5);
}
