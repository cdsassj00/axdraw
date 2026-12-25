import { test } from "node:test";
import assert from "node:assert/strict";
import { lib } from "./load.mjs";

const MOST = { calls: 5, writes: 2 };
const take = (tally, writing, times, now) => Array.from({ length: times }, () => tally.take(writing, MOST, now)).filter(Boolean).length;

test("a minute's allowance is exact, and writes have their own", () => {
  const tally = new lib.Tally();
  assert.equal(take(tally, true, 10, 1_000_000), 2);
  assert.equal(take(tally, false, 10, 1_000_000), 3, "reads go on until the calls are used up");
  assert.equal(take(tally, false, 10, 1_059_999), 0);
  assert.equal(take(tally, true, 10, 1_060_000), 2, "the next minute starts afresh");
});

test("refused calls do not prolong the wait", () => {
  const tally = new lib.Tally();
  take(tally, true, 10, 1_000_000);
  take(tally, true, 1000, 1_050_000);
  assert.equal(take(tally, true, 1, 1_060_000), 1);
});

test("counting goes on in this instance when the counter cannot be reached", async () => {
  const broken = { idFromName: (name) => name, get: () => ({ fetch: async () => Promise.reject(new Error("overloaded")) }) };
  const results = [];
  for (let i = 0; i < 8; i++) results.push(await lib.allow(broken, "a:192.0.2.77", true, MOST));
  assert.equal(results.filter(Boolean).length, 2);
});

test("the counter is never told who it counts", async () => {
  const names = [];
  const spy = { idFromName: (name) => (names.push(name), name), get: () => ({ fetch: async () => new Response(null, { status: 204 }) }) };
  await lib.allow(spy, "a:192.0.2.78", false, MOST);
  assert.equal(names.length, 1);
  assert.ok(!names[0].includes("192.0.2.78") && /^[0-9a-f]{32}$/.test(names[0]), names[0]);
});
