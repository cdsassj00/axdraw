import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { draw, keyed, lib, throwsCode } from "./load.mjs";

const example = (name) => JSON.parse(readFileSync(new URL(`../../examples/${name}.json`, import.meta.url), "utf8")).diagram;
const flow = () => {
  const sketch = draw(example("flowchart-refund"));
  return { elements: structuredClone(sketch.elements), ids: new Map([...keyed(sketch)].map(([key, object]) => [key, object.id])), objects: sketch.objects };
};
const update = (elements, updates) => {
  const before = new Map(elements.map((element) => [element.id, JSON.stringify(element)]));
  const result = lib.applyUpdates(elements, lib.updatesSchema.parse(updates), lib.randomIdSource());
  elements.push(...result.added);
  // Only what is reported as changed is sent to the room.
  for (const element of elements) if (before.get(element.id) !== JSON.stringify(element)) assert.ok(result.changed.includes(element), `${element.type} changed but not reported`);
  return result;
};
const get = (elements, id) => elements.find((element) => element.id === id);
/** What a person would see, without versions and timestamps. */
const look = (elements) =>
  new Map(elements.filter((element) => !element.isDeleted).map((element) => [element.id, JSON.stringify({ ...element, version: 0, updated: 0, versionNonce: 0, seed: 0, startBinding: element.startBinding?.elementId, endBinding: element.endBinding?.elementId }, (key, value) => (typeof value === "number" ? Math.round(value * 10) / 10 + 0 : value))]));

const keyedParts = (objects, key) => objects.find((object) => object.key === key).part_ids.length;

test("moving a shape takes its label along and connectors follow", () => {
  const { elements, ids } = flow();
  const id = ids.get("within");
  const before = structuredClone(elements);
  const result = update(elements, [{ id, dx: 300, dy: 40 }]);
  const [was, now] = [get(before, id), get(elements, id)];
  assert.deepEqual([now.x - was.x, now.y - was.y], [300, 40]);
  const label = was.boundElements.find((entry) => entry.type === "text").id;
  assert.equal(Math.round(get(elements, label).x - get(before, label).x), 300);
  for (const { id: arrowId } of was.boundElements.filter((entry) => entry.type === "arrow")) {
    const arrow = get(elements, arrowId);
    const end = arrow.startBinding?.elementId === id ? arrow.points[0] : arrow.points.at(-1);
    const [x, y] = [arrow.x + end[0], arrow.y + end[1]];
    assert.ok(x > now.x - 12 && x < now.x + now.width + 12 && y > now.y - 12 && y < now.y + now.height + 12, "arrow end stays at the shape");
    assert.ok(arrow.version > get(before, arrowId).version);
  }
  const touched = new Set(result.changed.map((element) => element.id));
  for (const element of before) if (!touched.has(element.id)) assert.equal(get(elements, element.id).version, element.version);
  assert.ok(result.changed.length < elements.length / 2, "unrelated elements are left alone");
});

