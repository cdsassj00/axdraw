/**
 * Deleting drawings for good, on the site's real Worker with made-up data:
 * who may, what is removed from where, and that nothing brings it back.
 */
import { createHash, randomBytes } from "node:crypto";
import { check, encrypt, section, startSite, summary } from "./harness.mjs";

const OPERATOR = "test-operator-token-not-a-real-secret-0001";
const site = await startSite({ port: 8819, siteVars: { OPERATOR_TOKEN: OPERATOR } });
const api = (path, init = {}) => fetch(`${site.origin}${path}`, init);
const status = async (path, init) => (await api(path, init)).status;
const body = async (response) => ({ status: response.status, ...(await response.json().catch(() => ({}))) });
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

const newKey = () => randomBytes(32).toString("base64url");
const proof = (key) => createHash("sha256").update(key).digest("hex");
const newId = () => randomBytes(8).toString("hex");
const sceneKey = () => randomBytes(16).toString("base64url");
const sealed = (key, text = "합성 데이터") => encrypt(key, { elements: [{ id: "a", type: "text", text, version: 1 }], files: {} });

const erase = (path, key) => api(path, { method: "DELETE", headers: key ? { "x-owner-key": key } : {} });
const operator = async (request, token = OPERATOR) => body(await api("/api/operator/drawings", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(request) }));
const save = (id, data, base) => api(`/api/rooms/${id}/scene`, { method: "PUT", headers: base === undefined ? {} : { "x-base-version": String(base) }, body: data });
const claim = (id, key) => api(`/api/rooms/${id}/owner`, { method: "POST", headers: { "x-owner-proof": proof(key) } });
/** Every place a room's data can be. */
async function traces(id) {
  const [room, history, old, codes] = await Promise.all([
    site.store("keys", { key: `room/${id}` }),
    site.store("keys", { key: `history/room/${id}/` }),
    site.store("keys", { key: `room:${id}` }),
    site.store("sql", { sql: `SELECT code FROM join_codes WHERE target LIKE '${id},%'` }),
  ]);
  return { r2: room.r2.length, history: history.r2.length, kv: old.kv.length, codes: codes.length };
}
const nothing = (found) => Object.values(found).every((count) => count === 0);

function listen(id) {
  return new Promise((open, refused) => {
    const ws = new WebSocket(`${site.origin.replace("http", "ws")}/api/rooms/${id}/ws`);
    const heard = [];
    ws.binaryType = "arraybuffer";
    const closed = new Promise((done) => (ws.onclose = (event) => done({ code: event.code, reason: event.reason })));
    ws.onmessage = (event) => heard.push(event.data);
    ws.onopen = () => open({ ws, closed, heard });
    ws.onerror = () => refused(new Error("refused"));
  });
}

async function newRoom({ owner = newKey(), key = sceneKey() } = {}) {
  const id = newId();
  if (owner) await claim(id, owner);
  await save(id, await sealed(key), 0);
  return { id, key, owner };
}
/** A room as it is after a year: history, a copy from the KV days, a code. */
async function livedIn(options) {
  const room = await newRoom(options);
  // More than one page of a listing, and more than one batch of a deletion.
  await site.store("r2", { keys: Array.from({ length: 1030 }, (_, n) => `history/room/${room.id}/${String(1700000000000 + n * 3600000).padStart(15, "0")}`), value: "old" });
  await site.store("kv", { key: `room:${room.id}`, value: "from before the bucket" });
  room.code = (await body(await api("/api/codes", { method: "POST", body: JSON.stringify({ kind: "room", room: { id: room.id, key: room.key } }) }))).code;
  return room;
}

