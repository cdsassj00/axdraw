/**
 * The Worker and the room client against a stand-in for AXDraw that can be
 * made to fail: things a healthy local site never does.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { lib } from "./load.mjs";

const SITE = "https://axdraw.org";
const ROOM = { id: "0123456789abcdef01234567", key: "AAECAwQFBgcICQoLDA0ODw" };
const ROOM_URL = `${SITE}/#room=${ROOM.id},${ROOM.key}`;
const BOX = [{ type: "rectangle", x: 0, y: 0, width: 200, height: 90, label: "비밀 계획 4417" }];

const { outputFiles } = await build({ entryPoints: [fileURLToPath(new URL("../../src/worker.ts", import.meta.url))], bundle: true, write: false, platform: "node", format: "esm", target: "node20" });
const { default: worker } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

const keyOf = () => crypto.subtle.importKey("raw", Buffer.from(ROOM.key, "base64url"), "AES-GCM", false, ["encrypt", "decrypt"]);
async function seal(value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return Buffer.concat([iv, new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyOf(), new TextEncoder().encode(JSON.stringify(value))))]);
}
async function unseal(data) {
  const bytes = new Uint8Array(data);
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, await keyOf(), bytes.slice(12))));
}
const empty = (store = "r2") => new Response("{}", { status: 404, headers: { "x-room-version": "0", "x-room-store": store } });

let address = 0;
async function callWorker(env, name, args) {
  const request = new Request("https://mcp.example/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "cf-connecting-ip": `192.0.2.${++address}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const response = await worker.fetch(request, env);
  // Clients of the older protocol get their one answer as an event stream.
  const text = await response.text();
  return { status: response.status, body: JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text) };
}
/** Everything printed while `work` runs. */
async function printed(work) {
  const lines = [];
  const kept = {};
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    kept[level] = console[level];
    console[level] = (...args) => lines.push(args.map(String).join(" "));
  }
  try {
    await work();
  } finally {
    Object.assign(console, kept);
  }
  return lines;
}

test("the domain check serves the issued token and nothing else", async () => {
  const ask = (env) => worker.fetch(new Request("https://mcp.example/.well-known/openai-apps-challenge"), env);
  const issued = await ask({ OPENAI_APPS_CHALLENGE: "issued-token-123\n" });
  assert.equal(issued.status, 200);
  assert.match(issued.headers.get("content-type"), /^text\/plain/);
  assert.equal(await issued.text(), "issued-token-123");
  for (const env of [{}, { OPENAI_APPS_CHALLENGE: "" }, { OPENAI_APPS_CHALLENGE: "  " }]) assert.equal((await ask(env)).status, 404);
});

test("the site is the only place ever contacted, whatever the link says", async () => {
  const asked = [];
  const env = { AXDRAW: { fetch: async (request) => (asked.push(request.url), empty()) } };
  for (const url of [
    `https://evil.example/#room=${ROOM.id},${ROOM.key}`,
    `https://axdraw.org.evil.example/#room=${ROOM.id},${ROOM.key}`,
    `https://axdraw.org@evil.example/#room=${ROOM.id},${ROOM.key}`,
    `http://169.254.169.254/#room=${ROOM.id},${ROOM.key}`,
    `http://localhost:8787/#room=${ROOM.id},${ROOM.key}`,
    `file:///etc/passwd#room=${ROOM.id},${ROOM.key}`,
    `${SITE}/#room=../../account,${ROOM.key}`,
  ]) {
    const { body } = await callWorker(env, "axdraw_read_drawing", { url });
    assert.equal(body.result.isError, true, url);
  }
  assert.deepEqual(asked, []);
  await callWorker(env, "axdraw_read_drawing", { url: ROOM_URL });
  assert.ok(asked.length > 0 && asked.every((url) => url.startsWith(`${SITE}/api/rooms/${ROOM.id}/`)), asked.join());
  assert.ok(asked.every((url) => !url.includes(ROOM.key)), "the key must never leave in a request");
});

test("AXDraw being down is reported as such, and nothing private is printed", async () => {
  const failing = {
    "answers 500": async () => new Response("boom", { status: 500 }),
    "cannot be reached": async () => {
      throw new Error(`connect failed for ${ROOM_URL}`);
    },
    "answers nonsense": async () => new Response("<html>", { status: 200 }),
  };
  for (const [what, fetch] of Object.entries(failing)) {
    const results = [];
    const lines = await printed(async () => {
      results.push(await callWorker({ AXDRAW: { fetch } }, "axdraw_draw_live", { room_url: ROOM_URL, elements: BOX }));
      results.push(await callWorker({ AXDRAW: { fetch } }, "axdraw_create_drawing", { elements: BOX }));
    });
    for (const { body } of results) {
      assert.equal(body.result.isError, true, what);
      assert.ok(!JSON.stringify(body).includes("connect failed"), "inner errors stay inside");
    }
    assert.match(results[0].body.result.content[0].text, what === "answers nonsense" ? /WRONG_KEY/ : /UNAVAILABLE/, what);
    for (const secret of [ROOM.key, ROOM.id, "4417", "192.0.2."]) assert.ok(!lines.join("\n").includes(secret), `${what}: printed ${secret}`);
  }
});

test("a room saved faster than we can keep up ends in CONFLICT, not in lost work", async () => {
  let puts = 0;
  const backend = {
    siteOrigin: SITE,
    fetch: async (path, init = {}) => (init.method === "PUT" ? (puts++, Response.json({ error: "conflict", version: puts }, { status: 409 })) : empty()),
  };
  await assert.rejects(new lib.AxDraw(backend).drawLive({ room_url: ROOM_URL, elements: lib.elementsSchema.parse(BOX) }), (error) => error.code === "CONFLICT");
  assert.equal(puts, 6);
});

/** Someone with the room open, who answers hello with their canvas. */
function peer(seen) {
  return async (_path, onMessage) => ({
    send: async (data) => {
      const message = await unseal(data);
      seen.push(message);
      if (message.t === "hello") onMessage(new Uint8Array(await seal({ t: "scene", from: "someone", full: true, elements: [], files: {} })).buffer);
    },
    close: () => {},
  });
}

test("on the slower fallback store it only announces, and says so", async () => {
  const requests = [];
  const seen = [];
  const backend = { siteOrigin: SITE, fetch: async (_path, init = {}) => (requests.push(init.method ?? "GET"), empty("kv")), connect: peer(seen) };
  const drawn = await new lib.AxDraw(backend).drawLive({ room_url: ROOM_URL, elements: lib.elementsSchema.parse(BOX) });
  assert.equal(drawn.status, "drawn");
  assert.ok(!requests.includes("PUT"));
  assert.ok(seen.some((message) => message.t === "scene" && message.elements.length === 2));
  assert.ok(drawn.warnings?.length, "the caller has to hear that it was not saved");
  // Nobody there and nowhere safe to save: that has to be an error.
  const alone = { ...backend, connect: async () => ({ send: () => {}, close: () => {} }) };
  await assert.rejects(new lib.AxDraw(alone).drawLive({ room_url: ROOM_URL, elements: lib.elementsSchema.parse(BOX) }), (error) => error.code === "UNAVAILABLE");
});
