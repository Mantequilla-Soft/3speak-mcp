#!/usr/bin/env node
// Builds the help knowledge base the help_3speak / whats_new tools answer from.
//
//   node scripts/build-knowledge.mjs <frontend-clone> <guides-dir> <out.json>
//
// Inputs:
//   - the production frontend (github.com/Mantequilla-Soft/new-3speak-tv):
//     src/version.js (APP_VERSION), src/changelog.js (user-facing change notes),
//     src/locales/en/faq.json + src/page/Faq.jsx (the in-app FAQ, only the
//     questions the page shows), the support links;
//   - knowledge/guides/*.md: hand-written how-to sections (see README there).
// The frontend is only READ: nothing from it is imported or executed.
import { readFileSync, readdirSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { join } from "node:path";

const [frontend, guidesDir, out] = process.argv.slice(2);
if (!frontend || !guidesDir || !out) {
  console.error("usage: build-knowledge.mjs <frontend-clone> <guides-dir> <out.json>");
  process.exit(2);
}
const read = (p) => readFileSync(join(frontend, p), "utf8");

const CATEGORIES = [
  "home", "watch", "comments", "shorts", "stories", "editor", "upload", "audio", "podcasts", "live",
  "profile", "groups", "playlists", "tips", "ads", "chat", "notifications", "leaderboard", "sharing",
  "account", "settings", "general",
];

// ---- version ----
const version = /APP_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(read("src/version.js"))?.[1];
if (!version) throw new Error("APP_VERSION not found in src/version.js");

// ---- support links (the FAQ page's tag map is the canonical list) ----
const faqPage = read("src/page/Faq.jsx");
const tagUrl = (tag) => new RegExp(`\\b${tag}:\\s*external\\('([^']+)'\\)`).exec(faqPage)?.[1];
const support = {
  discord: tagUrl("discord") ?? "https://discord.com/invite/NSFS2VGj83",
  telegram: tagUrl("telegram") ?? "https://t.me/threespeak",
  x: tagUrl("x") ?? "https://x.com/3speaktv",
  faq: "https://3speak.tv/faq",
};
const LINKS = {
  discord: support.discord, telegram: support.telegram, x: support.x,
  importLink: "https://3speak.tv/import", advertiseLink: "https://3speak.tv/advertise", aboutLink: "https://3speak.tv/about",
};

// ---- constants the FAQ interpolates ----
const config = read("src/utils/config.js");
const shortsSec = Number(/SHORTS_MAX_DURATION_SEC\s*=.*\|\|\s*(\d+)/.exec(config)?.[1] ?? 120);
const VALUES = { shortMinutes: String(Math.round(shortsSec / 60)) };

/** FAQ/locale rich text -> plain text with **bold** and "label (url)" links. */
function plain(s) {
  return String(s)
    .replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => VALUES[k] ?? m)
    .replace(/<b>(.*?)<\/b>/g, "**$1**")
    .replace(/<(\w+)>(.*?)<\/\1>/g, (m, tag, text) => (LINKS[tag] ? `${text} (${LINKS[tag]})` : text))
    .replace(/<[^>]+>/g, "")
    .trim();
}

// ---- FAQ: only the items the page lists, in its order ----
const faqJson = JSON.parse(read("src/locales/en/faq.json"));
const groupsSrc = /const GROUPS = \[([\s\S]*?)\n\];/.exec(faqPage)?.[1] ?? "";
const faq = [];
for (const g of groupsSrc.matchAll(/id:\s*'(\w+)',\s*items:\s*\[([^\]]*)\]/g)) {
  const group = faqJson.groups?.[g[1]] ?? g[1];
  for (const id of [...g[2].matchAll(/'(\w+)'/g)].map((m) => m[1])) {
    const it = faqJson.items?.[id];
    if (!it?.q || !it?.a) continue;
    faq.push({
      id: `faq:${id}`,
      title: plain(it.q),
      text: plain(it.a),
      keywords: [group.toLowerCase()],
      category: "general",
      source: "faq",
      link: `https://3speak.tv/faq#${id}`,
    });
  }
}
if (faq.length < 10) throw new Error(`only ${faq.length} FAQ items parsed; did Faq.jsx change shape?`);

// ---- changelog (parsed as text, never executed) ----
const changelogSrc = read("src/changelog.js");
const changelog = [];
for (const m of changelogSrc.matchAll(/\{\s*version:\s*'([^']+)',\s*category:\s*'(\w+)',\s*date:\s*'([^']+)',\s*summary:\s*(['"`])((?:\\.|(?!\4).)*)\4/gs)) {
  changelog.push({ version: m[1], category: m[2], date: m[3], summary: m[5].replace(/\\(['"`\\])/g, "$1") });
}
if (!changelog.length) throw new Error("no changelog entries parsed; did changelog.js change shape?");

// ---- hand-written guides ----
const guides = [];
const guideVersions = {};
for (const file of readdirSync(guidesDir).filter((f) => f.endsWith(".md") && f !== "README.md").sort()) {
  const src = readFileSync(join(guidesDir, file), "utf8");
  guideVersions[file] = /verified against 3speak\.tv ([\d.]+)/.exec(src)?.[1] ?? null;
  const parts = src.split(/^## /m).slice(1);
  parts.forEach((part, i) => {
    const lines = part.split("\n");
    const title = lines.shift().trim();
    let keywords = [];
    let category = "general";
    const body = [];
    for (const line of lines) {
      const kw = /^keywords:\s*(.*)$/i.exec(line);
      const cat = /^category:\s*(\w+)/i.exec(line);
      if (kw && !body.length) keywords = kw[1].split(",").map((k) => k.trim().toLowerCase()).filter(Boolean);
      else if (cat && !body.length) category = CATEGORIES.includes(cat[1]) ? cat[1] : "general";
      else body.push(line);
    }
    const text = body.join("\n").trim();
    if (title && text) guides.push({ id: `guide:${file.replace(/\.md$/, "")}:${i + 1}`, title, text, keywords, category, source: "guide" });
  });
}

const kb = {
  builtAt: new Date().toISOString(),
  frontendVersion: version,
  guideVersions,
  support,
  sections: [...guides, ...faq],
  changelog,
};
const tmp = `${out}.tmp`;
writeFileSync(tmp, JSON.stringify(kb));
renameSync(tmp, out);
console.log(`knowledge: 3speak.tv ${version}, ${guides.length} guide sections, ${faq.length} FAQ items, ${changelog.length} changelog entries -> ${out}`);
if (!existsSync(guidesDir) || !guides.length) console.warn("warning: no guide sections found");