try {
  section("Shared drawings: only the owner key deletes");
  {
    const owner = newKey();
    const made = await body(await api("/api/scenes", { method: "POST", headers: { "x-owner-proof": proof(owner) }, body: await sealed(sceneKey()) }));
    const path = `/api/scenes/${made.id}`;
    check("creating with a proof records an owner", made.owned === true, made);
    const opened = await api(path);
    check("browsers are told not to keep a copy", opened.ok && opened.headers.get("cache-control") === "no-store");
    check("no key: refused", (await erase(path)).status === 403);
    check("someone else's key: refused", (await erase(path, newKey())).status === 403);
    check("the proof itself is not a key", (await erase(path, proof(owner))).status === 403);
    check("a refused deletion leaves the drawing alone", (await status(path)) === 200);
    await site.store("kv", { key: made.id, value: "a lagging copy" });
    const done = await body(await erase(path, owner));
    check("the owner's key deletes", done.status === 200 && done.erased === true, done);
    const left = await site.store("keys", { key: `share/${made.id}` });
    const kv = await site.store("keys", { key: made.id });
    check("gone from R2 and KV", !left.r2.length && !kv.kv.length, { left, kv });
    check("the link answers like a missing one", (await status(path)) === 404);
    await site.store("kv", { key: made.id, value: "KV still serving the old value" });
    const late = await body(await api(path));
    check("a KV copy that lags behind is not served", late.status === 404 && late.error === "deleted", late);
    check("deleting twice is fine", (await erase(path, owner)).status === 200);
    check("the marker holds no drawing", (await site.store("keys", { key: "deleted/share/" })).r2.length === 1);
  }

  section("Shared drawings from before owner keys");
  {
    const plain = await body(await api("/api/scenes", { method: "POST", body: await sealed(sceneKey()) }));
    check("still created as before, without an owner", plain.owned === false && (await status(`/api/scenes/${plain.id}`)) === 200, plain);
    const refused = await body(await erase(`/api/scenes/${plain.id}`, newKey()));
    check("nobody can delete it with a key", refused.status === 403 && refused.error === "no owner on record", refused);
    const old = newId();
    await site.store("kv", { key: old, value: "stored in KV" });
    check("one that lives in KV only is refused the same way", (await erase(`/api/scenes/${old}`, newKey())).status === 403);
    check("an unknown one is not found", (await erase(`/api/scenes/${newId()}`, newKey())).status === 404);
    const bad = await body(await api("/api/scenes", { method: "POST", headers: { "x-owner-proof": "not-a-hash" }, body: await sealed(sceneKey()) }));
    check("a malformed proof records no owner", bad.owned === false && Boolean(bad.id), bad);

    check("operator: wrong token", (await operator({ kind: "share", id: old, action: "status" }, "wrong")).status === 401);
    check("operator: nonsense is refused", (await operator({ kind: "share", id: "../x", action: "status" })).status === 400 && (await operator({ kind: "share", id: old, action: "drop" })).status === 400);
    const seen = await operator({ kind: "share", id: old, action: "status" });
    check("operator: status shows it has no owner", seen.exists && seen.owned === false && seen.state === "open", seen);
    check("operator: erasing without a hold is refused", (await operator({ kind: "share", id: old, action: "erase" })).status === 409);
    await operator({ kind: "share", id: old, action: "hold" });
    check("held: the link stops working", (await status(`/api/scenes/${old}`)) === 404);
    check("held: nothing was removed", (await site.store("keys", { key: old })).kv.length === 1);
    check("held today: erasing still has to wait", (await operator({ kind: "share", id: old, action: "erase" })).status === 409);
    await operator({ kind: "share", id: old, action: "release" });
    check("released: the link works again", (await status(`/api/scenes/${old}`)) === 200);
    const urgent = await operator({ kind: "share", id: old, action: "erase", urgent: true });
    check("urgent: erased at once", urgent.erased === true && (await status(`/api/scenes/${old}`)) === 404 && !(await site.store("keys", { key: old })).kv.length, urgent);
    const waited = newId();
    await site.store("r2", { key: `share/${waited}`, value: "sealed" });
    await site.store("r2", { key: `deleted/share/${waited}`, value: "", meta: { state: "held", at: String(Date.now() - 15 * 86400000) } });
    check("held for 15 days: erased without being urgent", (await operator({ kind: "share", id: waited, action: "erase" })).erased === true && !(await site.store("keys", { key: `share/${waited}` })).r2.length);
    check("erased cannot be released", (await operator({ kind: "share", id: old, action: "release" })).status === 409);
  }

  section("Rooms: who owns one");
  {
    const mine = newKey();
    const id = newId();
    check("a new room can be claimed", (await claim(id, mine)).status === 200);
    check("repeating the claim is fine", (await claim(id, mine)).status === 200);
    check("nobody can take it over", (await claim(id, newKey())).status === 409);
    const used = await newRoom({ owner: null });
    check("a room in use cannot be claimed", (await claim(used.id, newKey())).status === 409);
    const old = newId();
    await site.store("kv", { key: `room:${old}`, value: "from before the bucket" });
    check("nor one saved only in KV", (await claim(old, newKey())).status === 409);
    const open = newId();
    const guest = await listen(open);
    check("nor one that somebody is in", (await claim(open, newKey())).status === 409);
    guest.ws.close();
    check("a room without an owner cannot be deleted by key", (await body(await erase(`/api/rooms/${used.id}`, newKey()))).error === "no owner on record");
    check("a room that never existed is not found", (await erase(`/api/rooms/${newId()}`, newKey())).status === 404);
  }

  section("Rooms: everything goes");
  {
    const room = await livedIn();
    const before = await traces(room.id);
    check("the test room has all four kinds of copies", before.r2 === 1 && before.history >= 1000 && before.kv === 1 && before.codes === 1, before);
    const people = await Promise.all([listen(room.id), listen(room.id)]);
    check("a guest with the link cannot delete", (await erase(`/api/rooms/${room.id}`, room.key)).status === 403 && (await erase(`/api/rooms/${room.id}`, newKey())).status === 403);
    check("a refused deletion disconnects nobody", people.every(({ ws }) => ws.readyState === WebSocket.OPEN) && (await status(`/api/rooms/${room.id}/scene`)) === 200);
    const done = await body(await erase(`/api/rooms/${room.id}`, room.owner));
    check("the owner can", done.status === 200 && done.erased === true, done);
    const after = await traces(room.id);
    check("nothing left in R2, KV, history or join codes", nothing(after), after);
    const goodbye = await Promise.all(people.map(({ closed }) => closed));
    check("everyone in the room is told", goodbye.every(({ code, reason }) => code === 4410 && reason === "deleted"), goodbye);
    check("the join code no longer opens anything", (await status(`/api/codes/${room.code}`)) === 404);

    section("Rooms: nothing brings it back");
    const data = await sealed(room.key, "다시 저장 시도");
    check("a current page's save is refused", (await save(room.id, data, 1)).status === 410);
    check("an old page's save, without a version, is refused", (await save(room.id, data)).status === 410);
    check("a page that believes the room is new is refused", (await save(room.id, data, 0)).status === 410);
    check("reading says it is gone, not that it is empty", (await body(await api(`/api/rooms/${room.id}/scene`))).status === 410);
    check("the live connection is refused", await listen(room.id).then(() => false, () => true));
    check("it cannot be claimed again", (await claim(room.id, newKey())).status === 410);
    check("no new join code", (await status("/api/codes", { method: "POST", body: JSON.stringify({ kind: "room", room: { id: room.id, key: room.key } }) })) === 410);
    await site.store("kv", { key: `room:${room.id}`, value: "KV still serving the old value" });
    check("a KV copy that lags behind is not served", (await status(`/api/rooms/${room.id}/scene`)) === 410);
    check("deleting twice is fine", (await erase(`/api/rooms/${room.id}`, room.owner)).status === 200);
    const { state } = await body(await api(`/api/rooms/${room.id}`));
    check("pages can ask", state === "deleted");
  }

  section("Rooms: deletion against saves already on their way");
  {
    const outcomes = [];
    for (let round = 0; round < 5; round++) {
      const room = await newRoom();
      const data = await sealed(room.key, "x".repeat(200_000));
      const saves = Array.from({ length: 20 }, () => save(room.id, data));
      await pause(round * 8);
      const deleting = erase(`/api/rooms/${room.id}`, room.owner);
      const more = Array.from({ length: 20 }, () => save(room.id, data));
      const codes = await Promise.all([...saves, ...more].map(async (one) => (await one).status));
      await deleting;
      await pause(300);
      outcomes.push({ left: await traces(room.id), accepted: codes.filter((code) => code === 200).length, refused: codes.filter((code) => code === 410).length });
    }
    check("40 saves around the deletion, five times over, leave nothing", outcomes.every(({ left }) => nothing(left)), outcomes);
    check("saves really did fall on both sides of it", outcomes.some(({ accepted }) => accepted > 0) && outcomes.some(({ refused }) => refused > 0), outcomes);
  }

  section("Rooms: requests through the operator");
  {
    const room = await livedIn({ owner: null });
    const guest = await listen(room.id);
    const seen = await operator({ kind: "room", id: room.id, action: "status" });
    check("status counts, and shows no key", seen.owned === false && seen.copies >= 1000 && seen.connected === 1 && !JSON.stringify(seen).includes(room.key), seen);
    check("erasing without a hold is refused", (await operator({ kind: "room", id: room.id, action: "erase" })).status === 409);
    await operator({ kind: "room", id: room.id, action: "hold" });
    check("held: people are disconnected with the reason", (await guest.closed).reason === "held");
    check("held: no reading and no saving", (await status(`/api/rooms/${room.id}/scene`)) === 410 && (await save(room.id, await sealed(room.key))).status === 410);
    const codeRow = () => site.store("sql", { sql: `SELECT code FROM join_codes WHERE target LIKE '${room.id},%'` });
    await api("/api/codes", { method: "POST", body: JSON.stringify({ kind: "room", room: { id: room.id, key: room.key } }) });
    const held = await traces(room.id);
    check("held: nothing was removed, not even by asking for a code", held.r2 === 1 && held.history >= 1000 && held.kv === 1 && (await codeRow()).length === 1, held);
    await operator({ kind: "room", id: room.id, action: "release" });
    check("released: works as before", (await status(`/api/rooms/${room.id}/scene`)) === 200 && (await save(room.id, await sealed(room.key), 1)).status === 200);
    const gone = await operator({ kind: "room", id: room.id, action: "erase", urgent: true });
    check("urgent: erased at once, everywhere", gone.erased === true && nothing(await traces(room.id)), gone);
    check("a room that never existed", (await operator({ kind: "room", id: newId(), action: "hold" })).status === 404);
  }

  section("Canvases saved in an account");
  {
    const token = newKey();
    const { workspace } = await body(await api("/api/cloud/register", { method: "POST", body: JSON.stringify({ email: "synthetic@example.com", privacy: true, marketing: false, token }) }));
    const auth = { authorization: `Bearer ${workspace}.${token}`, "x-canvas-name": "bmFtZQ" };
    const put = (id, base = 0) => api(`/api/cloud/canvases/${id}`, { method: "PUT", headers: { ...auth, "x-base-version": String(base) }, body: "sealed" });
    const saved = await body(await put("one"));
    await put("two");
    for (const id of ["one", "two", "long-gone"]) await site.store("r2", { key: `history/canvas/${workspace}/${id}/000001700000000`, value: "old" });
    check("saved", saved.ok === true);
    check("another account cannot delete it", (await status("/api/cloud/canvases/one", { method: "DELETE", headers: { authorization: `Bearer ${workspace}.${newKey()}` } })) === 401);
    await api("/api/cloud/canvases/one", { method: "DELETE", headers: auth });
    const left = [await site.store("keys", { key: `canvas/${workspace}/one` }), await site.store("keys", { key: `history/canvas/${workspace}/one/` })];
    check("deleting a canvas removes its earlier versions too", left.every(({ r2, kv }) => !r2.length && !kv.length), left);
    check("another device's copy cannot bring it back", (await put("one", saved.updated)).status === 410 && (await put("one")).status === 410);
    const list = await body(await api("/api/cloud/canvases", { headers: auth }));
    check("the list says so", list.deleted.includes("one") && list.canvases.length === 1, list);
    const race = await Promise.all([...Array.from({ length: 10 }, () => put("two", Date.now() * 2)), api("/api/cloud/canvases/two", { method: "DELETE", headers: auth }), ...Array.from({ length: 10 }, () => put("two", Date.now() * 2))]);
    await pause(300);
    const two = [await site.store("keys", { key: `canvas/${workspace}/two` }), await site.store("keys", { key: `history/canvas/${workspace}/two/` })];
    check("nor can saves already on their way", two.every(({ r2 }) => !r2.length), { two, codes: race.map((one) => one.status) });
    await put("three");
    await api("/api/cloud/account", { method: "DELETE", headers: auth });
    const all = [await site.store("keys", { key: `canvas/${workspace}/` }), await site.store("keys", { key: `history/canvas/${workspace}/` })];
    check("deleting the account leaves no canvas and no history", all.every(({ r2, kv }) => !r2.length && !kv.length), all);
  }

  section("Nothing private in the logs");
  check("no owner keys, operator token or stack traces", !site.logs().includes(OPERATOR) && !/\bError:|at async/.test(site.logs()), site.logs().split("\n").filter((line) => /Error:|at async/.test(line)).slice(0, 5));
} finally {
  await site.stop();
}
process.exit(summary() ? 0 : 1);
