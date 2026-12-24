/**
 * Live rooms and shared drawings: what is added, changed, deleted, undone,
 * and what happens when several people do it at once. Real Workers, local.
 */
import { check, decrypt, encrypt, example, openLink, section, startSite, summary, toolCaller } from "./harness.mjs";

const site = await startSite({ port: 8813 });
const roomOf = (url) => /#room=([A-Za-z0-9]+),([A-Za-z0-9_-]+)$/.exec(url).slice(1);
const alive = (scene) => scene.elements.filter((element) => !element.isDeleted);
const box = (x, y, more = {}) => ({ type: "rectangle", x, y, width: 160, height: 80, ...more });
const plain = (list) => new Map(list.map((e) => [e.id, [e.x, e.y, e.width, e.height, e.text ?? "", e.backgroundColor]]));
/** Same objects, same look, positions to within a pixel. Returns what differs. */
function differences(one, two) {
  const [a, b] = [plain(one), plain(two)];
  return [...new Set([...a.keys(), ...b.keys()])].filter((key) => !a.has(key) || !b.has(key) || a.get(key).some((value, i) => (typeof value === "number" ? Math.abs(value - b.get(key)[i]) > 1 : value !== b.get(key)[i]))).map((key) => [key, a.get(key), b.get(key)]);
}