const CASES = {
  "move by": (ids) => [{ id: ids.get("manual"), dx: 260, dy: -35 }],
  "move to": (ids) => [{ id: ids.get("check"), x: 900, y: 1200 }],
  resize: (ids) => [{ id: ids.get("approve"), width: 320, height: 120 }],
  reword: (ids) => [{ id: ids.get("check"), text: "주문 번호와 결제 내역을 함께 확인하고 담당자에게 알리기, 기록까지 남기기" }],
  restyle: (ids) => [{ id: ids.get("end"), backgroundColor: "#ff0000", strokeColor: "#112233", fontSize: 32, textColor: "white", strokeWidth: 4, opacity: 50, strokeStyle: "dashed" }],
  "reword a label": (ids) => [{ id: ids.get("within"), text: "구매한 지 7일이 지나지 않았고 상품을 아직 열지 않았나요?" }],
  "reword and resize": (ids) => [{ id: ids.get("check"), text: "아주 긴 제목으로 바꿔서 여러 줄이 되도록 만든 카드", width: 150, height: 200 }],
  "make a card narrower": (ids) => [{ id: ids.get("check"), width: 130 }],
  "make a card tiny": (ids) => [{ id: ids.get("check"), width: 100, height: 40 }],
  "bend a connector": (ids) => [{ id: ids.get("check->within"), path: [[0, 0], [40, 200], [90, 300]] }],
  "several at once": (ids) => [{ id: ids.get("start"), dx: -50 }, { id: ids.get("end"), angle: 0.4 }, { id: ids.get("log"), text: "이력", dy: 80 }],
  lock: (ids) => [{ id: ids.get("log"), locked: true }],
};
for (const [name, make] of Object.entries(CASES)) {
  test(`undo puts everything back: ${name}`, () => {
    const { elements, ids } = flow();
    const before = look(elements);
    const { undo } = update(elements, make(ids));
    assert.notDeepEqual(look(elements), before);
    // The way back is ordinary tool input, so it has to pass the same checks.
    const wire = JSON.parse(JSON.stringify(undo)).map((entry) => (make(ids).some((change) => change.locked) ? { ...entry, locked: false } : entry));
    update(elements, wire);
    const after = look(elements);
    const different = [...before].filter(([id, value]) => after.get(id) !== value).map(([id, value]) => `${id}\n  was ${value}\n  now ${after.get(id)}`);
    assert.deepEqual(different, []);
  });
}

test("a card moves as one", () => {
  const sketch = draw(example("process-onboarding"));
  const elements = structuredClone(sketch.elements);
  const card = keyed(sketch).get("s2");
  update(elements, [{ id: card.id, dy: 500 }]);
  for (const part of card.part_ids) assert.equal(Math.round(get(elements, part).y - sketch.elements.find((element) => element.id === part).y), 500);
});

test("a frame moves what is inside it", () => {
  const sketch = draw(example("architecture-ai-agent"));
  const elements = structuredClone(sketch.elements);
  const zone = lib.read(elements, { limit: 300, offset: 0 }).graph.zones[0];
  const inside = lib.read(elements, { limit: 300, offset: 0 }).graph.nodes.filter((node) => node.zone === zone.id);
  assert.ok(inside.length > 0);
  update(elements, [{ id: zone.id, dx: 1000 }]);
  for (const node of inside) assert.equal(Math.round(get(elements, node.id).x - sketch.elements.find((element) => element.id === node.id).x), 1000);
});

test("nothing changes when any part of a request is wrong", () => {
  const { elements, ids } = flow();
  const cases = [
    [[{ id: ids.get("start"), dx: 5 }, { id: "missing-id", dx: 5 }], "UNKNOWN_IDS"],
    [[{ id: ids.get("start"), dx: 5 }, { id: ids.get("start"), dy: 5 }], "INVALID_INPUT"],
    [[{ id: ids.get("start"), x: 5, dx: 5 }], "INVALID_INPUT"],
    [[{ id: ids.get("start"), endArrowhead: "arrow" }], "INVALID_INPUT"],
    [[{ id: ids.get("start") }], "INVALID_INPUT"],
  ];
  for (const [updates, code] of cases) throwsCode(assert, () => update(structuredClone(elements), updates), code);
});

test("locked objects are left alone unless unlocked on purpose", () => {
  const { elements, ids } = flow();
  update(elements, [{ id: ids.get("log"), locked: true }]);
  throwsCode(assert, () => update(elements, [{ id: ids.get("log"), dx: 10 }]), "LOCKED");
  throwsCode(assert, () => lib.deleteElements(elements, [ids.get("log")]), "LOCKED");
  update(elements, [{ id: ids.get("log"), locked: false, dx: 10 }]);
  assert.equal(get(elements, ids.get("log")).locked, false);
});

