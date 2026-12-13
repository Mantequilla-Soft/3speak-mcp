// Client ID metadata document fetches: address checks inside the connection's
// DNS lookup, no redirects, JSON only, size and time caps, caching. Uses a local
// plain-http server in place of the https one; needs no network.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";

const { isBlockedAddress, guardedLookup, fetchJsonDocument, clientIdUrlProblem, fetchClientMetadataDocument } = await import("../dist/auth/cimd.js");

let server;
let port;
let hits = 0;
const big = JSON.stringify({ pad: "x".repeat(40 * 1024) });

before(async () => {
  server = createServer((req, res) => {
    hits++;
    const json = (body, type = "application/json") => {
      res.writeHead(200, { "content-type": type });
      res.end(body);
    };
    switch (req.url) {
      case "/ok":
        return json(JSON.stringify({ client_id: "x", hello: "world" }));
      case "/ok-charset":
        return json('{"a":1}', "application/json; charset=utf-8");
      case "/vendor":
        return json('{"a":2}', "application/vnd.example+json");
      case "/redirect":
        res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
        return res.end();
      case "/html":
        return json('{"a":1}', "text/html");
      case "/none":
        res.writeHead(200);
        return res.end('{"a":1}');
      case "/big-chunked":
        res.writeHead(200, { "content-type": "application/json" });
        res.write(big.slice(0, 20_000));
        setTimeout(() => res.end(big.slice(20_000)), 20);
        return;
      case "/big-length":
        res.writeHead(200, { "content-type": "application/json", "content-length": String(Buffer.byteLength(big)) });
        return res.end(big);
      case "/slow":
        res.writeHead(200, { "content-type": "application/json" });
        res.write("{");
        return; // never ends
      case "/bad-json":
        return json("{nope");
      default:
        res.writeHead(404);
        return res.end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  port = server.address().port;
});
after(() => {
  server.closeAllConnections?.();
  server.close();
});

test("blocked addresses: private, loopback, link-local, metadata, reserved, IPv6 forms of them", () => {
  const blocked = [
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "127.8.8.8", "169.254.169.254", "172.16.0.1", "172.31.255.255",
    "192.0.0.170", "192.0.2.1", "192.168.1.1", "198.18.0.1", "198.51.100.1", "203.0.113.1", "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255",
    "::", "::1", "[::1]", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:169.254.169.254", "::127.0.0.1", "64:ff9b::a9fe:a9fe", "2002:7f00:1::1",
    "2001:0:4136:e378::1", "2001:db8::1", "fc00::1", "fd00:ec2::254", "fe80::1", "fe80::1%eth0", "febf::1", "fec0::1", "ff02::1",
    "not-an-ip", "", "localhost",
  ];
  const allowed = ["1.1.1.1", "8.8.8.8", "104.16.1.1", "172.32.0.1", "100.128.0.1", "::ffff:8.8.8.8", "2606:4700:4700::1111", "2a00:1450:4001::1"];
  for (const ip of blocked) assert.equal(isBlockedAddress(ip), true, ip);
  for (const ip of allowed) assert.equal(isBlockedAddress(ip), false, ip);
});

const resolveTo = (...addrs) => {
  const fn = (host, cb) => {
    fn.calls++;
    setImmediate(() => cb(null, addrs.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))));
  };
  fn.calls = 0;
  return fn;
};
const lookupOnce = (lookup, opts) => new Promise((res) => lookup("client.example", opts, (err, a, f) => res({ err, a, f })));

test("guarded lookup: every address must be public; both callback forms", async () => {
  const pub = guardedLookup(resolveTo("1.1.1.1", "2606:4700:4700::1111"));
  const all = await lookupOnce(pub, { all: true });
  assert.equal(all.err, null);
  assert.deepEqual(all.a.map((x) => x.address), ["1.1.1.1", "2606:4700:4700::1111"]);
  const one = await lookupOnce(pub, {});
  assert.deepEqual([one.a, one.f], ["1.1.1.1", 4]);
  for (const addrs of [["1.1.1.1", "10.0.0.1"], ["169.254.169.254"], ["::ffff:127.0.0.1"], []]) {
    const r = await lookupOnce(guardedLookup(resolveTo(...addrs)), { all: true });
    assert.equal(r.err?.code, "ENOTPUBLIC", addrs.join(","));
  }
});

// Plain http to the local server; the guarded lookup maps every host to it.
const local = (resolve, extra = {}) => ({ request: httpRequest, port, lookup: guardedLookup(resolve, () => false), ...extra });
const get = (path, opts) => fetchJsonDocument(new URL(`https://client.example${path}`), opts);

test("fetch: JSON documents are read, the DNS answer is used once for the connection", async () => {
  const resolve = resolveTo("127.0.0.1");
  assert.deepEqual(await get("/ok", local(resolve)), { client_id: "x", hello: "world" });
  assert.equal(resolve.calls, 1, "one DNS answer, checked and used by the socket");
  assert.deepEqual(await get("/ok-charset", local(resolveTo("127.0.0.1"))), { a: 1 });
  assert.deepEqual(await get("/vendor", local(resolveTo("127.0.0.1"))), { a: 2 });
});

test("fetch: a host resolving to a non-public address is never contacted", async () => {
  const before = hits;
  // the default check refuses 127.0.0.1, which is where the server is
  await assert.rejects(get("/ok", { request: httpRequest, port, lookup: guardedLookup(resolveTo("127.0.0.1")) }), /not public/);
  await assert.rejects(get("/ok", { request: httpRequest, port, lookup: guardedLookup(resolveTo("8.8.8.8", "127.0.0.1")) }), /not public/);
  for (const host of ["127.0.0.1", "[::1]", "[::ffff:127.0.0.1]", "169.254.169.254", "0x7f000001"]) {
    await assert.rejects(fetchJsonDocument(new URL(`https://${host}/ok`), { request: httpRequest, port }), /not public/, host);
  }
  assert.equal(hits, before, "no request reached the server");
});

test("fetch: no redirects, JSON content type only, size and time caps, valid JSON", async () => {
  const o = () => local(resolveTo("127.0.0.1"));
  await assert.rejects(get("/redirect", o()), /HTTP 302: redirects are not followed/);
  await assert.rejects(get("/html", o()), /content type is not JSON/);
  await assert.rejects(get("/none", o()), /content type is not JSON/);
  await assert.rejects(get("/big-chunked", o()), /too large/);
  await assert.rejects(get("/big-length", o()), /too large/);
  await assert.rejects(get("/bad-json", o()), /not valid JSON/);
  await assert.rejects(get("/missing", o()), /HTTP 404/);
  const t = Date.now();
  await assert.rejects(get("/slow", local(resolveTo("127.0.0.1"), { timeoutMs: 300 })), /timeout/);
  assert.ok(Date.now() - t < 2000);
});

test("client_id URLs: https on the default port, no credentials or fragment, bounded length", () => {
  assert.equal(clientIdUrlProblem("https://client.example/oauth/metadata.json"), null);
  assert.equal(clientIdUrlProblem("http://client.example/m.json"), "not https");
  assert.equal(clientIdUrlProblem("https://client.example:8443/m.json"), "port in the URL");
  assert.equal(clientIdUrlProblem("https://u:p@client.example/m.json"), "credentials in the URL");
  assert.equal(clientIdUrlProblem("https://client.example/m.json#x"), "fragment in the URL");
  assert.equal(clientIdUrlProblem("https://client.example/" + "a".repeat(1100)), "client_id too long");
  assert.equal(clientIdUrlProblem("https://"), "not a URL");
});

test("metadata documents are cached and fetched once at a time", async () => {
  const id = "https://cache.example/m.json";
  const doc = { client_id: id, client_name: "Cached", redirect_uris: ["https://cache.example/cb"] };
  let fetches = 0;
  const fetchDoc = async () => {
    fetches++;
    await new Promise((r) => setTimeout(r, 30));
    return doc;
  };
  const [a, b] = await Promise.all([fetchClientMetadataDocument(id, fetchDoc), fetchClientMetadataDocument(id, fetchDoc)]);
  assert.equal(a.client_name, "Cached");
  assert.equal(b, a);
  assert.equal((await fetchClientMetadataDocument(id, fetchDoc)).client_id, id);
  assert.equal(fetches, 1, "concurrent and later calls share one fetch");

  // failures are cached too (for a shorter time)
  const bad = "https://fail.example/m.json";
  let failed = 0;
  const failing = async () => {
    failed++;
    throw new Error("HTTP 500");
  };
  assert.equal(await fetchClientMetadataDocument(bad, failing), undefined);
  assert.equal(await fetchClientMetadataDocument(bad, failing), undefined);
  assert.equal(failed, 1);

  // a URL outside the rules is never fetched
  let never = 0;
  assert.equal(await fetchClientMetadataDocument("https://x.example:444/m.json", async () => (never++, doc)), undefined);
  assert.equal(never, 0);
});
