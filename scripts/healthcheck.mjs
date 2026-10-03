// Health monitor, run every 2 minutes by 3speak-mcp-health.timer.
// Checks the public /health (through Cloudflare + nginx) and the local port,
// posts to Discord after 2 failed checks in a row, and again on recovery.
import { readFileSync, writeFileSync } from "node:fs";

const publicUrl = (process.env.PUBLIC_URL || "https://mcp.3speak.tv").replace(/\/+$/, "");
const localUrl = `http://127.0.0.1:${process.env.PORT || 4100}`;
const webhook = process.env.DISCORD_WEBHOOK_URL || "";
const stateFile = process.env.HEALTH_STATE || "./data/health-state.json";
const FAILS_BEFORE_ALERT = 2;

async function probe(base) {
  try {
    const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(10_000), headers: { "user-agent": "3speak-mcp-healthcheck" } });
    if (!r.ok) return { ok: false, why: `HTTP ${r.status}` };
    const body = await r.json();
    const hiveUp = (body.hive || []).filter((n) => n.up).length;
    return { ok: body.ok === true, hiveUp, why: body.ok ? "" : "ok=false" };
  } catch (e) {
    return { ok: false, why: e?.name === "TimeoutError" ? "timeout" : String(e?.cause?.code || e?.message || e) };
  }
}

let state = { fails: 0, alerted: false, since: null, hiveAlerted: false };
try {
  state = { ...state, ...JSON.parse(readFileSync(stateFile, "utf8")) };
} catch {
  /* first run */
}

async function notify(content) {
  if (!webhook) return console.log("no DISCORD_WEBHOOK_URL, would send:", content);
  const r = await fetch(webhook, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "3Speak MCP", content, allowed_mentions: { parse: [] } }),
    signal: AbortSignal.timeout(10_000),
  }).catch((e) => ({ ok: false, status: String(e?.message || e) }));
  if (!r.ok) console.error("discord webhook failed:", r.status);
}

const pub = await probe(publicUrl);
const now = new Date().toISOString();

if (pub.ok) {
  if (state.alerted) await notify(`✅ ${publicUrl} is back up (down since ${state.since}).`);
  if (pub.hiveUp === 0 && !state.hiveAlerted) {
    await notify(`⚠️ ${publicUrl}: all Hive API nodes are failing. Login and actions will not work.`);
    state.hiveAlerted = true;
  } else if (pub.hiveUp > 0 && state.hiveAlerted) {
    await notify(`✅ ${publicUrl}: Hive API nodes reachable again.`);
    state.hiveAlerted = false;
  }
  state = { ...state, fails: 0, alerted: false, since: null };
} else {
  state.fails += 1;
  state.since ??= now;
  if (state.fails >= FAILS_BEFORE_ALERT && !state.alerted) {
    const local = await probe(localUrl);
    const where = local.ok ? "the service is up locally, so nginx, TLS or Cloudflare is failing" : `the service itself is down (${local.why})`;
    await notify(`🔴 ${publicUrl}/health failing (${pub.why}) since ${state.since}: ${where}. Check: journalctl -u 3speak-mcp`);
    state.alerted = true;
  }
}

writeFileSync(stateFile, JSON.stringify(state));
console.log(`health ${pub.ok ? "ok" : "FAIL " + pub.why}, fails=${state.fails}`);