try {
  section("Drawing in a live room");
  const call = toolCaller(site.mcp, { ip: "198.51.100.3" });
  let r = await call("axdraw_create_drawing", { ...example("process-onboarding"), link_type: "live" });
  const room = r.data.url;
  const [roomId, roomKey] = roomOf(room);
  const first = alive(await openLink(site.origin, room));
  r = await call("axdraw_draw_live", { room_url: room, ...example("mindmap-ai-adoption") });
  const both = alive(await openLink(site.origin, room));
  check("the addition is saved in the room", r.data.status === "drawn" && both.length > first.length);
  check("what was there is untouched", first.every((element) => JSON.stringify(both.find((other) => other.id === element.id)) === JSON.stringify(element)));
  const edges = (list) => [Math.min(...list.map((e) => e.x)), Math.min(...list.map((e) => e.y)), Math.max(...list.map((e) => e.x + e.width)), Math.max(...list.map((e) => e.y + e.height))];
  const added = both.filter((element) => !first.some((other) => other.id === element.id));
  const [a, b] = [edges(first), edges(added)];
  check("it was placed beside, not on top", b[0] >= a[2] || b[1] >= a[3] || b[2] <= a[0] || b[3] <= a[1], [a, b]);
  const again = await call("axdraw_draw_live", { room_url: room, ...example("mindmap-ai-adoption") });
  check("the same call again draws nothing twice", again.data.status === "already_drawn" && alive(await openLink(site.origin, room)).length === both.length);
  check("and returns the same ids", JSON.stringify(again.data.objects.map((o) => o.id).sort()) === JSON.stringify(r.data.objects.map((o) => o.id).sort()));
  const undo = r.data.undo[0];
  await call(undo.tool, { room_url: room, ...undo.arguments });
  check("undo removes exactly the addition", JSON.stringify(alive(await openLink(site.origin, room)).map((e) => e.id).sort()) === JSON.stringify(first.map((e) => e.id).sort()));
  r = await call("axdraw_draw_live", { room_url: room, ...example("mindmap-ai-adoption") });
  check("after undo the same call draws again", r.data.status === "drawn");

  section("Old-style calls still work");
  r = await call("axdraw_create_drawing", {
    background: "#ffffff",
    elements: [
      { type: "rectangle", x: 0, y: 0, width: 200, height: 80, label: "Start", backgroundColor: "#a5d8ff", fillStyle: "solid" },
      { type: "arrow", x: 100, y: 80, points: [[0, 0], [0, 60]] },
      { type: "ellipse", x: 0, y: 140, width: 200, height: 80, label: "End", strokeColor: "#1e1e1e", strokeWidth: 2, fontSize: 24 },
      { type: "text", x: 0, y: 260, text: "메모", fontFamily: "hand", textAlign: "left", angle: 0.1 },
      { type: "line", x: 0, y: 300, width: 200, height: 0 },
    ],
  });
  const old = await openLink(site.origin, r.data.url);
  check("the first version's element format is accepted", !r.isError && old.elements.length === 7 && old.appState.viewBackgroundColor === "#ffffff", r.text);

  section("Changing and deleting, only what was named");
  r = await call("axdraw_create_drawing", { ...example("flowchart-refund"), link_type: "live" });
  const flow = r.data.url;
  const id = (key) => r.data.objects.find((object) => object.key === key).id;
  const [start, manual, log] = [id("start"), id("manual"), id("log")];
  const before = alive(await openLink(site.origin, flow));
  let edit = await call("axdraw_update_live", { room_url: flow, updates: [{ id: start, text: "고객 문의 접수", backgroundColor: "#ffec99" }, { id: manual, dx: 220 }] });
  let now = alive(await openLink(site.origin, flow));
  check("update changes the named objects", edit.data?.status === "updated" && now.find((e) => e.containerId === start).text === "고객 문의 접수" && now.find((e) => e.id === start).backgroundColor === "#ffec99", edit.text);
  const unrelated = before.filter((e) => e.id === log || e.containerId === log);
  check("and leaves the rest alone", unrelated.every((e) => JSON.stringify(now.find((o) => o.id === e.id)) === JSON.stringify(e)));
  for (const step of edit.data.undo) edit = await call(step.tool, { room_url: flow, ...step.arguments });
  now = alive(await openLink(site.origin, flow));
  check("the returned undo restores the canvas", !edit.isError && differences(before, now).length === 0, differences(before, now));
  const gone = await call("axdraw_delete_live", { room_url: flow, object_ids: [manual] });
  check("delete names the connectors left loose", gone.data.warnings.some((warning) => warning.includes("connectors")));
  await call(gone.data.undo[0].tool, { room_url: flow, ...gone.data.undo[0].arguments });
  now = alive(await openLink(site.origin, flow));
  check("the returned undo brings it back", differences(before, now).length === 0, differences(before, now));

  section("Shared drawings are copied, never changed");
  r = await call("axdraw_create_drawing", example("architecture-ai-agent"));
  const share = r.data.url;
  const original = JSON.stringify(await openLink(site.origin, share));
  const target = r.data.objects.find((object) => object.key).id;
  const copy = await call("axdraw_copy_drawing", { url: share, updates: [{ id: target, backgroundColor: "#ffc9c9" }], elements: [{ type: "text", x: 0, y: -200, text: "검토본" }] });
  const copied = await openLink(site.origin, copy.data.url);
  check("the copy has the change and a new link", copy.data.url !== share && copied.elements.find((e) => e.id === target).backgroundColor === "#ffc9c9" && copied.elements.some((e) => e.text === "검토본"), copy.text);
  check("the original is byte for byte the same", JSON.stringify(await openLink(site.origin, share)) === original);
  for (const tool of ["axdraw_draw_live", "axdraw_update_live", "axdraw_delete_live"]) {
    const args = { axdraw_draw_live: { elements: [box(0, 0)] }, axdraw_update_live: { updates: [{ id: target, dx: 1 }] }, axdraw_delete_live: { object_ids: [target] } }[tool];
    const refused = await call(tool, { room_url: share, ...args });
    check(`${tool} refuses a share link`, refused.isError && refused.text.startsWith("INVALID_LINK"));
  }

  section("Reading");
  const read = await call("axdraw_read_drawing", { url: share });
  const spec = example("architecture-ai-agent").diagram;
  check("the graph matches what was drawn", read.data.graph.nodes.length === spec.nodes.length && read.data.graph.edges.length === spec.edges.length, [read.data.graph.nodes.length, read.data.graph.edges.length]);
  const part = await call("axdraw_read_drawing", { url: share, limit: 5, offset: 5 });
  check("long drawings come in pages", part.data.objects.length === 5 && part.data.more === part.data.total - 10);
  check("reading a room does not write to it", await (async () => {
    const version = async () => (await fetch(`${site.origin}/api/rooms/${roomId}/scene`)).headers.get("x-room-version");
    const was = await version();
    await call("axdraw_read_drawing", { url: room });
    return (await version()) === was;
  })());

  section("Wrong links and missing permission");
  const wrong = async (name, tool, args, code) => {
    const out = await call(tool, args);
    check(`${name} → ${code}`, out.isError && out.text.startsWith(code), out.text);
    return out;
  };
  const badKey = "BBBBBBBBBBBBBBBBBBBBBA";
  await wrong("a room with someone else's key", "axdraw_draw_live", { room_url: `${site.origin}/#room=${roomId},${badKey}`, elements: [box(0, 0)] }, "WRONG_KEY");
  await wrong("reading with a wrong key", "axdraw_read_drawing", { url: `${share.split(",")[0]},${badKey}` }, "WRONG_KEY");
  await wrong("a link to another site", "axdraw_draw_live", { room_url: `https://evil.example/#room=${roomId},${roomKey}`, elements: [box(0, 0)] }, "LINK_NOT_ALLOWED");
  await wrong("a link to an internal address", "axdraw_read_drawing", { url: `http://169.254.169.254/#share=abcdef1234,${badKey}` }, "LINK_NOT_ALLOWED");
  await wrong("an account canvas", "axdraw_read_drawing", { url: `${site.origin}/#cloud=abc,def` }, "LINK_NOT_ALLOWED");
  await wrong("a link without its key", "axdraw_draw_live", { room_url: `${site.origin}/#room=${roomId}`, elements: [box(0, 0)] }, "INVALID_LINK");
  await wrong("a drawing that does not exist", "axdraw_read_drawing", { url: `${site.origin}/#share=doesnotexist,${badKey}` }, "NOT_FOUND");
  await wrong("an object that is not there", "axdraw_delete_live", { room_url: room, object_ids: ["nope-nope"] }, "UNKNOWN_IDS");
  await call("axdraw_update_live", { room_url: flow, updates: [{ id: log, locked: true }] });
  await wrong("a locked object", "axdraw_update_live", { room_url: flow, updates: [{ id: log, dx: 10 }] }, "LOCKED");
  await wrong("nothing to draw", "axdraw_create_drawing", {}, "INVALID_INPUT");
  check("a room opened with a wrong key was not written to", alive(await openLink(site.origin, room)).length === both.length);
  const fresh = `${site.origin}/#room=${"0123456789abcdef01234567"},${badKey}`;
  r = await call("axdraw_draw_live", { room_url: fresh, elements: [box(0, 0, { label: "첫 도형" })] });
  check("an empty room that nobody has open gets a warning", r.data?.status === "drawn" && r.data.warnings.some((warning) => warning.includes("could not be checked")), r.text);

  section("Many at once");
  const busy = (await call("axdraw_create_drawing", { elements: [box(0, 0, { label: "기준" })], link_type: "live" }, { ip: "198.51.100.4" })).data.url;
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) => call("axdraw_draw_live", { room_url: busy, elements: [box(0, 200 + i * 120, { label: `동시 ${i}` })] }, { ip: `198.51.100.${10 + i}` })),
  );
  const after = alive(await openLink(site.origin, busy));
  check("8 simultaneous drawings all succeed", results.every((out) => out.data?.status === "drawn"), results.map((out) => out.text.slice(0, 80)));
  check("and all are kept", Array.from({ length: 8 }, (_, i) => after.some((e) => e.text === `동시 ${i}`)).every(Boolean));

  section("A person drawing at the same moment");
  {
    const [busyId, busyKey] = roomOf(busy);
    const socket = new WebSocket(`${site.origin.replace("http", "ws")}/api/rooms/${busyId}/ws`);
    socket.binaryType = "arraybuffer";
    const heard = [];
    socket.onmessage = async ({ data }) => heard.push(await decrypt(busyKey, data));
    await new Promise((done, fail) => ((socket.onopen = done), (socket.onerror = fail)));
    // Their unsaved work: known only to people in the room.
    const unsaved = { ...structuredClone(after.find((e) => e.text === "동시 3")), id: "persontext0001", containerId: null, text: "저장 전 메모", originalText: "저장 전 메모", x: 900, y: 0, version: 3 };
    const answer = setInterval(async () => {
      if (heard.some((message) => message.t === "hello")) {
        clearInterval(answer);
        socket.send(await encrypt(busyKey, { t: "scene", from: "person", elements: [...after, unsaved], files: {}, full: true }));
      }
    }, 20);
    const out = await call("axdraw_draw_live", { room_url: busy, diagram: { kind: "flowchart", nodes: [{ id: "a", label: "옆에 그리기" }] } }, { ip: "198.51.100.5" });
    clearInterval(answer);
    await new Promise((done) => setTimeout(done, 300));
    const scene = heard.filter((message) => message.t === "scene");
    check("they receive only the new objects", scene.length === 1 && scene[0].elements.length === 2 && !scene[0].full, scene.map((message) => message.elements.length));
    check("their view is not moved unasked", !heard.some((message) => message.t === "view"));
    const stored = alive(await openLink(site.origin, busy));
    check("their unsaved work is kept and saved", stored.some((e) => e.id === "persontext0001"));
    check("the new drawing keeps clear of it", !out.isError && out.data.objects.every((object) => object.x > 900 || object.y > 100), out.data?.objects);
    socket.close();
  }

  section("What is left behind");
  const logs = site.logs();
  const secrets = [roomKey, badKey, roomOf(flow)[1], roomOf(busy)[1], share.split(",")[1], "고객 문의 접수", "저장 전 메모"];
  check("no key, link or text in the Workers' logs", secrets.every((secret) => !logs.includes(secret)));

} catch (error) {
  check("ran to the end", false, error.stack);
} finally {
  await site.stop();
}
process.exit(summary() ? 0 : 1);
