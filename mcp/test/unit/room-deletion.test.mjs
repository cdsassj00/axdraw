/**
 * The room's own deletion logic against storage that fails, which a local
 * Cloudflare never does on request. Made-up data only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

const { Room } = await import("../../../worker/index.js");

const key = randomBytes(32).toString("base64url");
const proof = createHash("sha256").update(key).digest("hex");
const ID = "syntheticroom";

function world() {
  const objects = new Map();
  const kv = new Map();
  const kept = new Map();
  const broken = { r2: false, kv: false, db: false };
  const codes = { left: 1 };
  const alarm = { at: null };
  const fail = (what) => {
    if (broken[what]) throw new Error("storage outage");
  };
  const env = {
    ROOM_SCENES: {
      head: async (name) => (objects.has(name) ? { uploaded: new Date(0), customMetadata: {} } : null),
      get: async (name) => (objects.has(name) ? { body: objects.get(name), arrayBuffer: async () => objects.get(name), uploaded: new Date(0) } : null),
      put: async (name, body) => void objects.set(name, body),
      delete: async (names) => (fail("r2"), [names].flat().forEach((name) => objects.delete(name))),
      list: async ({ prefix }) => ({ objects: [...objects.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ key: name })), truncated: false }),
    },
    SCENES: {
      get: async (name) => (kv.has(name) ? new Response(kv.get(name)).body : null),
      delete: async (name) => (fail("kv"), void kv.delete(name)),
    },
    DB: {
      batch: async () => [],
      exec: async () => {},
      prepare: (sql) => {
        const statement = { bind: () => statement, first: async () => null, all: async () => ({ results: [] }), run: async () => (/^DELETE FROM join_codes/.test(sql) && (fail("db"), (codes.left = 0)), { meta: { changes: 1 } }) };
        return statement;
      },
    },
  };
  const state = {
    storage: {
      get: async (name) => structuredClone(kept.get(name)),
      put: async (name, value) => void kept.set(name, structuredClone(value)),
      delete: async (name) => kept.delete(name),
      setAlarm: async (at) => void (alarm.at = at),
      deleteAlarm: async () => void (alarm.at = null),
    },
    getWebSockets: () => [],
    setWebSocketAutoResponse: () => {},
    blockConcurrencyWhile: (work) => work(),
  };
  objects.set(`room/${ID}`, "sealed");
  objects.set(`history/room/${ID}/1`, "older");
  kv.set(`room:${ID}`, "oldest");
  kept.set("owner", proof);
  kept.set("version", 3);
  return { env, state, objects, kv, kept, broken, codes, alarm, room: () => new Room(state, env) };
}
const ask = async (room, action, details = {}) => {
  const response = await room.fetch(new Request(`https://room/${action}`, { method: "POST", body: JSON.stringify({ id: ID, ...details }) }));
  return { status: response.status, ...(await response.json()) };
};
const save = (room) => room.fetch(new Request(`https://axdraw.org/api/rooms/${ID}/scene`, { method: "PUT", body: "again" }));
const left = ({ objects, kv, codes }) => objects.size + kv.size + codes.left;

for (const outage of ["r2", "kv", "db"]) {
  test(`an outage of ${outage} half-way: blocked at once, finished by the alarm`, async () => {
    const at = world();
    at.broken[outage] = true;
    const room = at.room();
    const answer = await ask(room, "delete", { key });
    assert.deepEqual([answer.status, answer.erased], [202, false], "says it is not finished");
    assert.ok(at.alarm.at > Date.now(), "a retry is set");
    assert.equal((await save(room)).status, 410, "no save in the meantime");

    // The object may be evicted and started again before the alarm.
    const later = at.room();
    await later.alarm();
    assert.ok(left(at) > 0 && at.alarm.at !== null, "still failing: tries again later");
    assert.equal((await save(later)).status, 410);

    at.broken[outage] = false;
    await later.alarm();
    assert.equal(left(at), 0, "everything is gone");
    assert.equal(at.alarm.at, null, "and it stops trying");
    assert.deepEqual(await ask(later, "delete", { key }), { status: 200, ok: true, erased: true });
    assert.equal((await save(later)).status, 410, "still refused afterwards");
    assert.equal(left(at), 0);
  });
}

test("a wrong key changes nothing", async () => {
  const at = world();
  for (const wrong of [undefined, "", proof, randomBytes(32).toString("base64url")]) assert.equal((await ask(at.room(), "delete", { key: wrong })).status, 403);
  assert.equal(left(at), 4);
  assert.equal(at.kept.has("gone"), false);
});

test("a held room is erased only after 14 days without objection, or when urgent", async () => {
  const day = 24 * 60 * 60 * 1000;
  for (const [days, urgent, status] of [[0, false, 409], [13.9, false, 409], [14.1, false, 200], [0, true, 200], [0, "yes", 409]]) {
    const at = world();
    const room = at.room();
    assert.equal((await ask(room, "hold")).status, 200);
    at.kept.set("gone", { ...at.kept.get("gone"), at: Date.now() - days * day });
    assert.equal((await ask(room, "erase", { urgent })).status, status, `${days} days, urgent: ${urgent}`);
    assert.equal(left(at), status === 200 ? 0 : 4);
  }
});

test("holding twice does not restart the 14 days", async () => {
  const at = world();
  const room = at.room();
  await ask(room, "hold");
  at.kept.set("gone", { ...at.kept.get("gone"), at: 1000 });
  await ask(room, "hold");
  assert.equal(at.kept.get("gone").at, 1000);
});
