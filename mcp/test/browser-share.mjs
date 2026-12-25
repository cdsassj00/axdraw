/**
 * Opens what the MCP server made in a real browser and works on it by mouse
 * and keyboard: every object has to be there, be selectable, move and come
 * back, and take new words.
 */
import { check, example, openLink, section, startSite, summary, toolCaller } from "./harness.mjs";
import { elementsOf, launch, ready, shoot } from "./browser-harness.mjs";

const NAMES = ["architecture-ai-agent", "flowchart-refund", "mindmap-ai-adoption", "process-onboarding", "elements-everything"].filter((name) => !process.env.ONLY || name.includes(process.env.ONLY));
const site = await startSite({ port: 8814 });
const browser = await launch();
const errors = [];

/** Puts the view so that a scene point is in the middle, clear of the toolbars, and says where that is on screen. */
const centre = (page, x, y) =>
  page.evaluate(([sx, sy]) => {
    const app = window.axdraw;
    app.state.zoom = 1;
    const [cx, cy] = [Math.round(innerWidth / 2) + 60, Math.round(innerHeight / 2)];
    app.state.scrollX = cx - sx;
    app.state.scrollY = cy - sy;
    app.render();
    return [cx, cy];
  }, [x, y]);

/** Places where a person might grab this object, the likeliest first. */
function handles(element, tags) {
  if (element.type === "arrow" || element.type === "line" || element.type === "freedraw") {
    const points = element.points.map(([x, y]) => [element.x + x, element.y + y]);
    // A curve passes through its points, not along the straight lines between.
    const spots = element.roundness ? points.slice(1, -1) : [];
    for (const t of [0.5, 0.3, 0.7, 0.15, 0.85, 0.95, 0.05]) for (let i = points.length - 1; i > 0; i--) spots.push([points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t]);
    return spots.filter(([x, y]) => !tags.some((tag) => x > tag.x - 4 && x < tag.x + tag.width + 4 && y > tag.y - 4 && y < tag.y + tag.height + 4));
  }
  if (element.type === "frame") return [[element.x + element.width * 0.5, element.y + element.height], [element.x, element.y + element.height * 0.7]];
  return [[element.x + element.width / 2, element.y + element.height / 2]];
}

