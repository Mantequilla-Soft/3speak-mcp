import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";

// One MCP Apps UI resource (rendered by ChatGPT and Claude) for every tool:
// video cards with an inline player, or a prepared action with a sign button.

export const WIDGET_URI = "ui://3speak/widget-v3.html";
const MIME = "text/html;profile=mcp-app";

const here = dirname(fileURLToPath(import.meta.url));
let html: string | null = null;

function widgetHtml(): string {
  if (html) return html;
  const js = readFileSync(join(here, "public", "widget.js"), "utf8").replace(/<\/script/gi, "<\\/script");
  const css = readFileSync(join(here, "..", "web", "widget.css"), "utf8");
  // Roboto and the logo come from this server (listed in resourceDomains).
  const fonts = [400, 500, 700]
    .map((w) => `@font-face{font-family:Roboto;font-weight:${w};font-display:swap;src:url(${config.publicUrl}/static/fonts/roboto-${w}.woff2) format("woff2")}`)
    .join("");
  html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><style>${fonts}${css}</style></head><body><div id="root"></div><script>window.__MCP_PUBLIC_URL=${JSON.stringify(config.publicUrl)};</script><script>${js}</script></body></html>`;
  return html;
}

// Thumbnails come from 3Speak and the usual Hive image hosts; others show a placeholder.
const IMAGE_HOSTS = [
  "https://ipfs-3speak.b-cdn.net",
  "https://img.3speak.tv",
  "https://images.3speak.tv",
  "https://files.peakd.com",
  "https://images.hive.blog",
  "https://i.ecency.com",
  "https://images.ecency.com",
];

export function registerWidget(server: McpServer) {
  const csp = {
    connectDomains: [config.publicUrl],
    resourceDomains: [config.publicUrl, ...IMAGE_HOSTS],
    frameDomains: ["https://play.3speak.tv"],
  };
  server.registerResource(
    "3speak-widget",
    WIDGET_URI,
    { title: "3Speak videos", description: "Video cards with an inline 3Speak player", mimeType: MIME },
    async () => ({
      contents: [
        {
          uri: WIDGET_URI,
          mimeType: MIME,
          text: widgetHtml(),
          _meta: {
            // No ui.domain: its format is host specific (Claude wants
            // {sha256(connector url)}.claudemcpcontent.com and refuses to render
            // anything else). We do not need a stable sandbox origin.
            ui: { prefersBorder: false, csp },
            // older ChatGPT field names, kept for compatibility
            "openai/widgetDomain": config.publicUrl,
            "openai/widgetCSP": { connect_domains: csp.connectDomains, resource_domains: csp.resourceDomains, frame_domains: csp.frameDomains },
            "openai/widgetDescription": "Shows 3Speak videos as cards; clicking one plays it inline.",
            "openai/widgetPrefersBorder": false,
          },
        },
      ],
    }),
  );
}
