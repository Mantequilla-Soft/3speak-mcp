// Calls every public tool against a running server: node scripts/smoke.mjs [url]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const url = process.argv[2] || "http://localhost:4100/mcp";
const client = new Client({ name: "smoke", version: "1" });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));
const { tools } = await client.listTools();
console.log("tools:", tools.map((t) => t.name).join(", "));
const res = await client.listResources();
console.log("resources:", res.resources.map((r) => `${r.uri} (${r.mimeType})`).join(", "));
const calls = [
  ["search_videos", { query: "cooking", limit: 3 }],
  ["trending_videos", { limit: 3 }],
  ["new_videos", { limit: 3 }],
  ["shorts", { limit: 3 }],
  ["get_video", { url: "https://3speak.tv/watch?v=tibfox/tibbi-talks-why-do-we-have-142" }],
  ["related_videos", { author: "suraiyaaktar", permlink: "ooiwgclc", limit: 3 }],
  ["channel_videos", { username: "@tibfox", limit: 3 }],
  ["whoami", {}],
];
for (const [name, args] of calls) {
  const t = Date.now();
  const r = await client.callTool({ name, arguments: args });
  const text = r.content?.[0]?.text ?? "";
  console.log(`\n=== ${name} ${r.isError ? "ERROR " : ""}(${Date.now() - t} ms)\n${text.slice(0, 700)}`);
  if (r._meta) console.log("_meta:", JSON.stringify(r._meta));
  if (r.structuredContent?.videos?.[0]) console.log("first:", JSON.stringify(r.structuredContent.videos[0]));
}
await client.close();
