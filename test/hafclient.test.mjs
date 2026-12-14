// blockAt: a time becomes its block through HAF's own lookup; counting back from
// the head block is only the fallback. Offline: fetch is replaced, nothing leaves
// the process.
import { test } from "node:test";
import assert from "node:assert/strict";

const HEAD = 100_000;
const headTime = new Date();
const asked = [];
let lookupFails = false;

globalThis.fetch = async (url) => {
  const u = new URL(url);
  asked.push(decodeURIComponent(u.pathname + u.search));
  const json = (v) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  if (u.pathname === "/hafah-api/headblock") return json(HEAD);
  if (u.pathname === `/hafah-api/blocks/${HEAD}/header`) return json({ timestamp: headTime.toISOString().slice(0, 19) });
  if (u.pathname === "/hafah-api/global-state") return lookupFails ? new Response("down", { status: 500 }) : json({ block_num: 77_777 });
  return new Response("not found", { status: 404 });
};
process.env.HAF_NODES = "https://haf.invalid";
const { blockAt } = await import("../dist/hafclient.js");

test("blockAt: a past time is looked up in HAF, not counted back in 3 s steps", async () => {
  asked.length = 0;
  assert.equal(await blockAt(new Date("2026-09-28T00:00:00Z")), 77_777);
  assert.ok(asked.includes("/hafah-api/global-state?block-num=2026-09-28 00:00:00"), asked.join("\n"));
});

test("blockAt: counts back from the head block when the lookup fails", async () => {
  lookupFails = true;
  try {
    const hourAgo = new Date(headTime.getTime() - 3_600_000);
    assert.equal(await blockAt(hourAgo), HEAD - 1200);
  } finally {
    lookupFails = false;
  }
});

test("blockAt: the last few minutes and the future need no lookup", async () => {
  asked.length = 0;
  assert.equal(await blockAt(new Date(headTime.getTime() - 60_000)), HEAD - 20);
  assert.equal(await blockAt(new Date(headTime.getTime() + 60_000)), HEAD);
  assert.ok(!asked.some((p) => p.startsWith("/hafah-api/global-state")), asked.join("\n"));
});