async function tryAll(name) {
  const call = toolCaller(site.mcp, { ip: `198.51.100.${30 + NAMES.indexOf(name)}` });
  const made = await call("axdraw_create_drawing", example(name));
  const stored = (await openLink(site.origin, made.data.url)).elements;
  const page = await browser.person(errors, { scale: 2 });
  await page.goto(made.data.url, { waitUntil: "load" });
  await ready(page);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  const opened = await elementsOf(page);
  const report = [];
  report.push([`${name}: the link opens with all ${stored.length} elements`, opened.length === stored.length && stored.every((element) => opened.some((other) => other.id === element.id))]);
  await shoot(page, name);

  // Text must still sit inside its shape once the browser has measured it.
  const spilled = opened.filter((text) => {
    const box = text.containerId && opened.find((other) => other.id === text.containerId);
    return box && box.type !== "arrow" && (text.height > box.height + 1 || text.y < box.y - 1 || text.y + text.height > box.y + box.height + 1);
  });
  report.push([`${name}: labels stay inside their shapes`, spilled.length === 0, spilled.map((text) => text.text)]);

  const byId = new Map(opened.map((element) => [element.id, element]));
  const tags = opened.filter((element) => element.type === "rectangle" && element.height < 40 && element.width < 240);
  const stuck = [];
  for (const object of made.data.objects) {
    const element = byId.get(object.id);
    let picked = false;
    for (const [x, y] of handles(element, tags)) {
      const [sx, sy] = await centre(page, x, y);
      await page.keyboard.press("Escape");
      await page.mouse.click(sx, sy);
      picked = await page.evaluate((id) => window.axdraw.state.selectedIds.has(id), object.id);
      if (picked) break;
    }
    if (!picked) {
      if (process.env.WHY) console.log(object.key, await page.evaluate(() => [...window.axdraw.state.selectedIds].map((id) => window.axdraw.elements.find((e) => e.id === id)).map((e) => [e.type, e.id, e.text])));
      stuck.push(`${object.type} ${object.key ?? object.label}: not selected`);
      continue;
    }
    await page.keyboard.press("ArrowRight");
    const position = () => page.evaluate((id) => window.axdraw.elements.find((other) => other.id === id).x, object.id);
    const moved = await position();
    await page.keyboard.press("Control+z");
    const back = await position();
    // A connector held at both ends is pulled straight back to its shapes.
    const held = element.startBinding && element.endBinding;
    if (!held && !(moved > element.x)) stuck.push(`${object.type} ${object.key ?? object.label}: did not move`);
    if (Math.abs(back - element.x) > 1.5) stuck.push(`${object.type} ${object.key ?? object.label}: undo left it at ${back}, was ${element.x}`);
  }
  report.push([`${name}: each of ${made.data.objects.length} objects can be selected, moved and put back`, stuck.length === 0, stuck]);

  // Rewrite one label the way a person does: double-click and type.
  const worded = made.data.objects.find((object) => ["rectangle", "ellipse", "diamond"].includes(object.type) && object.label && byId.get(object.id).boundElements?.some((entry) => entry.type === "text"));
  if (worded) {
    const element = byId.get(worded.id);
    const [sx, sy] = await centre(page, element.x + element.width / 2, element.y + element.height / 2);
    await page.keyboard.press("Escape");
    await page.mouse.dblclick(sx, sy);
    await page.waitForSelector("textarea", { timeout: 3000 });
    // The editor selects its old words one frame after it opens.
    await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA" && document.activeElement.selectionEnd > 0);
    await page.keyboard.press("Control+a");
    await page.keyboard.type("고친 글자");
    await page.keyboard.press("Escape");
    if (process.env.WHY) console.log(worded.key, (await elementsOf(page)).filter((text) => text.type === "text").map((text) => text.originalText).join(" | "));
    report.push([`${name}: a label can be retyped`, (await elementsOf(page)).some((text) => text.containerId === worded.id && text.originalText === "고친 글자")]);
    await page.keyboard.press("Control+z");
  }

  // Drag a connected shape: its connectors have to come along.
  const hub = made.data.objects.find((object) => byId.get(object.id).boundElements?.some((entry) => entry.type === "arrow") && object.type !== "frame");
  if (hub) {
    const element = byId.get(hub.id);
    const [sx, sy] = await centre(page, element.x + element.width / 2, element.y + element.height / 2);
    await page.keyboard.press("Escape");
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx + 60, sy + 45, { steps: 8 });
    await page.mouse.up();
    const after = await elementsOf(page);
    const shape = after.find((other) => other.id === hub.id);
    const loose = after.filter((arrow) => arrow.type === "arrow").filter((arrow) => {
      const start = arrow.startBinding?.elementId === hub.id;
      if (!start && arrow.endBinding?.elementId !== hub.id) return false;
      const [px, py] = start ? arrow.points[0] : arrow.points.at(-1);
      const [ax, ay] = [arrow.x + px, arrow.y + py];
      return ax < shape.x - 20 || ax > shape.x + shape.width + 20 || ay < shape.y - 20 || ay > shape.y + shape.height + 20;
    });
    const words = after.find((text) => text.containerId === hub.id);
    const together = !words || Math.abs(words.x + words.width / 2 - shape.x - shape.width / 2) < 2;
    report.push([`${name}: a shape dragged by its label moves whole`, Math.abs(shape.x - element.x - 60) < 12 && together, [shape.x - element.x, together]]);
    report.push([`${name}: its connectors follow`, loose.length === 0, loose.length]);
  }
  await page.context().close();
  return report;
}

try {
  section("Every object, by hand");
  // Side by side: each drawing in its own browser profile.
  for (const report of await Promise.all(NAMES.map((name) => tryAll(name).catch((error) => [[`${name}: ran to the end`, false, error.stack]])))) for (const line of report) check(...line);
  check("no errors in the browser", errors.length === 0, errors.slice(0, 5));
} finally {
  await browser.close();
  await site.stop();
}
process.exit(summary() ? 0 : 1);
