import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { compareVersions, guidesVerifiedAt, loadKnowledge, relevantChanges, searchSections, type Knowledge } from "./knowledge.js";

// Usability help for 3Speak users: where the buttons are, how to upload, go
// live, earn, settings, accounts, plus the in-app FAQ and recent changes.
// Deep technical / code questions are out of scope: those go to the
// community (Discord, Telegram), whose links come from the frontend code.

type Timed = <A>(name: string, fn: (args: A, extra: any) => Promise<CallToolResult>) => (args: A, extra: any) => Promise<CallToolResult>;
type Helpers = { timed: Timed; errorResult: (t: string) => CallToolResult };

const ro = { readOnlyHint: true, openWorldHint: false, destructiveHint: false, idempotentHint: true };
const META = { securitySchemes: [{ type: "noauth" }, { type: "oauth2", scopes: ["read"] }] };

export const CATEGORIES = [
  "home", "watch", "comments", "shorts", "stories", "editor", "upload", "audio", "podcasts", "live",
  "profile", "groups", "playlists", "tips", "ads", "chat", "notifications", "leaderboard", "sharing",
  "account", "settings", "general",
] as const;

export const HELP_SCOPE =
  "help_3speak answers how-to, where-is-the-button, FAQ and general questions about using 3Speak. For deep technical questions (the code, APIs, self-hosting, encoders, bugs needing a developer), do not guess: send the user to the 3Speak community on Discord or Telegram.";

function supportLine(kb: Knowledge | null): string {
  const s = kb?.support ?? { discord: "https://discord.com/invite/NSFS2VGj83", telegram: "https://t.me/threespeak", faq: "https://3speak.tv/faq", x: "" };
  return `More help: FAQ ${s.faq} · Discord ${s.discord} · Telegram ${s.telegram}`;
}

export function registerHelpTools(server: McpServer, h: Helpers) {
  server.registerTool(
    "help_3speak",
    {
      title: "3Speak help",
      description:
        "How to use 3Speak (3speak.tv): where buttons and menus are, how to upload a video, Short, Story or podcast, go live, edit or hide a video, earn and get paid, the wallet, tips, points, playlists, communities, settings, log in and accounts, plus the official FAQ. Use this for ANY usability, how-to or FAQ question about 3Speak before answering from memory. Pass the user's question in their words (in English). Out of scope: deep technical or code questions; for those, point the user to the Discord or Telegram links this tool returns.",
      inputSchema: {
        question: z.string().min(2).max(300).describe('The user\'s question in English, e.g. "where do I upload a short"'),
      },
      annotations: { ...ro, title: "3Speak help" },
      _meta: META,
    },
    h.timed("help_3speak", async ({ question }: { question: string }) => {
      const kb = loadKnowledge();
      if (!kb) return h.errorResult(`The 3Speak help guide is not available right now. ${supportLine(null)}`);
      const hits = searchSections(question);
      const verified = guidesVerifiedAt(kb);
      const cats = [...new Set(hits.map((x) => x.section.category))];
      const changes = relevantChanges(kb, { since: verified, categories: cats, query: question, limit: 5 });

      const parts: string[] = [];
      if (hits.length) {
        parts.push(`3Speak help for "${question}" (3speak.tv ${kb.frontendVersion}):`);
        for (const { section } of hits) {
          parts.push(`\n### ${section.title}\n${section.text}${section.link ? `\n(${section.link})` : ""}`);
        }
      } else {
        parts.push(
          `No help section matches "${question}". Do not guess where buttons are. If this is a general question you can answer from the platform basics (videos are Hive posts owned by their creator; rewards pay out after about 7 days), do so briefly; otherwise send the user to the FAQ or the community.`,
        );
      }
      if (changes.length) {
        parts.push(
          `\nRecent changes on 3speak.tv that may affect this answer (newer than the guide; trust these over the guide where they differ):\n${changes
            .map((c) => `- ${c.date} (${c.version}, ${c.category}): ${c.summary}`)
            .join("\n")}`,
        );
      }
      parts.push(
        `\nHow to answer: explain in your own words, keep the **bold** button labels exactly as written, and say where they are on desktop vs mobile when the guide does. Where a guide section and an FAQ answer disagree on a label or place, the guide is newer: follow it. ${HELP_SCOPE}`,
        supportLine(kb),
      );
      return {
        content: [{ type: "text", text: parts.join("\n") }],
        structuredContent: {
          kind: "help",
          frontendVersion: kb.frontendVersion,
          sections: hits.map((x) => x.section),
          recentChanges: changes,
          support: kb.support,
        },
      };
    }),
  );

  server.registerTool(
    "whats_new",
    {
      title: "What's new on 3Speak",
      description:
        "Recent changes and new features on 3Speak (3speak.tv), from the official changelog, newest first. Use for \"what's new / what changed / new features\" questions, optionally for one part of the site (e.g. shorts, upload, live, tips).",
      inputSchema: {
        category: z.enum(CATEGORIES).optional().describe("Only changes to this part of 3Speak"),
        days: z.number().int().min(1).max(365).optional().describe("Only changes from the last N days (default 30)"),
        limit: z.number().int().min(1).max(50).optional().describe("How many entries, 1 to 50 (default 15)"),
      },
      annotations: { ...ro, title: "What's new on 3Speak" },
      _meta: META,
    },
    h.timed("whats_new", async ({ category, days, limit }: { category?: string; days?: number; limit?: number }) => {
      const kb = loadKnowledge();
      if (!kb) return h.errorResult(`The 3Speak changelog is not available right now. ${supportLine(null)}`);
      const since = new Date(Date.now() - (days ?? 30) * 86400_000).toISOString().slice(0, 10);
      const list = kb.changelog
        .filter((c) => c.date >= since && (!category || c.category === category))
        .sort((a, b) => compareVersions(b.version, a.version))
        .slice(0, limit ?? 15);
      const heading = `What's new on 3Speak${category ? ` (${category})` : ""} since ${since} (3speak.tv is at ${kb.frontendVersion}):`;
      const text = list.length
        ? `${heading}\n${list.map((c) => `- ${c.date} · ${c.category}: ${c.summary}`).join("\n")}`
        : `${heading}\nNo changes in that period.`;
      return { content: [{ type: "text", text }], structuredContent: { kind: "changelog", frontendVersion: kb.frontendVersion, entries: list } };
    }),
  );
}