test("delete leaves tombstones, names loose connectors and can be taken back", () => {
  const { elements, ids, objects } = flow();
  const before = look(elements);
  const result = lib.deleteElements(elements, [ids.get("manual")]);
  assert.ok(get(elements, ids.get("manual")).isDeleted);
  const own = 1 + keyedParts(objects, "manual");
  assert.equal(result.deleted.length, own, "the shape and its texts");
  assert.ok(result.loose.length > 0);
  for (const id of result.loose) assert.ok(!get(elements, id).isDeleted);
  assert.equal(elements.filter((element) => !element.isDeleted).length, before.size - own);
  lib.restoreElements(elements, result.deleted);
  assert.deepEqual(look(elements), before);
});

test("a remote edit made at the same time survives next to ours", () => {
  const { elements, ids } = flow();
  const theirs = structuredClone(elements);
  update(elements, [{ id: ids.get("start"), dx: 77 }]);
  update(theirs, [{ id: ids.get("log"), dx: 55 }]);
  const merged = lib.mergeElements(elements, theirs);
  assert.equal(get(merged, ids.get("start")).x, get(elements, ids.get("start")).x);
  assert.equal(get(merged, ids.get("log")).x, get(theirs, ids.get("log")).x);
});

test("the same request gives the same ids; another one does not", async () => {
  const one = await lib.idsForRequest("room\u0000a", []);
  const same = await lib.idsForRequest("room\u0000a", []);
  const other = await lib.idsForRequest("room\u0000b", []);
  const [a, b, c] = [one, same, other].map((attempt) => attempt.source.next());
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[0-9a-f]+$/);
});

test("coordinates, sizes, colours and unknown fields are checked", () => {
  const ok = { type: "rectangle", x: 0, y: 0, width: 100, height: 60 };
  assert.ok(lib.elementsSchema.parse([ok]));
  for (const change of [
    { x: 1e9 },
    { x: Number.NaN },
    { x: Infinity },
    { x: "12" },
    { width: 1e6 },
    { type: "iframe" },
    { type: "image" },
    { backgroundColor: 'red" onload="alert(1)' },
    { strokeColor: "url(#x)" },
    { strokeColor: "javascript:alert(1)" },
    { fontFamily: "Comic Sans" },
    { text: "x".repeat(5000) },
    { href: "https://evil.example" },
  ]) assert.throws(() => lib.elementsSchema.parse([{ ...ok, ...change }]), undefined, JSON.stringify(change));
  // A line may run left or up; a shape cannot be inside out.
  throwsCode(assert, () => lib.drawElements(new lib.Sketch(lib.randomIdSource(), []), [{ ...ok, width: -5 }], { font: "hand", background: "#ffffff" }), "INVALID_INPUT");
  assert.throws(() => lib.elementsSchema.parse(Array.from({ length: lib.LIMITS.elementsPerCall + 1 }, () => ok)));
});

test("callers are told apart by address, or by user behind ChatGPT's addresses", async () => {
  const [a, b, a2] = await Promise.all([lib.identify("203.0.113.5", "x"), lib.identify("203.0.113.6", "x"), lib.identify("203.0.113.5", "y")]);
  assert.notEqual(a.key, b.key);
  assert.equal(a.key, a2.key, "a made-up user id does not help");
  assert.equal(a.shared, null);
  const [c, d] = await Promise.all([lib.identify("104.210.139.193", "user-1"), lib.identify("104.210.139.194", "user-2")]);
  assert.equal(c.shared, "openai");
  assert.notEqual(c.key, d.key);
  assert.ok(!c.key.includes("user-1"));
  assert.equal((await lib.identify("160.79.104.10")).shared, "anthropic");
  assert.equal((await lib.identify("2001:db8:1:2:3::4")).key, (await lib.identify("2001:0db8:0001:0002:ffff::1")).key);
  assert.notEqual((await lib.identify("2001:db8:1:2::1")).key, (await lib.identify("2001:db8:1:3::1")).key);
});
