/**
 * A person and the MCP server in the same live room, at the same time: the
 * person's browser is real, and what they drew has to survive everything.
 */
import { check, example, openLink, section, startSite, summary, toolCaller } from "./harness.mjs";
import { elementsOf, launch, ready, shoot } from "./browser-harness.mjs";

const site = await startSite({ port: 8815 });
const browser = await launch();
const errors = [];
const call = toolCaller(site.mcp, { ip: "198.51.100.40" });
const has = (page, words) => page.waitForFunction((text) => window.axdraw.elements.some((element) => !element.isDeleted && element.type === "text" && element.text.replace(/\n/g, " ").includes(text)), words, { timeout: 10_000 }).then(() => true, () => false);
const mine = (page) => page.evaluate(() => window.__mine.map((id) => window.axdraw.elements.find((element) => element.id === id)).map((element) => element && !element.isDeleted && [element.x, element.y, element.width, element.height]));
const drag = async (page, from, to) => {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 8 });
  await page.mouse.up();
};

try {
  section("A room started in the browser");
  const page = await browser.person(errors, { scale: 2 });
  await page.goto(site.origin, { waitUntil: "load" });
  await page.waitForFunction(() => window.axdraw);
  await page.keyboard.press("Escape");
  await page.keyboard.press("r");
  await drag(page, [500, 300], [700, 400]);
  await page.evaluate(() => (window.__mine = window.axdraw.elements.filter((element) => !element.isDeleted).map((element) => element.id)));
  check("the person drew a box", (await mine(page)).length === 1);
  const before = JSON.stringify(await mine(page));
  await page.click(".share-btn");
  await page.click(".share-live-start");
  await page.waitForFunction(() => window.__copied.some((text) => text.includes("#room=")) || document.querySelector(".join-private"), null, { timeout: 15_000 });
  if (!(await page.evaluate(() => window.__copied.some((text) => text.includes("#room="))))) await page.click(".join-private");
  const room = await page.evaluate(() => window.__copied.find((text) => text.includes("#room=")));
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.querySelector(".modal-close, .dialog-close")?.click());

  section("이 방에 5단계 프로세스를 추가해줘");
  const drawn = await call("axdraw_draw_live", { room_url: room, ...example("process-onboarding"), request_id: "browser-1" });
  check("the server says it is drawn", drawn.data?.status === "drawn", drawn.text);
  const label = drawn.data.objects.find((object) => object.type !== "arrow" && object.label)?.label.split("\n")[0];
  check("it shows up in the open browser without a reload", await has(page, label.replace(/\n/g, " ")), label);
  const now = await elementsOf(page);
  check("every returned object is there under its ID", drawn.data.objects.every((object) => now.some((element) => element.id === object.id)));
  check("the person's own box did not move", JSON.stringify(await mine(page)) === before);
  const box = now.find((element) => element.id === (drawn.data.objects[0].id));
  const own = (await mine(page))[0];
  const all = now.filter((element) => element.id !== undefined && !JSON.stringify(own).includes(element.id));
  const others = all.filter((element) => !(element.x === own[0] && element.y === own[1]) && element.type !== "arrow");
  check("nothing was drawn over it", box && others.every((element) => element.x > own[0] + own[2] || element.x + element.width < own[0] || element.y > own[1] + own[3] || element.y + element.height < own[1]));
  await shoot(page, "live-room");

  section("Both at once");
  const [red] = await Promise.all([
    call("axdraw_draw_live", { room_url: room, elements: [{ type: "ellipse", x: 0, y: 1400, width: 220, height: 100, label: "동시에 그린 타원" }] }),
    (async () => {
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press("Escape");
        await page.keyboard.press("r");
        await drag(page, [420 + i * 170, 720], [540 + i * 170, 790]);
      }
    })(),
  ]);
  check("the server's drawing arrived", red.data?.status === "drawn" && (await has(page, "동시에 그린 타원")), red.text);
  const hand = await page.evaluate((known) => window.axdraw.elements.filter((element) => !element.isDeleted && !known.includes(element.id) && element.type === "rectangle" && element.width > 60 && !element.groupIds.length).map((element) => element.id), now.map((element) => element.id));
  check("the four boxes drawn meanwhile are all there", hand.length === 4, hand.length);

  section("Changing, undoing, deleting");
  const target = drawn.data.objects.find((object) => ["rectangle", "ellipse"].includes(object.type) && object.label);
  const changed = await call("axdraw_update_live", { room_url: room, updates: [{ id: target.id, text: "AI가 고친 단계", backgroundColor: "#ffec99" }] });
  check("a change reaches the browser", changed.data?.status === "updated" && (await has(page, "AI가 고친")), changed.text);
  for (const step of changed.data.undo) await call(step.tool, { room_url: room, ...step.arguments });
  check("its undo does too", await has(page, target.label.split("\n")[0]));
  const gone = await call("axdraw_delete_live", { room_url: room, object_ids: [red.data.objects[0].id] });
  await page.waitForFunction((id) => window.axdraw.elements.find((element) => element.id === id)?.isDeleted !== false, red.data.objects[0].id, { timeout: 10_000 }).catch(() => {});
  check("a deleted object leaves the browser", gone.data?.status === "deleted" && !(await elementsOf(page)).some((element) => element.id === red.data.objects[0].id), gone.text);
  check("the person's box is still untouched", JSON.stringify(await mine(page)) === before);

  section("Everyone gone, then back");
  await page.close({ runBeforeUnload: true });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const alone = await call("axdraw_draw_live", { room_url: room, elements: [{ type: "diamond", x: 0, y: 2000, width: 260, height: 140, label: "빈 방에 그림" }] });
  check("drawing into an empty room works", alone.data?.status === "drawn", alone.text);
  const later = await browser.person(errors);
  await later.goto(room, { waitUntil: "load" });
  await ready(later);
  check("someone who comes later sees it all", (await has(later, "빈 방에 그림")) && (await elementsOf(later)).filter((element) => hand.includes(element.id)).length === 4);
  const saved = (await openLink(site.origin, room)).elements.filter((element) => !element.isDeleted);
  check("and the saved copy agrees", saved.length === (await elementsOf(later)).length, `${saved.length} saved`);

  section("마인드맵으로 바꿔줘");
  const flow = await call("axdraw_create_drawing", example("flowchart-refund"));
  const seen = await call("axdraw_read_drawing", { url: flow.data.url });
  const { nodes, edges } = seen.data.graph;
  const parent = new Map();
  for (const edge of edges) if (!parent.has(edge.to) && edge.to !== nodes[0].id) parent.set(edge.to, edge.from);
  const map = await call("axdraw_create_drawing", { diagram: { kind: "mindmap", title: "환불 처리 한눈에", nodes: nodes.map((node) => ({ id: node.id, label: node.label, ...(parent.has(node.id) ? { parent: parent.get(node.id) } : {}) })) } });
  check("what was read can be drawn as a mind map", map.data?.status === "created", map.text);
  const view = await browser.person(errors, { scale: 2 });
  await view.goto(map.data.url, { waitUntil: "load" });
  await ready(view);
  const words = (await elementsOf(view)).filter((element) => element.type === "text").map((element) => element.text.replace(/\s/g, ""));
  check("with every step of the flowchart in it", nodes.every((node) => words.some((text) => text.includes(node.label.replace(/\s/g, "")))));
  await shoot(view, "flowchart-as-mindmap");

  check("no errors in the browser", errors.length === 0, errors.slice(0, 5));
} catch (error) {
  check("ran to the end", false, error.stack);
} finally {
  await browser.close();
  await site.stop();
}
process.exit(summary() ? 0 : 1);
