/**
 * End-to-end smoke tests.
 *
 * Builds nothing on its own — run `npm run build` first (or use `npm run
 * test:e2e`, which does it for you). The script starts `vite preview`, drives
 * the editor with real pointer/keyboard input, and asserts on the resulting
 * scene. Set PLAYWRIGHT_CHROMIUM to point at a specific Chromium binary.
 */

import { spawn } from "node:child_process";
import { chromium } from "playwright";

const PORT = Number(process.env.PORT ?? 4173);
// BASE_URL runs the suite against a deployed site instead of a local preview.
const BASE = process.env.BASE_URL ?? `http://localhost:${PORT}`;
const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR ?? null;

let passed = 0;
let failed = 0;

function check(name, ok, extra = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "FAIL  "}${name}${extra ? ` :: ${extra}` : ""}`);
}

async function waitForServer(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Preview server did not start on ${url}`);
}

const server = process.env.BASE_URL
  ? null
  : spawn("npx", ["vite", "preview", "--port", String(PORT)], {
      stdio: "ignore",
      detached: true,
    });

let browser;
try {
  await waitForServer(BASE);

  browser = await chromium.launch({
    ...(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {}),
    // A deployed site may only be reachable through the environment's proxy.
    ...(process.env.BASE_URL && process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {}),
    // CHROMIUM_ARGS: extra flags, e.g. trusting a proxy's CA by its key.
    args: ["--no-sandbox", ...(process.env.CHROMIUM_ARGS ?? "").split(" ").filter(Boolean)],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });

  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    // Web fonts come from CDNs; the test sandbox is offline and the app is
    // built to degrade to fallback stacks, so those load failures are noise.
    const url = message.location()?.url ?? "";
    if (/fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr|googletagmanager/.test(url)) return;
    // The join tests deliberately enter a room; `vite preview` serves the
    // static build with no relay behind it, so the handshake for that one
    // test room is expected to fail. Any other room id is a real error.
    if (message.text().includes("/api/rooms/e2eroom000001/ws")) return;
    // A room nobody has saved yet answers 404 by design, and the browser logs
    // the response; against a deployed site the test rooms really are empty.
    if (/\/api\/rooms\/[A-Za-z0-9]+\/scene/.test(url) && message.text().includes("404")) return;
    if (message.type() === "error") errors.push(message.text());
  });

  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle" });

  /** Canvas coordinates below y=110 / left of x=240 are covered by the UI. */
  const drag = async (from, to, steps = 12) => {
    await page.mouse.move(from[0], from[1]);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(
        from[0] + ((to[0] - from[0]) * i) / steps,
        from[1] + ((to[1] - from[1]) * i) / steps,
      );
    }
    await page.mouse.up();
  };

  const scene = () =>
    page.evaluate(() => {
      const app = window.axdraw;
      const elements = app.elements.filter((element) => !element.isDeleted);
      return {
        n: elements.length,
        types: elements.map((element) => element.type),
        selected: app.state.selectedIds.size,
        last: elements[elements.length - 1] ?? null,
      };
    });

  const resetView = () =>
    page.evaluate(() => {
      const app = window.axdraw;
      app.clearCanvas();
      app.state.zoom = 1;
      app.state.scrollX = 0;
      app.state.scrollY = 0;
      app.render();
    });

  const sketch = async (points) => {
    await page.keyboard.press("p");
    await page.mouse.move(points[0][0], points[0][1]);
    await page.mouse.down();
    for (const point of points.slice(1)) await page.mouse.move(point[0], point[1], { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(60);
    return page.evaluate(() => {
      const element = window.axdraw.elements.filter((item) => !item.isDeleted).pop();
      return {
        type: element.type,
        points: element.points ? element.points.length : 0,
        angle: Number(element.angle.toFixed(2)),
      };
    });
  };

  /* ---------------- drawing & transforms ---------------- */

  await page.keyboard.press("r");
  await drag([420, 200], [620, 320]);
  let state = await scene();
  check("rectangle tool draws a rectangle", state.n === 1 && state.types[0] === "rectangle");

  await page.mouse.click(420, 200);
  check("clicking the outline selects it", (await scene()).selected === 1);

  await drag([620, 320], [680, 380]);
  state = await scene();
  check("south-east handle resizes", state.last.width > 240 && state.last.height > 160);

  const angleBefore = (await scene()).last.angle;
  await drag([550, 180], [640, 220]);
  check("rotation handle rotates", Math.abs((await scene()).last.angle - angleBefore) > 0.1);
  await page.keyboard.press("Control+z");

  /* ---------------- arrows & binding ---------------- */

  await resetView();
  await page.keyboard.press("r");
  await drag([300, 300], [440, 400]);
  await page.keyboard.press("o");
  await drag([700, 300], [840, 400]);
  await page.keyboard.press("a");
  await drag([445, 350], [695, 350]);

  const binding = await page.evaluate(() => {
    const arrow = window.axdraw.elements.find((element) => element.type === "arrow");
    return { start: !!arrow.startBinding, end: !!arrow.endBinding };
  });
  check("an arrow binds to the shapes at both ends", binding.start && binding.end, JSON.stringify(binding));

  const arrowEnds = () =>
    page.evaluate(() => {
      const arrow = window.axdraw.elements.find((element) => element.type === "arrow");
      const last = arrow.points[arrow.points.length - 1];
      return {
        start: [Math.round(arrow.x), Math.round(arrow.y)],
        end: [Math.round(arrow.x + last[0]), Math.round(arrow.y + last[1])],
      };
    });
  const ellipseTop = () =>
    page.evaluate(() => Math.round(window.axdraw.elements.find((element) => element.type === "ellipse").y));

  // Binding used to aim each end at the shape's centre, so the arrow tilted
  // the moment it attached unless both centres were exactly level — and
  // again on every nudge. Select the ellipse by its top edge, then drag it by
  // a point on its outline that is not a resize handle.
  await page.keyboard.press("v");
  await page.mouse.click(770, 300);
  await drag([819, 385], [819, 415]);
  const nudged = await arrowEnds();
  check(
    "a bound arrow stays straight when its shape moves a little",
    (await ellipseTop()) === 330 && nudged.start[1] === nudged.end[1],
    JSON.stringify(nudged),
  );

  await drag([819, 415], [819, 715]);
  const followed = await arrowEnds();
  check(
    "a bound arrow follows the shape once no straight line reaches it",
    (await ellipseTop()) === 630 && followed.end[1] > 560,
    JSON.stringify(followed),
  );

  /* ---------------- straight arrows ---------------- */

  const lastArrowAngle = () =>
    page.evaluate(() => {
      const arrow = window.axdraw.elements.filter((element) => element.type === "arrow" && !element.isDeleted).pop();
      const [sx, sy] = arrow.points[0];
      const [ex, ey] = arrow.points[arrow.points.length - 1];
      return {
        angle: Number(((Math.atan2(ey - sy, ex - sx) * 180) / Math.PI).toFixed(1)),
        bound: Boolean(arrow.startBinding && arrow.endBinding),
      };
    });

  // Two boxes whose centres sit 20px apart vertically: the exact layout that
  // turned a perfectly level arrow into a 3.4° diagonal on release.
  await resetView();
  await page.keyboard.press("r");
  await drag([300, 300], [420, 380]);
  await page.keyboard.press("r");
  await drag([600, 280], [760, 440]);
  await page.keyboard.press("a");
  await drag([425, 320], [595, 320]);
  const level = await lastArrowAngle();
  check("a level arrow between offset boxes stays level once bound", level.bound && level.angle === 0, JSON.stringify(level));

  await page.keyboard.press("a");
  await drag([425, 360], [595, 382]);
  const wobble = await lastArrowAngle();
  check("a hand wobble of ~7° still comes out level", wobble.angle === 0, JSON.stringify(wobble));

  await resetView();
  await page.keyboard.press("a");
  await drag([300, 300], [600, 520]);
  const diagonal = await lastArrowAngle();
  check("a deliberate diagonal stays diagonal", Math.abs(diagonal.angle - 36.3) < 1, JSON.stringify(diagonal));

  await page.keyboard.press("a");
  await page.keyboard.down("Alt");
  await drag([300, 600], [600, 630]);
  await page.keyboard.up("Alt");
  const shallow = await lastArrowAngle();
  check("Alt keeps a shallow slope that would otherwise snap", Math.abs(shallow.angle - 5.7) < 1, JSON.stringify(shallow));

  /* ---------------- text ---------------- */

  await page.mouse.dblclick(370, 350);
  await page.keyboard.type("라벨");
  await page.keyboard.press("Escape");
  const label = await page.evaluate(() => {
    const text = window.axdraw.elements.find((element) => element.type === "text");
    const container = window.axdraw.elements.find((element) => element.id === text?.containerId);
    return {
      text: text?.text,
      centred: text && container
        ? Math.abs(text.x + text.width / 2 - (container.x + container.width / 2)) < 1
        : false,
      linked: !!container?.boundElements?.some((bound) => bound.type === "text" && bound.id === text.id),
    };
  });
  check("double-click labels a shape", label.text === "라벨" && label.linked && label.centred, JSON.stringify(label));

  /* ---------------- multi-point lines ---------------- */

  await page.keyboard.press("l");
  // Keep clear of the right-side properties panel (x ≥ ~1060).
  await page.mouse.click(700, 500);
  await page.mouse.click(800, 560);
  await page.mouse.click(900, 480);
  await page.keyboard.press("Enter");
  const linePoints = await page.evaluate(() => {
    const line = window.axdraw.elements.filter((element) => element.type === "line").pop();
    return line ? line.points.length : 0;
  });
  check("click-click-Enter draws a multi-point line", linePoints === 3, `points = ${linePoints}`);

  /* ---------------- eraser, clipboard, groups ---------------- */

  const beforeErase = (await scene()).n;
  await page.keyboard.press("e");
  await drag([300, 300], [440, 300], 20);
  check("the eraser deletes what it touches", (await scene()).n < beforeErase);
  await page.keyboard.press("Control+z");
  check("undo brings erased elements back", (await scene()).n === beforeErase);

  await page.keyboard.press("v");
  await page.keyboard.press("Control+a");
  const beforeCopy = (await scene()).n;
  await page.evaluate(() => {
    window.axdraw.copySelection();
    window.axdraw.pasteFromClipboard();
  });
  await page.waitForTimeout(120);
  check("copy and paste duplicates the selection", (await scene()).n === beforeCopy * 2);
  await page.keyboard.press("Control+z");

  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+g");
  check(
    "grouping tags the selection",
    (await page.evaluate(() => window.axdraw.elements.filter((element) => element.groupIds.length).length)) > 1,
  );
  await page.keyboard.press("Control+Shift+g");
  check(
    "ungrouping clears the tags",
    (await page.evaluate(() => window.axdraw.elements.filter((element) => element.groupIds.length).length)) === 0,
  );

  /* ---------------- shape recognition ---------------- */

  // Assist ships off by default (the pen stays freehand); these tests cover
  // the recognition path, so switch it on.
  await page.evaluate(() => {
    window.axdraw.state.shapeRecognition = true;
  });
  await resetView();
  let result = await sketch([[400, 150], [500, 153], [600, 149], [700, 152]]);
  check("a rough stroke becomes a straight line", result.type === "line" && result.points === 2, JSON.stringify(result));

  result = await sketch([[400, 220], [520, 222], [640, 219], [700, 221], [672, 205], [700, 221], [674, 236]]);
  check("a shaft with a head becomes an arrow", result.type === "arrow", JSON.stringify(result));

  result = await sketch([[500, 300], [430, 420], [575, 418], [502, 303]]);
  check("three corners become a triangle", result.type === "line" && result.points >= 4, JSON.stringify(result));

  result = await sketch([[800, 300], [870, 360], [802, 422], [733, 361], [799, 303]]);
  check("a rough diamond becomes a diamond", result.type === "diamond", JSON.stringify(result));

  result = await sketch([[950, 300], [1060, 340], [1030, 420], [920, 378], [948, 303]]);
  check("a tilted box keeps its angle", result.type === "rectangle" && Math.abs(result.angle) > 0.1, JSON.stringify(result));

  result = await sketch([[400, 500], [440, 540], [410, 560], [470, 520], [430, 590], [500, 540], [460, 600], [520, 560]]);
  check("a scribble stays freehand", result.type === "freedraw", JSON.stringify(result));

  await page.evaluate(() => {
    window.axdraw.state.shapeRecognition = false;
  });
  result = await sketch([[700, 500], [800, 505], [805, 590], [702, 588], [699, 503]]);
  check("shape assist can be turned off", result.type === "freedraw", JSON.stringify(result));
  await page.evaluate(() => {
    window.axdraw.state.shapeRecognition = true;
  });

  /* ---------------- persistence ---------------- */

  const beforeReload = (await scene()).n;
  await page.waitForTimeout(600);
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  check("the scene survives a reload", (await scene()).n === beforeReload);

  /* ---------------- export ---------------- */

  const svg = await page.evaluate(() => {
    const originalCreate = URL.createObjectURL;
    const originalClick = HTMLAnchorElement.prototype.click;
    let captured = null;
    URL.createObjectURL = (blob) => {
      captured = blob;
      return originalCreate.call(URL, blob);
    };
    HTMLAnchorElement.prototype.click = function () {};
    window.axdraw.exportSvg({});
    HTMLAnchorElement.prototype.click = originalClick;
    URL.createObjectURL = originalCreate;
    return captured ? captured.text() : null;
  });
  check("SVG export is well formed", !!svg && svg.startsWith("<?xml") && svg.includes("</svg>"));
  const svgParsed = await page.evaluate((text) => {
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    return { error: !!doc.querySelector("parsererror"), paths: doc.querySelectorAll("path").length };
  }, svg ?? "");
  check("SVG export parses and contains geometry", !svgParsed.error && svgParsed.paths > 0, JSON.stringify(svgParsed));

  const png = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    void canvas;
    const blob = await new Promise((resolve) => {
      const app = window.axdraw;
      const originalCreate = URL.createObjectURL;
      const originalClick = HTMLAnchorElement.prototype.click;
      URL.createObjectURL = (value) => {
        resolve(value);
        return originalCreate.call(URL, value);
      };
      HTMLAnchorElement.prototype.click = function () {};
      void app.exportPng({ scale: 1 }).then(() => {
        HTMLAnchorElement.prototype.click = originalClick;
        URL.createObjectURL = originalCreate;
      });
    });
    return { type: blob.type, size: blob.size };
  });
  check("PNG export produces an image", png.type === "image/png" && png.size > 1000, JSON.stringify(png));

  // Excalidraw keeps an arrow's first point at x/y; one heading up-left has
  // negative points. Export used x..x+width and left a wide blank margin on
  // the right and bottom while cutting the arrow off on the other side.
  const exportSize = await page.evaluate(async () => {
    const app = window.axdraw;
    const kept = app.elements;
    const base = { angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid",
      strokeWidth: 2, strokeStyle: "solid", roughness: 0, opacity: 100, groupIds: [], frameId: null,
      roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null,
      updated: 1, link: null, locked: false };
    const box = { ...base, id: "export-box", type: "rectangle", x: 0, y: 0, width: 100, height: 100 };
    const arrow = { ...base, id: "export-arrow", type: "arrow", x: 500, y: 500, width: 300, height: 200,
      points: [[0, 0], [-300, -200]], startArrowhead: null, endArrowhead: "arrow", startBinding: null,
      endBinding: null, elbowed: false };
    const sizeOf = async () => {
      const blob = await new Promise((resolve) => {
        const originalCreate = URL.createObjectURL;
        const originalClick = HTMLAnchorElement.prototype.click;
        URL.createObjectURL = (value) => { resolve(value); return originalCreate.call(URL, value); };
        HTMLAnchorElement.prototype.click = function () {};
        void app.exportPng({ scale: 1 }).then(() => {
          HTMLAnchorElement.prototype.click = originalClick;
          URL.createObjectURL = originalCreate;
        });
      });
      const bitmap = await createImageBitmap(blob);
      return [bitmap.width, bitmap.height];
    };
    // As stored on canvases pasted before the fix: points left as they came.
    app.elements = [box, structuredClone(arrow)];
    const stored = await sizeOf();
    // Pasting now rebases the points, so the box the arrow fills is its own.
    app.elements = [];
    app.pasteText(JSON.stringify({ type: "excalidraw", version: 2, elements: [box, arrow], files: {} }));
    const pasted = app.elements.find((element) => element.type === "arrow");
    const minPoint = Math.min(...pasted.points.flat());
    const afterPaste = await sizeOf();
    app.elements = kept;
    app.commit();
    return { stored, afterPaste, minPoint };
  });
  check(
    "PNG export fits arrows pointing up-left, with no blank right/bottom margin",
    exportSize.stored[0] === 520 && exportSize.stored[1] === 520 &&
      exportSize.afterPaste[0] === 520 && exportSize.afterPaste[1] === 520 && exportSize.minPoint === 0,
    JSON.stringify(exportSize),
  );

  /* ---------------- drawing stays smooth on a busy canvas ---------------- */

  // Every pen move used to repaint every shape on the canvas: on a busy board
  // and a high-density screen that is tens of milliseconds a move, and the
  // stroke stutters. The shape being drawn now has its own layer.
  const kept = await page.evaluate(() => {
    const app = window.axdraw;
    const kept = app.elements;
    const busy = [];
    for (let i = 0; i < 300; i++) {
      busy.push({ id: `busy-${i}`, type: "rectangle", x: (i % 20) * 50, y: Math.floor(i / 20) * 50, width: 40, height: 40,
        angle: 0, strokeColor: "#1e1e1e", backgroundColor: "#a5d8ff", fillStyle: "hachure", strokeWidth: 2,
        strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: i + 1,
        version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false });
    }
    app.elements = busy;
    app.commit();
    window.__keptForDraw = kept;
    const scene = document.querySelector(".ax-canvas--static").getContext("2d");
    window.__sceneRepaints = 0;
    const clear = scene.clearRect.bind(scene);
    scene.clearRect = (...args) => { window.__sceneRepaints++; return clear(...args); };
    return kept.length;
  });
  void kept;
  await page.keyboard.press("Escape");
  await page.keyboard.press("p");
  await page.mouse.move(400, 400);
  await page.mouse.down();
  await page.evaluate(() => { window.__sceneRepaints = 0; });
  for (let i = 0; i < 40; i++) {
    await page.mouse.move(400 + i * 8, 400 + Math.sin(i / 4) * 60);
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }
  const midStroke = await page.evaluate(() => {
    const active = document.querySelector(".ax-canvas--active");
    const data = active.getContext("2d").getImageData(0, 0, active.width, active.height).data;
    let inked = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) inked++;
    return { repaints: window.__sceneRepaints, inked };
  });
  await page.mouse.up();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const afterStroke = await page.evaluate(() => {
    const app = window.axdraw;
    const active = document.querySelector(".ax-canvas--active");
    const data = active.getContext("2d").getImageData(0, 0, active.width, active.height).data;
    let inked = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) inked++;
    // Shape recognition (on from an earlier test) may turn it into a line.
    const stroke = app.elements.filter((e) => !e.id.startsWith("busy-") && !e.isDeleted).length;
    app.elements = window.__keptForDraw;
    app.commit();
    return { inked, stroke };
  });
  check(
    "drawing a pen stroke does not repaint every other shape on each move",
    midStroke.repaints <= 2 && midStroke.inked > 0,
    JSON.stringify(midStroke),
  );
  check(
    "the finished stroke joins the canvas and its drawing layer is cleared",
    afterStroke.inked === 0 && afterStroke.stroke === 1,
    JSON.stringify(afterStroke),
  );
  await page.keyboard.press("Escape");
  await page.keyboard.press("v");

  /* ---------------- scene file round trip ---------------- */

  const roundTrip = await page.evaluate(async () => {
    const app = window.axdraw;
    const before = app.elements.filter((element) => !element.isDeleted).length;
    const json = JSON.stringify({
      type: "axdraw",
      version: 1,
      source: "test",
      elements: app.elements.filter((element) => !element.isDeleted),
      appState: {},
      files: app.files,
    });
    await app.loadFromFile(new Blob([json], { type: "application/json" }));
    return { before, after: app.elements.filter((element) => !element.isDeleted).length };
  });
  check("a saved scene file loads back", roundTrip.before === roundTrip.after, JSON.stringify(roundTrip));

  /* ---------------- images ---------------- */

  const image = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 120;
    canvas.height = 80;
    const context = canvas.getContext("2d");
    context.fillStyle = "#1971c2";
    context.fillRect(0, 0, 120, 80);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    await window.axdraw.addImage(blob, { x: 200, y: 200 });
    const element = window.axdraw.elements.find((item) => item.type === "image");
    return element ? { fileId: !!element.fileId, hasFile: !!window.axdraw.files[element.fileId] } : null;
  });
  check("images can be added to the scene", !!image?.fileId && image.hasFile, JSON.stringify(image));

  /* ---------------- snapping ---------------- */

  await resetView();
  await page.keyboard.press("r");
  await drag([400, 200], [520, 280]);
  await page.keyboard.press("r");
  await drag([700, 400], [820, 480]);
  await page.keyboard.press("v");
  await page.mouse.click(730, 400);
  await drag([730, 400], [733, 205], 20);
  const snapped = await page.evaluate(() => {
    const elements = window.axdraw.elements.filter((element) => !element.isDeleted);
    return { a: Math.round(elements[0].y), b: Math.round(elements[1].y) };
  });
  check("object snapping aligns edges", snapped.a === snapped.b, JSON.stringify(snapped));

  // Regression: Enter and Escape were the only ways out of multi-point mode.
  // Clicking again just extended the line, so a user trying to finish kept
  // adding segments — which is how a "straight line" ends up a long wandering
  // curve. The second click of a double-click lands on the point the first one
  // placed, and that now ends the line.
  await resetView();
  await page.keyboard.press("l");
  await page.mouse.click(400, 500);
  await page.mouse.click(550, 560);
  await page.mouse.click(700, 470);
  await page.mouse.dblclick(700, 470);
  await page.waitForTimeout(120);
  const afterDouble = await page.evaluate(() => {
    const line = window.axdraw.elements.filter((element) => !element.isDeleted).pop();
    return { type: line?.type, points: line?.points?.length ?? 0 };
  });
  // Moving away would extend the line if it were still being placed.
  await page.mouse.move(950, 650);
  await page.waitForTimeout(120);
  const settled = await page.evaluate(() => {
    const line = window.axdraw.elements.filter((element) => !element.isDeleted).pop();
    return line?.points?.length ?? 0;
  });
  check(
    "double-click finishes a multi-point line",
    afterDouble.type === "line" && afterDouble.points === 3 && settled === afterDouble.points,
    JSON.stringify({ ...afterDouble, settled }),
  );

  /* ---------------- links ---------------- */

  await resetView();
  await page.evaluate(() => {
    window.__opened = [];
    window.open = (url) => {
      window.__opened.push(String(url));
      return null;
    };
  });
  const opened = () => page.evaluate(() => window.__opened.slice());
  /** Screen centre of an element's link badge (zoom 1, no scroll after resetView). */
  const badgeAt = (id) =>
    page.evaluate((elementId) => {
      const element = window.axdraw.elements.find((e) => e.id === elementId);
      const { zoom, scrollX, scrollY } = window.axdraw.state;
      const x2 = element.x + element.width;
      return [(x2 + 10 / zoom + 11 / zoom + scrollX) * zoom, (element.y - 10 / zoom - 11 / zoom + scrollY) * zoom];
    }, id);

  await page.keyboard.press("t");
  await page.mouse.click(400, 320);
  // The editor takes focus on the next frame; on a deployed site that frame
  // can come later than a script's first keystroke.
  await page.waitForFunction(() => document.activeElement?.classList.contains("ax-text-editor"));
  await page.keyboard.type("자료: https://cdsa.kr/edu.");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  const linkedText = await page.evaluate(() => {
    const element = window.axdraw.elements.filter((e) => e.type === "text" && !e.isDeleted).pop();
    return { id: element.id, link: element.link, x: element.x, y: element.y, w: element.width, h: element.height };
  });
  check("typing an address makes the text a link", linkedText.link === "https://cdsa.kr/edu", linkedText.link);

  await page.keyboard.press("v");
  await page.mouse.click(linkedText.x + 20, linkedText.y + linkedText.h / 2);
  check("clicking the text itself only selects it", (await opened()).length === 0, JSON.stringify(await opened()));

  const [bx, by] = await badgeAt(linkedText.id);
  await page.mouse.move(bx, by);
  check(
    "the badge shows a pointer and the address",
    (await page.evaluate(() => [window.axdraw.container.style.cursor, window.axdraw.container.title])).join(" ") ===
      "pointer https://cdsa.kr/edu",
  );
  await page.mouse.click(bx, by);
  check("one click on the badge opens the link", (await opened())[0] === "https://cdsa.kr/edu", JSON.stringify(await opened()));
  check("and moves nothing", await page.evaluate((t) => {
    const e = window.axdraw.elements.find((x) => x.id === t.id);
    return e.x === t.x && e.y === t.y;
  }, linkedText));

  await page.keyboard.down("Control");
  await page.mouse.click(linkedText.x + 20, linkedText.y + linkedText.h / 2);
  await page.keyboard.up("Control");
  check("Ctrl+click on a linked element opens it", (await opened()).length === 2, JSON.stringify(await opened()));

  // A shape linked by hand, as the right-click "Link…" item does.
  await page.keyboard.press("r");
  await drag([600, 300], [720, 380]);
  await page.evaluate(() => window.axdraw.setLinkOnSelection("cdsa.kr"));
  const shapeLink = await page.evaluate(() => window.axdraw.getSelectedElements()[0].link);
  check("a bare domain set by hand becomes a web link", shapeLink === "https://cdsa.kr/", shapeLink);
  await page.evaluate(() => window.axdraw.setLinkOnSelection("javascript:alert(1)"));
  check(
    "a javascript: link is refused",
    (await page.evaluate(() => window.axdraw.getSelectedElements()[0].link)) === "https://cdsa.kr/",
  );
  await page.evaluate(() => window.axdraw["pasteText"]("수업 자료 www.cdsa.kr 참고"));
  check(
    "pasted text with an address links to it",
    (await page.evaluate(() => window.axdraw.getSelectedElements()[0].link)) === "https://www.cdsa.kr/",
  );

  /* ---------------- canvas naming ---------------- */

  const nameField = ".board-name-input";
  const originalName = await page.$eval(nameField, (node) => node.value);
  await page.click(nameField);
  await page.keyboard.press("Control+a");
  await page.keyboard.type("강의 1주차");
  // Tool shortcuts live on window; typing in the name must not reach them.
  const toolWhileTyping = await page.evaluate(() => window.axdraw.state.tool);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(120);
  const renamed = await page.evaluate(() => ({
    name: window.axdraw.currentBoardName(),
    stored: JSON.parse(localStorage.getItem("axdraw:boards") || "[]").map((board) => board.name),
  }));
  check(
    "the canvas can be renamed in place and is saved",
    renamed.name === "강의 1주차" && renamed.stored.includes("강의 1주차") && toolWhileTyping !== "line",
    JSON.stringify({ ...renamed, toolWhileTyping }),
  );

  await page.click(nameField);
  await page.keyboard.press("Control+a");
  await page.keyboard.type("   ");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(120);
  check(
    "a blank canvas name is rejected",
    (await page.evaluate(() => window.axdraw.currentBoardName())) === "강의 1주차",
    await page.evaluate(() => window.axdraw.currentBoardName()),
  );

  await page.click(nameField);
  await page.keyboard.press("Control+a");
  await page.keyboard.type("버리는 이름");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(120);
  check(
    "Escape abandons a name edit",
    (await page.evaluate(() => window.axdraw.currentBoardName())) === "강의 1주차",
    await page.evaluate(() => window.axdraw.currentBoardName()),
  );
  await page.evaluate(
    (name) => window.axdraw.renameBoard(window.axdraw.currentBoardId(), name),
    originalName,
  );

  // "New canvas" while the name box still holds a half-typed name. Safari and
  // iPad do not move focus when a menu button is clicked, so the box stays
  // focused through the switch — calling newBoard() directly reproduces that
  // in Chromium, which would otherwise blur the box on the click.
  const before = await page.evaluate(() => window.axdraw.currentBoardId());
  await page.click(nameField);
  await page.keyboard.press("Control+a");
  await page.keyboard.type("과학 2교시");
  await page.evaluate(() => window.axdraw.newBoard());
  await page.waitForTimeout(120);
  const fieldAfterNew = await page.$eval(nameField, (node) => node.value);
  const newName = await page.evaluate(() => window.axdraw.currentBoardName());
  check("a new canvas shows its own name, not the one being typed", fieldAfterNew === newName && newName !== "과학 2교시", `${fieldAfterNew} / ${newName}`);
  await page.mouse.click(700, 500); // the box loses focus at last
  await page.waitForTimeout(120);
  const names = await page.evaluate(
    (id) => ({
      typedFor: window.axdraw.listBoards().find((b) => b.id === id).name,
      current: window.axdraw.currentBoardName(),
    }),
    before,
  );
  check(
    "the typed name lands on the canvas it was typed for",
    names.typedFor === "과학 2교시" && names.current !== "과학 2교시",
    JSON.stringify(names),
  );
  await page.evaluate((id) => {
    const app = window.axdraw;
    const extra = app.currentBoardId();
    app.openBoard(id);
    app.deleteBoard(extra);
  }, before);
  await page.evaluate(
    (name) => window.axdraw.renameBoard(window.axdraw.currentBoardId(), name),
    originalName,
  );


  /* ---------------- command palette ---------------- */

  await resetView();
  await page.keyboard.press("r");
  await drag([320, 260], [520, 400]);
  await page.keyboard.press("v");
  await page.mouse.click(320, 260);

  // Wait on the palette actually being open rather than a fixed delay: if the
  // next keystrokes land while it is still closed they hit the canvas as tool
  // shortcuts, which corrupts every test after this one.
  const openPalette = async () => {
    await page.keyboard.press("Control+k");
    await page.waitForFunction(
      () => {
        const backdrop = document.querySelector(".cp-backdrop");
        return !!backdrop && !backdrop.hidden && document.activeElement?.classList.contains("cp-input");
      },
      { timeout: 5000 },
    );
  };
  const closedPalette = () =>
    page.waitForFunction(
      () => {
        const backdrop = document.querySelector(".cp-backdrop");
        return !backdrop || backdrop.hidden;
      },
      { timeout: 5000 },
    );

  await openPalette();
  const paletteOpen = await page.evaluate(() => document.querySelectorAll(".cp-row").length > 0);
  check("Ctrl+K opens the command palette", paletteOpen);

  await page.keyboard.type("png");
  await page.waitForTimeout(120);
  const pngResults = await page.evaluate(() =>
    [...document.querySelectorAll(".cp-row .cp-label")].map((node) => node.textContent),
  );
  check(
    "the palette filters as you type",
    pngResults.length === 1 && pngResults[0].includes("PNG"),
    JSON.stringify(pngResults),
  );

  // Korean and English labels both match, so either language finds the row.
  await page.keyboard.press("Control+a");
  await page.keyboard.type("마름모");
  await page.waitForTimeout(120);
  const koResults = await page.evaluate(() =>
    // The primary label is localised; the Korean name sits in whichever of
    // the two spans the locale didn't claim, so check both.
    [...document.querySelectorAll(".cp-row .cp-label, .cp-row .cp-sub")].map((node) => node.textContent),
  );
  check("the palette matches Korean labels", koResults.includes("마름모"), JSON.stringify(koResults));

  await page.keyboard.press("Control+a");
  await page.keyboard.type("dark");
  await page.waitForTimeout(120);
  await page.keyboard.press("Enter");
  await closedPalette();
  const afterEnter = await page.evaluate(() => document.documentElement.dataset.theme);
  check("Enter runs the highlighted command and closes", afterEnter === "dark", String(afterEnter));

  await page.evaluate(() => window.axdraw.setTheme("light"));

  // Reopening after running a command only works if focus went back to the
  // canvas. While the dismissed input still holds focus the app treats every
  // keystroke as typing and no shortcut fires at all.
  await openPalette();
  await page.keyboard.press("Escape");
  await closedPalette();
  const focusReturned = await page.evaluate(
    () => !document.activeElement?.classList.contains("cp-input"),
  );
  check("closing the palette returns focus to the canvas", focusReturned);

  await page.keyboard.press("o");
  const toolAfterClose = await page.evaluate(() => window.axdraw.state.tool);
  check("shortcuts still work after using the palette", toolAfterClose === "ellipse", toolAfterClose);

  /* ---------------- recognition chip ---------------- */

  await resetView();
  await page.keyboard.press("p");
  {
    const cx = 420;
    const cy = 330;
    const r = 95;
    await page.mouse.move(cx + r, cy);
    await page.mouse.down();
    for (let a = 0; a <= Math.PI * 2 + 0.15; a += 0.14) {
      const w = r + Math.sin(a * 5) * 4;
      await page.mouse.move(cx + Math.cos(a) * w, cy + Math.sin(a) * w * 0.92);
    }
    await page.mouse.up();
  }
  await page.waitForTimeout(250);

  const chipState = () =>
    page.evaluate(() => {
      const chip = document.querySelector(".ax-recognition-chip");
      const element = window.axdraw.elements.filter((item) => !item.isDeleted).at(-1);
      return {
        visible: !!chip && !chip.hidden,
        active: chip?.querySelector(".chip-option.active")?.textContent ?? null,
        type: element?.type,
      };
    });

  const afterSketch = await chipState();
  check(
    "a recognised stroke offers alternates",
    afterSketch.visible && afterSketch.type === "ellipse",
    JSON.stringify(afterSketch),
  );

  await page.click(".ax-recognition-chip .chip-option:nth-child(3)");
  await page.waitForTimeout(150);
  const asDiamond = await chipState();
  check(
    "picking an alternate reshapes the element",
    asDiamond.type === "diamond" && asDiamond.active === "마름모",
    JSON.stringify(asDiamond),
  );

  await page.click(".ax-recognition-chip .chip-option:nth-child(4)");
  await page.waitForTimeout(150);
  const asFreehand = await chipState();
  check(
    "the original freehand stroke stays reachable",
    asFreehand.type === "freedraw",
    JSON.stringify(asFreehand),
  );

  await page.keyboard.press("Control+z");
  await page.waitForTimeout(150);
  const afterUndo = await page.evaluate(
    () => window.axdraw.elements.filter((item) => !item.isDeleted).at(-1)?.type,
  );
  check("undo walks back through the choices", afterUndo === "diamond", String(afterUndo));

  await page.mouse.click(820, 620);
  await page.waitForTimeout(150);
  const dismissed = await page.evaluate(() => {
    const chip = document.querySelector(".ax-recognition-chip");
    return !chip || chip.hidden;
  });
  check("the next canvas action dismisses the chip", dismissed);

  /* ---------------- resize cursors ---------------- */

  // Regression: the cursor was computed on hover but only written to the DOM
  // during a render. Approaching a handle across empty canvas schedules no
  // render, so the resize cursor never appeared. Each case below parks the
  // pointer far away first, so the only thing that can set the cursor is the
  // move onto the handle itself.
  await resetView();
  await page.keyboard.press("r");
  await drag([300, 250], [500, 400]);
  await page.keyboard.press("v");
  await page.mouse.click(300, 250);

  const cursorAt = async (x, y) => {
    await page.mouse.move(760, 640);
    await page.mouse.move(x, y, { steps: 3 });
    await page.waitForTimeout(60);
    return page.evaluate(() => document.getElementById("root").style.cursor);
  };

  const handleCursors = [
    ["nw", 300, 250, "nwse-resize"],
    ["ne", 500, 250, "nesw-resize"],
    ["sw", 300, 400, "nesw-resize"],
    ["se", 500, 400, "nwse-resize"],
    ["n", 400, 250, "ns-resize"],
    ["s", 400, 400, "ns-resize"],
    ["w", 300, 325, "ew-resize"],
    ["e", 500, 325, "ew-resize"],
  ];
  const wrongCursors = [];
  for (const [name, x, y, want] of handleCursors) {
    const got = await cursorAt(x, y);
    if (got !== want) wrongCursors.push(`${name}: ${got} != ${want}`);
  }
  check(
    "every transform handle shows its resize cursor",
    wrongCursors.length === 0,
    wrongCursors.join(", ") || `${handleCursors.length} handles`,
  );

  // The grab area has to be wider than the drawn handle, or the cursor only
  // appears when the pointer is dead centre on an 8px square.
  const nearMiss = await cursorAt(510, 410);
  check("the handle grab area extends past the drawn handle", nearMiss === "nwse-resize", nearMiss);

  const offHandle = await cursorAt(560, 460);
  check("the resize cursor clears away from the handle", offHandle !== "nwse-resize", offHandle);

  /* ---------------- every menu item and dialog action ---------------- */

  // The button sweep below clicks buttons and then presses Escape, so it never
  // opened a menu item or pressed a dialog's action. Image export lived exactly
  // in that gap: it downloaded fine, but the dialog stayed open with no
  // feedback, so it looked broken. This walks the real path instead — open the
  // menu, click the item, then press whatever the dialog offers.
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (/\/api\//.test(url)) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "e2e-stub" }) });
    }
    if (url.startsWith(BASE)) return route.continue();
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });

  const openMenu = async () => {
    await page.click('button[title="Menu"]');
    await page.waitForTimeout(90);
  };

  const menuItems = async () => {
    await openMenu();
    const labels = await page.evaluate(() =>
      [...document.querySelectorAll(".dropdown *")]
        .filter((node) => node.offsetWidth && node.children.length === 0 && node.textContent.trim())
        .map((node) => node.textContent.trim()),
    );
    await page.keyboard.press("Escape");
    await page.waitForTimeout(60);
    return [...new Set(labels)];
  };

  const clearOverlays = async () => {
    await page.keyboard.press("Escape").catch(() => {});
    await page.evaluate(() => {
      for (const node of document.querySelectorAll(".modal-backdrop, .dropdown, .menu, .popover")) node.remove();
      const palette = document.querySelector(".cp-backdrop");
      if (palette) palette.hidden = true;
    });
    await page.waitForTimeout(40);
  };

  await resetView();
  await page.keyboard.press("r");
  await drag([420, 300], [620, 420]);
  await page.keyboard.press("v");
  await page.keyboard.press("Control+a");

  // The menu carries view toggles (grid, snapping, assist, stats, view mode,
  // theme). Clicking them all flips state that later tests assert on, so take
  // a snapshot and put it back once the sweep is done.
  const toggleSnapshot = await page.evaluate(() => {
    const { gridEnabled, snapEnabled, shapeRecognition, statsEnabled, viewMode, theme } = window.axdraw.state;
    return { gridEnabled, snapEnabled, shapeRecognition, statsEnabled, viewMode, theme };
  });

  const labels = await menuItems();
  const brokenItems = [];
  for (const label of labels) {
    // Reloads the page or replaces the scene wholesale; both would invalidate
    // every later assertion in this run.
    if (/Open|Attach|New canvas|English|한국어|日本語|中文|Français/.test(label)) continue;
    const before = errors.length;
    await openMenu();
    const opened = await page.evaluate((text) => {
      const node = [...document.querySelectorAll(".dropdown *")].find(
        (candidate) => candidate.offsetWidth && candidate.textContent.trim() === text,
      );
      if (!node) return false;
      node.click();
      return true;
    }, label);
    if (!opened) {
      await clearOverlays();
      continue;
    }
    await page.waitForTimeout(140);

    // If it opened a dialog, press each action it offers.
    const actions = await page.evaluate(() =>
      [...document.querySelectorAll(".modal-backdrop .modal button")]
        .map((node) => node.textContent.trim())
        .filter((text) => text && !/^\d×$/.test(text)),
    );
    for (const action of actions) {
      if (/Delete|삭제|Clear|지우기/.test(action)) continue;
      await page.evaluate((text) => {
        const node = [...document.querySelectorAll(".modal-backdrop .modal button")].find(
          (candidate) => candidate.textContent.trim() === text,
        );
        node?.click();
      }, action);
      await page.waitForTimeout(160);
      if (!(await page.evaluate(() => !!document.querySelector(".modal-backdrop")))) break;
    }

    const alive = await page
      .evaluate(() => {
        window.axdraw.render();
        return typeof window.axdraw.currentBoardId() === "string";
      })
      .catch(() => false);
    const raised = errors.slice(before);
    if (!alive || raised.length) {
      brokenItems.push(`${label}${raised.length ? ` → ${raised[0].slice(0, 60)}` : " → wedged"}`);
    }
    await clearOverlays();
  }
  await page.evaluate((snapshot) => {
    Object.assign(window.axdraw.state, snapshot);
    window.axdraw.applyTheme();
    window.axdraw.render();
  }, toggleSnapshot);

  check(
    "every menu item and dialog action survives",
    brokenItems.length === 0,
    brokenItems.join(" | ") || `${labels.length} items`,
  );

  // Export is the one whose failure mode was invisible: the file downloads but
  // the dialog gave no sign, so pin the dialog closing to the export happening.
  await clearOverlays();
  await resetView();
  await page.keyboard.press("r");
  await drag([420, 300], [620, 420]);
  await page.keyboard.press("v");

  const exported = [];
  page.on("download", (download) => exported.push(download.suggestedFilename()));
  for (const action of ["PNG", "SVG"]) {
    await openMenu();
    await page.evaluate(() => {
      [...document.querySelectorAll(".dropdown *")]
        .find((node) => node.offsetWidth && node.textContent.trim().startsWith("Export image"))
        ?.click();
    });
    await page.waitForTimeout(160);
    await page.evaluate((text) => {
      [...document.querySelectorAll(".modal-backdrop .modal button")]
        .find((node) => node.textContent.trim() === text)
        ?.click();
    }, action);
    await page.waitForTimeout(900);
    const stillOpen = await page.evaluate(() => !!document.querySelector(".modal-backdrop"));
    check(
      `exporting ${action} downloads a file and closes the dialog`,
      exported.some((name) => name.toLowerCase().endsWith(action.toLowerCase())) && !stillOpen,
      JSON.stringify({ exported, stillOpen }),
    );
    await clearOverlays();
  }

  // A cleared canvas has nothing to export; tombstones used to make it look
  // full, so this wrote out a blank file instead of saying so.
  await resetView();
  let refused = "";
  await page.evaluate(() => {
    window.__lastError = null;
    const previous = window.axdraw.onError;
    window.axdraw.onError = (message) => {
      window.__lastError = message;
      previous?.(message);
    };
  });
  await page.evaluate(() => window.axdraw.exportPng({}));
  await page.waitForTimeout(400);
  refused = await page.evaluate(() => window.__lastError);
  check("exporting an empty canvas is refused", !!refused, String(refused));

  await page.unroute("**/*");
  await resetView();

  /* ---------------- zoom to fit ---------------- */

  // "Zoom to fit" is the way back when you have lost your drawing, so its
  // failure modes are the worst kind: it used to bail out silently on a
  // zero-height drawing, and one element with a bad coordinate set zoom and
  // scroll to NaN — a blank canvas that survived a reload, with no way to
  // navigate back.
  const viewport = () =>
    page.evaluate(() => ({
      zoom: window.axdraw.state.zoom,
      scrollX: window.axdraw.state.scrollX,
      scrollY: window.axdraw.state.scrollY,
    }));
  const somethingOnScreen = () =>
    page.evaluate(() => {
      const app = window.axdraw;
      const view = app.viewport;
      return app.elements
        .filter((element) => !element.isDeleted && Number.isFinite(element.x))
        .some((element) => {
          const x = (element.x + view.scrollX) * view.zoom;
          const y = (element.y + view.scrollY) * view.zoom;
          return x > -200 && x < view.width + 200 && y > -200 && y < view.height + 200;
        });
    });
  const parkViewportFarAway = () =>
    page.evaluate(() => {
      const app = window.axdraw;
      app.state.zoom = 5;
      app.state.scrollX = -8000;
      app.state.scrollY = -8000;
      app.render();
    });

  await resetView();
  await page.keyboard.press("l");
  await page.mouse.move(400, 400);
  await page.mouse.down();
  await page.mouse.move(800, 400, { steps: 8 });
  await page.mouse.up();
  await parkViewportFarAway();
  await page.evaluate(() => window.axdraw.zoomToFit());
  await page.waitForTimeout(90);
  check(
    "zoom to fit finds a drawing with no height",
    await somethingOnScreen(),
    JSON.stringify(await viewport()),
  );

  await resetView();
  await page.keyboard.press("r");
  await drag([400, 300], [600, 420]);
  await page.evaluate(() => {
    const app = window.axdraw;
    const copy = JSON.parse(JSON.stringify(app.elements.find((element) => !element.isDeleted)));
    copy.id = "bad-coordinate";
    copy.x = NaN;
    app.elements = [...app.elements, copy];
  });
  await parkViewportFarAway();
  await page.evaluate(() => window.axdraw.zoomToFit());
  await page.waitForTimeout(90);
  const afterBad = await viewport();
  check(
    "one bad element cannot blank the viewport",
    Object.values(afterBad).every(Number.isFinite) && (await somethingOnScreen()),
    JSON.stringify(afterBad),
  );

  await page.evaluate(() => {
    const app = window.axdraw;
    app.state.zoom = NaN;
    app.state.scrollX = NaN;
    app.state.scrollY = NaN;
  });
  await page.evaluate(() => window.axdraw.zoomToFit());
  await page.waitForTimeout(90);
  const recovered = await viewport();
  check(
    "zoom to fit recovers an already-broken viewport",
    Object.values(recovered).every(Number.isFinite),
    JSON.stringify(recovered),
  );

  // JSON stores NaN as null, so a viewport that went bad once came back bad.
  await page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem("axdraw:state") || "{}");
    raw.zoom = null;
    raw.scrollX = null;
    raw.scrollY = null;
    localStorage.setItem("axdraw:state", JSON.stringify(raw));
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(900);
  const reloaded = await viewport();
  check(
    "a persisted broken viewport is repaired on load",
    Object.values(reloaded).every(Number.isFinite),
    JSON.stringify(reloaded),
  );

  // A collaborator's elements used to go into the scene unchecked, while every
  // other entry point normalised them. That is why this showed up in a shared
  // room: one peer sending a malformed element was enough to break zoom to fit
  // for everyone, and the damage persisted.
  await resetView();
  await page.evaluate(() => {
    window.axdraw.applyRemoteScene(
      [
        {
          id: "peer-bad",
          type: "rectangle",
          x: "not a number",
          y: null,
          width: undefined,
          height: NaN,
          angle: NaN,
          version: 99,
          updated: Date.now(),
          seed: 1,
        },
      ],
      {},
    );
  });
  await page.waitForTimeout(90);
  const ingested = await page.evaluate(() => {
    const element = window.axdraw.elements.find((item) => item.id === "peer-bad");
    return element && {
      x: element.x,
      y: element.y,
      width: element.width,
      height: element.height,
      angle: element.angle,
    };
  });
  check(
    "a collaborator's malformed element is normalised on arrival",
    !!ingested && Object.values(ingested).every(Number.isFinite),
    JSON.stringify(ingested),
  );

  await page.evaluate(() => window.axdraw.zoomToFit());
  await page.waitForTimeout(90);
  const afterPeer = await page.evaluate(() => ({
    zoom: window.axdraw.state.zoom,
    scrollX: window.axdraw.state.scrollX,
    scrollY: window.axdraw.state.scrollY,
  }));
  check(
    "zoom to fit still works after a peer sends a bad element",
    Object.values(afterPeer).every(Number.isFinite),
    JSON.stringify(afterPeer),
  );

  // In a shared room, fitting *everything* is the wrong target: people work in
  // different parts of the canvas, so it flies the viewport to whoever is
  // furthest away and takes your own work off screen. The button you press when
  // you are lost was the one losing you.
  await resetView();
  await page.keyboard.press("r");
  await drag([400, 300], [600, 420]);
  await page.keyboard.press("v");
  await page.evaluate(() => {
    const app = window.axdraw;
    app.state.selectedIds = new Set();
    app.collab = { stub: true };
    app.applyRemoteScene(
      [
        {
          id: "peer-far",
          type: "rectangle",
          x: 2500,
          y: 1200,
          width: 300,
          height: 200,
          angle: 0,
          version: 5,
          updated: Date.now(),
          seed: 2,
          isDeleted: false,
        },
      ],
      {},
    );
    app.state.zoom = 3;
    app.state.scrollX = -4000;
    app.state.scrollY = -4000;
    app.render();
  });

  const framing = () =>
    page.evaluate(() => {
      const app = window.axdraw;
      const view = app.viewport;
      const onScreen = (element) => {
        const x1 = (element.x + view.scrollX) * view.zoom;
        const y1 = (element.y + view.scrollY) * view.zoom;
        const x2 = (element.x + element.width + view.scrollX) * view.zoom;
        const y2 = (element.y + element.height + view.scrollY) * view.zoom;
        return x2 > 0 && x1 < view.width && y2 > 0 && y1 < view.height;
      };
      const mine = app.elements.find((element) => element.id !== "peer-far" && !element.isDeleted);
      const peer = app.elements.find((element) => element.id === "peer-far");
      return { mine: onScreen(mine), peer: onScreen(peer) };
    });

  await page.evaluate(() => window.axdraw.zoomToFit());
  await page.waitForTimeout(80);
  const firstPress = await framing();
  check(
    "zoom to fit frames your own work, not a collaborator's",
    // Both halves matter: fitting everything also leaves your work on screen at
    // this separation, so only "and not the far peer" proves it framed yours.
    firstPress.mine && !firstPress.peer,
    JSON.stringify(firstPress),
  );

  await page.evaluate(() => window.axdraw.zoomToFit());
  await page.waitForTimeout(80);
  const secondPress = await framing();
  check(
    "pressing again widens to everyone's work",
    secondPress.mine && secondPress.peer,
    JSON.stringify(secondPress),
  );

  // Selecting something is a more specific request than either.
  await page.evaluate(() => {
    window.axdraw.state.selectedIds = new Set(["peer-far"]);
    window.axdraw.render();
  });
  await page.evaluate(() => window.axdraw.zoomToFit());
  await page.waitForTimeout(80);
  const selectionWins = await framing();
  check("a selection still wins over both", selectionWins.peer, JSON.stringify(selectionWins));

  await page.evaluate(() => {
    window.axdraw.collab = null;
    window.axdraw.state.selectedIds = new Set();
  });

  /* ---------------- find drawings ---------------- */

  // Zoom to fit answers "show me everything", which stops being useful on a
  // large board: fitting everything fits the empty space between the drawings
  // too. This answers "where did I put it".
  await resetView();
  await page.evaluate(() => {
    const app = window.axdraw;
    let n = 0;
    // Full element shape: the renderer reads groupIds, roundness and the style
    // fields directly, and a half-built element throws once it is drawn.
    const make = (x, y) => ({
      id: "cluster-" + n++, type: "rectangle", x, y, width: 120, height: 80,
      angle: 0, version: 1, updated: Date.now(), seed: 1, isDeleted: false,
      strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "hachure",
      strokeWidth: 1, strokeStyle: "solid", roughness: 1, opacity: 100,
      groupIds: [], roundness: null, boundElements: null, frameId: null,
      locked: false, link: null,
    });
    const elements = [];
    for (let i = 0; i < 900; i++) elements.push(make((i % 30) * 150, Math.floor(i / 30) * 110));
    for (let i = 0; i < 200; i++) elements.push(make(9000 + (i % 20) * 150, 4000 + Math.floor(i / 20) * 110));
    for (let i = 0; i < 53; i++) elements.push(make(-6000 + (i % 10) * 150, 60000 + Math.floor(i / 10) * 110));
    app.elements = elements;
    app.state.selectedIds = new Set();
    // Park the viewport far from everything, the state people get stuck in.
    app.state.zoom = 0.3;
    app.state.scrollX = 34319;
    app.state.scrollY = -810713;
    app.render();
  });

  const visibleCount = () =>
    page.evaluate(() => {
      const app = window.axdraw;
      const view = app.viewport;
      return app.elements.filter((element) => !element.isDeleted).filter((element) => {
        const x1 = (element.x + view.scrollX) * view.zoom;
        const y1 = (element.y + view.scrollY) * view.zoom;
        const x2 = (element.x + element.width + view.scrollX) * view.zoom;
        const y2 = (element.y + element.height + view.scrollY) * view.zoom;
        return x2 > 0 && x1 < view.width && y2 > 0 && y1 < view.height;
      }).length;
    });

  const sizes = await page.evaluate(() => window.axdraw.listClusters().map((c) => c.elements.length));
  check(
    "islands of work are found, largest first",
    JSON.stringify(sizes) === JSON.stringify([900, 200, 53]),
    JSON.stringify(sizes),
  );

  check("nothing is on screen to start with", (await visibleCount()) === 0);

  const finder = 'button[title*="찾"], button[title*="Find"]';
  await page.click(finder);
  await page.waitForTimeout(120);
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll(".cluster-row")].map((row) => row.textContent.trim()),
  );
  check("the finder lists every island", rows.length === 3, JSON.stringify(rows));

  // The popover must clear the tool rail, or its rows cannot be clicked.
  const overlaps = await page.evaluate(() => {
    const pop = document.querySelector(".cluster-popover").getBoundingClientRect();
    const rail = document.querySelector(".toolbar").getBoundingClientRect();
    return pop.left < rail.right && pop.top < rail.bottom;
  });
  check("the finder does not cover the toolbar", !overlaps);

  await page.click(".cluster-row");
  await page.waitForTimeout(150);
  const jumped = await visibleCount();
  check(
    "picking an island jumps to it and selects it",
    jumped === 900 && (await page.evaluate(() => window.axdraw.state.selectedIds.size)) === 900,
    `${jumped} on screen`,
  );
  check(
    "the finder closes after picking",
    await page.evaluate(() => !document.querySelector(".cluster-popover")),
  );

  // With a single island there is nothing to choose between, so it just fits.
  await page.evaluate(() => {
    const app = window.axdraw;
    app.elements = app.elements.slice(0, 50);
    app.state.zoom = 0.1;
    app.state.scrollX = 90000;
    app.state.scrollY = 90000;
    app.render();
  });
  await page.click(finder);
  await page.waitForTimeout(150);
  check(
    "one island skips the list and just fits",
    !(await page.evaluate(() => !!document.querySelector(".cluster-popover"))) &&
      (await visibleCount()) === 50,
    `${await visibleCount()} on screen`,
  );

  await resetView();

  /* ---------------- recent rooms ---------------- */

  // A room is a relay: nothing about it is stored server-side, and the key
  // lives only in the URL fragment. Lose the link and the room is gone, so
  // the local list is the only way back — it has to actually round-trip.
  const openRooms = async () => {
    await openMenu();
    await page.evaluate(() => {
      [...document.querySelectorAll(".dropdown-item")]
        .find((node) => node.textContent.trim().startsWith("Recent rooms"))
        ?.click();
    });
    await page.waitForTimeout(90);
  };
  const closeModal = () =>
    page.evaluate(() => document.querySelector(".modal-backdrop")?.remove());

  await page.evaluate(() => localStorage.removeItem("axdraw:rooms"));
  await openRooms();
  check("an untouched browser lists no rooms", await page.evaluate(() => !!document.querySelector(".rooms-empty")));
  await closeModal();

  // Seed through localStorage, the same shape the collab session writes.
  await page.evaluate(() => {
    const now = Date.now();
    localStorage.setItem(
      "axdraw:rooms",
      JSON.stringify([
        { id: "bbbb2222", key: "K3yBytesBBB", name: "두 번째 방", visited: now - 5000 },
        { id: "aaaa1111", key: "K3yBytesAAA", name: "첫 번째 방", visited: now },
      ]),
    );
  });

  await openRooms();
  const roomRows = await page.evaluate(() =>
    [...document.querySelectorAll(".modal .board-name")].map((el) => el.textContent),
  );
  check(
    "the dialog lists remembered rooms, newest first",
    roomRows.length === 2 && roomRows[0] === "첫 번째 방",
    JSON.stringify(roomRows),
  );

  // The rebuilt link has to carry the key: a room id alone opens nothing.
  const link = await page.evaluate(async () => {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: (text) => ((copied = text), Promise.resolve()) },
    });
    const rows = [...document.querySelectorAll(".modal .board-row")];
    rows[0].querySelector(".board-rename").click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    return copied;
  });
  check(
    "copying a room rebuilds a full link, key included",
    link.endsWith("#room=aaaa1111,K3yBytesAAA"),
    link.slice(link.indexOf("#")) || "(nothing copied)",
  );

  await page.evaluate(() => {
    const rows = [...document.querySelectorAll(".modal .board-row")];
    rows[0].querySelector(".board-delete").click();
  });
  await page.waitForTimeout(60);
  const afterForget = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("axdraw:rooms")).filter((room) => !room.deleted).map((room) => room.id),
  );
  check(
    "forgetting a room drops only that room",
    afterForget.length === 1 && afterForget[0] === "bbbb2222",
    JSON.stringify(afterForget),
  );
  await closeModal();

  await page.evaluate(() => localStorage.removeItem("axdraw:rooms"));
  await resetView();

  /* ---------------- moving work between canvases ---------------- */

  // Splitting a canvas that has become a pile of unrelated work. The far
  // board is not open, so nothing but this can verify it was written.
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(500);

  const addBox = async (x, y) => {
    await page.keyboard.press("2");
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 80, y + 80);
    await page.mouse.up();
    await page.waitForTimeout(120);
  };
  const liveCount = () =>
    page.evaluate(() => window.axdraw.elements.filter((e) => !e.isDeleted).length);
  const otherBoard = () =>
    page.evaluate(() => window.axdraw.listBoards().find((b) => b.id !== window.axdraw.currentBoardId()).id);

  await addBox(300, 300);
  await addBox(500, 300);
  await addBox(700, 300);
  await page.evaluate(() => {
    const app = window.axdraw;
    const live = app.elements.filter((e) => !e.isDeleted);
    app.state.selectedIds = new Set([live[0].id, live[1].id]);
    app.render();
  });
  await page.evaluate(() => window.axdraw.moveSelectionToBoard(null));
  await page.waitForTimeout(300);
  check("moving takes the selection off this canvas", (await liveCount()) === 1, `${await liveCount()} left`);

  const moved = await page.evaluate(async () => {
    const app = window.axdraw;
    const target = app.listBoards().find((b) => b.id !== app.currentBoardId()).id;
    app.openBoard(target);
    return app.elements.filter((e) => !e.isDeleted).map((e) => Math.round(e.x));
  });
  check(
    "the elements land on the target canvas, coordinates intact",
    moved.length === 2 && moved.includes(300) && moved.includes(500),
    JSON.stringify(moved),
  );

  // Undo has to unwind the far canvas too, or the "moved" elements silently
  // exist on both and the split quietly duplicates work.
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(500);
  await addBox(300, 300);
  await addBox(500, 300);
  await addBox(700, 300);
  await page.evaluate(() => {
    const app = window.axdraw;
    const live = app.elements.filter((e) => !e.isDeleted);
    app.state.selectedIds = new Set([live[0].id, live[1].id]);
    app.render();
  });
  await page.evaluate(() => window.axdraw.moveSelectionToBoard(null));
  await page.waitForTimeout(250);
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(350);
  check("undo brings the selection back", (await liveCount()) === 3, `${await liveCount()} on the source`);

  const targetAfterUndo = await page.evaluate(async (id) => {
    window.axdraw.openBoard(id);
    return window.axdraw.elements.filter((e) => !e.isDeleted).length;
  }, await otherBoard());
  check(
    "undo leaves no copy behind on the target",
    targetAfterUndo === 0,
    `${targetAfterUndo} on the target`,
  );

  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(500);
  await resetView();

  /* ---------------- joining a room ---------------- */

  // Joining used to keep the board that was already open, and the first
  // broadcast pushed it into the room — so in a class everyone's private
  // notes piled onto the shared canvas. A room gets its own board.
  await page.evaluate(() => {
    const app = window.axdraw;
    app.elements = [];
    app.render();
  });
  await page.keyboard.press("2");
  await page.mouse.move(300, 300);
  await page.mouse.down();
  await page.mouse.move(500, 500);
  await page.mouse.up();
  await page.waitForTimeout(200);

  const ownBoard = await page.evaluate(() => window.axdraw.currentBoardName());
  const ownCount = await page.evaluate(() => window.axdraw.elements.filter((e) => !e.isDeleted).length);
  check("the user has their own board with work on it", ownCount > 0, `${ownCount} on "${ownBoard}"`);

  // A fragment-only change is a same-document navigation: without a
  // hashchange listener, pasting a room link into an open tab does nothing
  // and the user sits in their own canvas seeing no one.
  await page.evaluate(() => {
    location.hash = "#room=e2eroom000001,K3yBytesAAAAAAAAAAAAAA";
  });
  await page.waitForTimeout(1200);

  const joined = await page.evaluate(() => ({
    board: window.axdraw.currentBoardName(),
    count: window.axdraw.elements.filter((e) => !e.isDeleted).length,
  }));
  check(
    "pasting a room link into an open tab joins the room",
    joined.board !== ownBoard,
    `board is now "${joined.board}"`,
  );
  check(
    "the room starts empty — own work is not pushed into it",
    joined.count === 0,
    `${joined.count} elements in the room`,
  );

  const backHome = await page.evaluate(async (name) => {
    const app = window.axdraw;
    app.openBoard(app.listBoards().find((b) => b.name === name).id);
    return app.elements.filter((e) => !e.isDeleted).length;
  }, ownBoard);
  check("the user's own canvas survives the visit", backHome === ownCount, `${backHome} still there`);

  // Rejoining must reuse the room's board, not spawn a new one each time.
  const boardsBefore = await page.evaluate(() => window.axdraw.listBoards().length);
  await page.evaluate(() => {
    location.hash = "";
  });
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    location.hash = "#room=e2eroom000001,K3yBytesAAAAAAAAAAAAAA";
  });
  await page.waitForTimeout(1200);
  const boardsAfter = await page.evaluate(() => window.axdraw.listBoards().length);
  check(
    "rejoining the same room reuses its board",
    boardsAfter === boardsBefore,
    `${boardsBefore} -> ${boardsAfter} boards`,
  );

  await page.evaluate(() => {
    location.hash = "";
    localStorage.removeItem("axdraw:rooms");
  });
  await page.waitForTimeout(200);

  /* ---------------- a guest is taken to the work ---------------- */

  // Someone opening a room link lands on their own last viewport, which on an
  // infinite canvas is almost never where the drawing is: the room looks
  // empty. frameBusiestCluster is what the join path calls once a scene
  // arrives; it must frame the largest island and grab nothing.
  await page.evaluate(() => {
    const app = window.axdraw;
    const mk = (x, y, i) => ({
      id: "guest" + i, type: "rectangle", x, y, width: 120, height: 90, angle: 0,
      strokeColor: "#000", backgroundColor: "transparent", fillStyle: "hachure",
      strokeWidth: 1, strokeStyle: "solid", roughness: 1, opacity: 100, seed: i,
      version: 1, updated: Date.now(), isDeleted: false, groupIds: [],
      boundElements: [], roundness: null, link: null, locked: false,
    });
    const elements = [];
    let i = 0;
    for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) elements.push(mk(40000 + c * 200, 26000 + r * 160, i++));
    for (let k = 0; k < 5; k++) elements.push(mk(-9000 + k * 180, -12000, i++));
    app.elements = elements;
    app.state.selectedIds = new Set();
    // Park the viewport where a newcomer's browser would be: the origin.
    app.state.zoom = 1;
    app.state.scrollX = 0;
    app.state.scrollY = 0;
    app.render();
  });

  const onScreenNow = () =>
    page.evaluate(() => {
      const app = window.axdraw;
      const view = app.viewport;
      return app.elements.filter((e) => !e.isDeleted).filter((e) => {
        const x1 = (e.x + view.scrollX) * view.zoom;
        const y1 = (e.y + view.scrollY) * view.zoom;
        const x2 = (e.x + e.width + view.scrollX) * view.zoom;
        const y2 = (e.y + e.height + view.scrollY) * view.zoom;
        return x2 > 0 && x1 < view.width && y2 > 0 && y1 < view.height;
      }).length;
    });

  check("a newcomer's viewport shows nothing to start with", (await onScreenNow()) === 0);

  const framed = await page.evaluate(() => window.axdraw.frameBusiestCluster());
  await page.waitForTimeout(150);
  check(
    "joining frames the island holding the most work",
    framed && (await onScreenNow()) === 100,
    `${await onScreenNow()} on screen`,
  );
  check(
    "and grabs nothing — a guest must not arrive holding someone's work",
    (await page.evaluate(() => window.axdraw.state.selectedIds.size)) === 0,
  );

  check(
    "framing an empty canvas reports there was nothing to frame",
    (await page.evaluate(() => {
      window.axdraw.elements = [];
      return window.axdraw.frameBusiestCluster();
    })) === false,
  );

  await resetView();

  /* ---------------- stuck modifiers ---------------- */

  // Modifiers are tracked from key events, so a key released while the page is
  // not focused never reports going up. Alt-Tab away with Shift down and the
  // editor thinks Shift is held forever: every shape comes out square and every
  // line snaps to 45°, i.e. "everything I draw comes out diagonal".
  await resetView();
  await page.keyboard.down("Shift");
  const heldModifiers = await page.evaluate(() => window.axdraw.shiftKey);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.waitForTimeout(60);
  const afterBlur = await page.evaluate(() => ({
    shift: window.axdraw.shiftKey,
    alt: window.axdraw.altKey,
    space: window.axdraw.spacePressed,
  }));
  await page.keyboard.up("Shift");
  check(
    "losing focus releases held modifiers",
    heldModifiers && !afterBlur.shift && !afterBlur.alt && !afterBlur.space,
    JSON.stringify({ heldModifiers, ...afterBlur }),
  );

  // Space is the pan modifier; stuck, it leaves the canvas permanently panning.
  await page.keyboard.down("Space");
  await page.waitForTimeout(60);
  const spaceHeld = await page.evaluate(() => window.axdraw.spacePressed);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.waitForTimeout(60);
  const spaceAfter = await page.evaluate(() => window.axdraw.spacePressed);
  await page.keyboard.up("Space");
  check("losing focus releases a held Space", spaceHeld && !spaceAfter, `${spaceHeld} -> ${spaceAfter}`);

  // Shift must still constrain while it is genuinely down.
  await resetView();
  await page.keyboard.press("r");
  await page.keyboard.down("Shift");
  await drag([500, 350], [800, 450]);
  await page.keyboard.up("Shift");
  const constrained = (await scene()).last;
  await resetView();
  await page.keyboard.press("r");
  await drag([500, 350], [800, 450]);
  const free = (await scene()).last;
  check(
    "Shift still constrains, and a plain drag does not",
    Math.round(constrained.width) === Math.round(constrained.height) &&
      Math.round(free.width) !== Math.round(free.height),
    JSON.stringify({
      shift: `${Math.round(constrained.width)}x${Math.round(constrained.height)}`,
      plain: `${Math.round(free.width)}x${Math.round(free.height)}`,
    }),
  );

  /* ---------------- every button ---------------- */

  // Clicks every visible control in the chrome and checks the app survives it.
  // This is a crash net, not a behaviour check: the point is that no button
  // throws, wedges the UI, or leaves a modal that swallows the next click.
  // A rebuild-during-blur crash in the canvas-name field is exactly the kind of
  // thing that passed every targeted test and broke the moment a real user
  // clicked something else.

  // Anything that would leave the page or hit the network is stubbed, so a
  // failure here means the app broke, not that the sandbox is offline.
  await page.route("**/*", (route) => {
    const url = route.request().url();
    // The share API is same-origin but has no server behind `vite preview`, so
    // it 404s and that lands in the console as an error the app did not cause.
    if (/\/api\//.test(url)) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ id: "e2e-stub" }),
      });
    }
    if (url.startsWith(BASE)) return route.continue();
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  page.on("dialog", (dialog) => void dialog.dismiss().catch(() => {}));
  page.on("filechooser", (chooser) => void chooser.setFiles([]).catch(() => {}));

  const buttonInventory = () =>
    page.evaluate(() =>
      [...document.querySelectorAll(".ax-ui button")]
        .filter((node) => node.offsetWidth || node.offsetHeight)
        .map((node, index) => ({
          index,
          id:
            (node.getAttribute("title") || node.getAttribute("aria-label") || node.textContent || "")
              .trim()
              .slice(0, 40) || `(button ${index})`,
        })),
    );

  /** Put the editor back in a known state between clicks. */
  const settle = async () => {
    await page.keyboard.press("Escape").catch(() => {});
    await page.evaluate(() => {
      // Close anything modal that a button opened, without relying on each
      // dialog honouring Escape.
      for (const node of document.querySelectorAll(".modal-backdrop, .cp-backdrop, .menu, .popover")) {
        if (node.classList.contains("cp-backdrop")) node.hidden = true;
        else node.remove();
      }
    });
    await page.waitForTimeout(35);
  };

  const clickEveryButton = async (label, prepare) => {
    const broken = [];
    const inventory = await prepare();
    for (const entry of inventory) {
      const before = errors.length;
      const clicked = await page.evaluate((index) => {
        const nodes = [...document.querySelectorAll(".ax-ui button")].filter(
          (node) => node.offsetWidth || node.offsetHeight,
        );
        const node = nodes[index];
        if (!node) return false;
        node.click();
        return true;
      }, entry.index);
      if (!clicked) continue;
      await page.waitForTimeout(45);
      // Still alive? A wedged app fails this before it fails anything else.
      const alive = await page
        .evaluate(() => {
          window.axdraw.render();
          return typeof window.axdraw.currentBoardId() === "string";
        })
        .catch(() => false);
      const newErrors = errors.slice(before);
      if (!alive || newErrors.length) {
        broken.push(`${entry.id}${newErrors.length ? ` → ${newErrors[0].slice(0, 70)}` : " → wedged"}`);
      }
      await settle();
      await prepare();
    }
    check(`every ${label} button survives a click`, broken.length === 0, broken.join(" | ") || `${inventory.length} buttons`);
  };

  await resetView();
  await clickEveryButton("idle", async () => {
    await page.keyboard.press("v").catch(() => {});
    return buttonInventory();
  });

  await clickEveryButton("selection-panel", async () => {
    await page.evaluate(() => {
      const app = window.axdraw;
      if (app.elements.filter((element) => !element.isDeleted).length < 2) {
        app.clearCanvas();
      }
    });
    if ((await scene()).n < 2) {
      await page.keyboard.press("r");
      await drag([500, 300], [650, 420]);
      await page.keyboard.press("r");
      await drag([760, 300], [900, 420]);
    }
    await page.keyboard.press("v");
    await page.keyboard.press("Control+a");
    await page.waitForTimeout(35);
    return buttonInventory();
  });

  await page.unroute("**/*");
  await resetView();

  /* ---------------- view options ---------------- */

  await page.keyboard.press("Control+'");
  check("the grid toggles", await page.evaluate(() => window.axdraw.state.gridEnabled));
  await page.keyboard.press("Control+'");

  await page.evaluate(() => window.axdraw.setTheme("dark"));
  check("dark theme applies", await page.evaluate(() => document.documentElement.dataset.theme === "dark"));
  if (SCREENSHOT_DIR) await page.screenshot({ path: `${SCREENSHOT_DIR}/dark.png` });
  await page.evaluate(() => window.axdraw.setTheme("light"));

  await page.keyboard.press("Shift+1");
  const zoom = await page.evaluate(() => window.axdraw.state.zoom);
  check("zoom to fit picks a sane zoom", zoom > 0.1 && zoom <= 1.5, `zoom = ${zoom.toFixed(2)}`);

  if (SCREENSHOT_DIR) await page.screenshot({ path: `${SCREENSHOT_DIR}/final.png` });

  /* ---------------- tie between two edits ---------------- */

  // The same shape changed by two people the same number of times in the same
  // millisecond: whichever copy each side starts from, both must settle on
  // the same one, or their canvases disagree until someone edits it again.
  {
    await resetView();
    await page.keyboard.press("r");
    await drag([300, 300], [420, 380]);
    const outcome = await page.evaluate(() => {
      const app = window.axdraw;
      const base = app.elements.find((e) => !e.isDeleted) ?? null;
      if (!base) return null;
      const left = { ...base, x: 111, version: 99, updated: 1700000000000 };
      const right = { ...base, x: 222, version: 99, updated: 1700000000000 };
      const settle = (mine, theirs) => {
        app.elements = app.elements.map((e) => (e.id === base.id ? mine : e));
        app.applyRemoteScene([theirs], {});
        return app.elements.find((e) => e.id === base.id).x;
      };
      return [settle(left, right), settle(right, left)];
    });
    check("an exact tie between two edits settles the same way on both sides", outcome && outcome[0] === outcome[1], JSON.stringify(outcome));
  }

  /* ---------------- two tabs ---------------- */

  // Which canvas is open was one value shared by every tab, while each tab
  // keeps its own drawing in memory: "New canvas" in one tab made the other
  // tab save its drawing into that new canvas, and show its name.
  {
    const tabs = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const tabA = await tabs.newPage();
    await tabA.goto(BASE, { waitUntil: "networkidle" });
    await tabA.evaluate(() => {
      window.axdraw.newBoard();
      window.axdraw.renameBoard(window.axdraw.currentBoardId(), "탭 A 캔버스");
    });
    const boardA = await tabA.evaluate(() => window.axdraw.currentBoardId());
    const tabB = await tabs.newPage();
    await tabB.goto(BASE, { waitUntil: "networkidle" });
    await tabB.evaluate(() => window.axdraw.newBoard());
    const boardB = await tabB.evaluate(() => window.axdraw.currentBoardId());
    await tabA.bringToFront();
    await tabA.keyboard.press("r");
    await tabA.mouse.move(300, 300);
    await tabA.mouse.down();
    await tabA.mouse.move(420, 380, { steps: 6 });
    await tabA.mouse.up();
    await tabA.waitForTimeout(700);
    const counts = await tabA.evaluate(
      ([a, b]) => {
        const live = (id) => JSON.parse(window.axdrawStore.readScene(`axdraw:scene:${id}`) || '{"elements":[]}').elements.filter((e) => !e.isDeleted).length;
        return { a: live(a), b: live(b), field: document.querySelector(".board-name-input").value };
      },
      [boardA, boardB],
    );
    check(
      "a new canvas in another tab does not take this tab's drawing",
      counts.a === 1 && counts.b === 0 && counts.field === "탭 A 캔버스",
      JSON.stringify(counts),
    );

    // The same canvas open in two tabs: each tab's shapes survive the other's save.
    await tabB.evaluate((id) => window.axdraw.openBoard(id), boardA);
    await tabB.bringToFront();
    await tabB.keyboard.press("r");
    await tabB.mouse.move(600, 300);
    await tabB.mouse.down();
    await tabB.mouse.move(700, 380, { steps: 6 });
    await tabB.mouse.up();
    await tabB.waitForTimeout(700);
    await tabA.bringToFront();
    await tabA.keyboard.press("o");
    await tabA.mouse.move(300, 500);
    await tabA.mouse.down();
    await tabA.mouse.move(400, 580, { steps: 6 });
    await tabA.mouse.up();
    await tabA.waitForTimeout(700);
    const same = await tabA.evaluate(
      (id) => JSON.parse(window.axdrawStore.readScene(`axdraw:scene:${id}`)).elements.filter((e) => !e.isDeleted).length,
      boardA,
    );
    check("the same canvas in two tabs keeps both tabs' shapes", same === 3, `${same} saved`);
    await tabs.close();
  }

  /* ---------------- phone layout ---------------- */

  // The phone layout once stacked zoom and undo on top of the top row:
  // the canvas name, the cloud button and Share were all covered, and on a
  // 320px screen even the menu was. Every top control must be tappable.
  for (const width of [390, 320]) {
    const phone = await browser.newContext({ viewport: { width, height: 700 }, isMobile: true, hasTouch: true });
    const mobile = await phone.newPage();
    await mobile.goto(BASE, { waitUntil: "networkidle" });
    const covered = await mobile.evaluate(() => {
      const out = [];
      for (const selector of [".top-left .btn", ".board-name-input", ".cloud-chip", ".share-btn", ".zoom-value"]) {
        const element = document.querySelector(selector);
        const rect = element?.getBoundingClientRect();
        const hit = rect && document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        if (!element || !rect.width || !element.contains(hit)) out.push(selector);
      }
      return out;
    });
    check(`on a ${width}px phone every top control can be tapped`, covered.length === 0, covered.join(", "));
    // Selecting a shape must not throw the style sheet over half the screen:
    // on a phone it opens only from its own button, and touching the canvas
    // puts it away.
    await mobile.evaluate(() => {
      const app = window.axdraw;
      app.setTool("rectangle");
      app.setTool("selection");
    });
    await mobile.touchscreen.tap(width / 2, 300);
    await mobile.evaluate(() => {
      const app = window.axdraw;
      const now = Date.now();
      const id = "phone-shape";
      app.elements = [...app.elements, {
        id, type: "rectangle", x: 40, y: 200, width: 120, height: 80, angle: 0, strokeColor: "#1e1e1e",
        backgroundColor: "transparent", fillStyle: "hachure", strokeWidth: 2, strokeStyle: "solid", roughness: 1,
        opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, version: 1, isDeleted: false,
        boundElements: null, updated: now, link: null, locked: false,
      }];
      app.state.selectedIds = new Set([id]);
      app.commit();
    });
    const sheet = () =>
      mobile.evaluate(() => ({
        panel: !document.querySelector(".panel").hidden,
        toggle: !document.querySelector(".panel-toggle").hidden,
      }));
    const onSelect = await sheet();
    check(`on a ${width}px phone selecting a shape leaves the canvas uncovered`, !onSelect.panel && onSelect.toggle, JSON.stringify(onSelect));
    await mobile.tap(".panel-toggle");
    const opened = await sheet();
    check(`on a ${width}px phone the style button opens the panel`, opened.panel && !opened.toggle, JSON.stringify(opened));
    await mobile.touchscreen.tap(width / 2, 120);
    const closed = await sheet();
    check(`on a ${width}px phone touching the canvas puts the panel away`, !closed.panel, JSON.stringify(closed));

    await mobile.tap(".cloud-chip");
    check(
      `on a ${width}px phone the cloud button opens sign-up`,
      await mobile.locator(".cloud-email").isVisible(),
    );
    await phone.close();
  }

  /* ---------------- Ctrl+C copies a picture too ---------------- */

  // Copying a diagram should paste into a slide or a chat as an image, with
  // no "copy as PNG" detour — and still paste back into axdraw as shapes.
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
    const copier = await context.newPage();
    copier.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    await copier.goto(BASE, { waitUntil: "networkidle" });
    await copier.waitForFunction(() => Boolean(window.axdraw));
    await copier.evaluate(() => document.querySelector(".welcome")?.remove());
    await copier.evaluate(() => {
      const app = window.axdraw;
      const base = { angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid",
        strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null,
        roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null,
        updated: 1, link: null, locked: false };
      app.elements = [
        { ...base, id: "copy-a", type: "rectangle", x: 100, y: 100, width: 160, height: 90 },
        { ...base, id: "copy-b", type: "ellipse", x: 320, y: 100, width: 140, height: 90 },
      ];
      app.state.selectedIds = new Set(["copy-a", "copy-b"]);
      app.commit();
      document.querySelector(".ax-canvas--interactive").focus();
    });
    await copier.keyboard.press("Control+c");
    await copier.waitForTimeout(600);
    const flavours = await copier.evaluate(async () => {
      const items = await navigator.clipboard.read();
      const types = items.flatMap((item) => item.types);
      let size = [0, 0];
      if (types.includes("image/png")) {
        const bitmap = await createImageBitmap(await items[0].getType("image/png"));
        size = [bitmap.width, bitmap.height];
      }
      return { types, size };
    });
    check(
      "Ctrl+C puts a picture of the selection on the clipboard",
      flavours.types.includes("image/png") && flavours.types.includes("text/html") && flavours.size[0] > 300,
      JSON.stringify(flavours),
    );
    await copier.keyboard.press("Control+v");
    await copier.waitForTimeout(400);
    const pasted = await copier.evaluate(() => {
      const live = window.axdraw.elements.filter((e) => !e.isDeleted);
      return { count: live.length, images: live.filter((e) => e.type === "image").length };
    });
    check(
      "and pasting it back into axdraw gives editable shapes, not an image",
      pasted.count === 4 && pasted.images === 0,
      JSON.stringify(pasted),
    );
    await context.close();
  }

  /* ---------------- a full browser store no longer loses canvases ---------------- */

  // localStorage holds ~5-10 MB for the whole site. Once canvases with
  // pictures filled it, every save failed silently and a new canvas lived only
  // in the open tab. Canvases now live in IndexedDB; old ones move over.
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const tab = await context.newPage();
    tab.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    await tab.goto(BASE, { waitUntil: "networkidle" });
    await tab.waitForFunction(() => Boolean(window.axdraw));
    const seeded = await tab.evaluate(() => {
      const rect = { id: "kept-1", type: "rectangle", x: 100, y: 100, width: 120, height: 80, angle: 0,
        strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2,
        strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null,
        seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: Date.now(),
        link: null, locked: false };
      localStorage.setItem("axdraw:boards", JSON.stringify([{ id: "oldone", name: "예전 캔버스", updated: Date.now() }]));
      localStorage.setItem("axdraw:scene:oldone", JSON.stringify({ version: 2, elements: [rect], files: {} }));
      // A drawing that fell off the list: stored, but listed nowhere.
      localStorage.setItem("axdraw:scene:lostone", JSON.stringify({ version: 2, elements: [{ ...rect, id: "lost-1" }], files: {} }));
      localStorage.setItem("axdraw:board-current", "oldone");
      sessionStorage.setItem("axdraw:board-tab", "oldone");
      // Fill the rest with picture-heavy canvases, the way real browsers filled up.
      const picture = "data:image/png;base64," + "A".repeat(400_000);
      let fillers = 0;
      try {
        for (; fillers < 200; fillers++) {
          localStorage.setItem(`axdraw:scene:filler${fillers}`, JSON.stringify({ version: 2, elements: [], files: { [`f${fillers}`]: { dataURL: picture } } }));
        }
      } catch {
        // Full — exactly the state to test.
      }
      return fillers;
    });
    await tab.reload({ waitUntil: "networkidle" });
    await tab.waitForFunction(() => Boolean(window.axdraw));
    const moved = await tab.evaluate(() => ({
      shown: window.axdraw.elements.filter((e) => !e.isDeleted).map((e) => e.id),
      leftInLocalStorage: Object.keys(localStorage).filter((key) => key.startsWith("axdraw:scene:")).length,
      inStore: window.axdrawStore.sceneKeys().filter((key) => key.startsWith("axdraw:scene:filler")).length,
      recovered: window.axdraw.listBoards().filter((b) => b.name.startsWith("복구된 캔버스")).map((b) => b.id),
    }));
    check(
      "a stored drawing missing from the canvas list comes back as a recovered canvas",
      moved.recovered.length === 1 && moved.recovered[0] === "lostone",
      JSON.stringify(moved.recovered),
    );
    check(
      "canvases saved in a full localStorage move to IndexedDB and still open",
      seeded > 3 && moved.shown.includes("kept-1") && moved.leftInLocalStorage === 0 && moved.inStore === seeded,
      JSON.stringify({ seeded, ...moved }),
    );
    // A new canvas drawn now survives a reload — before, this is what vanished.
    await tab.evaluate(() => window.axdraw.newBoard("행정안전부 블루특화과정"));
    await tab.evaluate(() => document.querySelector(".welcome")?.remove());
    await tab.keyboard.press("r");
    await tab.mouse.move(400, 300);
    await tab.mouse.down();
    await tab.mouse.move(560, 400, { steps: 5 });
    await tab.mouse.up();
    await tab.evaluate(() => window.axdraw.saveNow());
    await tab.waitForTimeout(500);
    const fresh = await tab.evaluate(() => window.axdraw.currentBoardId());
    await tab.reload({ waitUntil: "networkidle" });
    await tab.waitForFunction(() => Boolean(window.axdraw));
    const after = await tab.evaluate((id) => {
      const board = window.axdraw.listBoards().find((b) => b.id === id);
      if (board && window.axdraw.currentBoardId() !== id) window.axdraw.openBoard(id);
      return { listed: Boolean(board), name: board?.name, shapes: window.axdraw.elements.filter((e) => !e.isDeleted).length };
    }, fresh);
    check(
      "a canvas drawn after the store filled up is still there after a reload",
      after.listed && after.shapes === 1,
      JSON.stringify(after),
    );
    await context.close();
  }

  /* ---------------- erased shapes can be brought back ---------------- */
  {
    const restored = await page.evaluate(() => {
      const app = window.axdraw;
      const kept = app.elements;
      const base = { angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid",
        strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null,
        roundness: null, seed: 1, version: 3, versionNonce: 1, boundElements: null, updated: Date.now(),
        link: null, locked: false };
      app.elements = [
        { ...base, id: "alive", type: "rectangle", x: 0, y: 0, width: 50, height: 50, isDeleted: false },
        { ...base, id: "gone-1", type: "rectangle", x: 80, y: 0, width: 50, height: 50, isDeleted: true },
        { ...base, id: "gone-2", type: "ellipse", x: 160, y: 0, width: 50, height: 50, isDeleted: true },
      ];
      app.commit();
      const count = app.restoreDeleted();
      const live = app.elements.filter((e) => !e.isDeleted).length;
      const versions = app.elements.filter((e) => e.id.startsWith("gone")).map((e) => e.version);
      app.undo();
      const afterUndo = app.elements.filter((e) => !e.isDeleted).length;
      app.elements = kept;
      app.commit();
      return { count, live, versions, afterUndo };
    });
    check(
      "erased shapes come back with a newer version, and undo takes them away again",
      restored.count === 2 && restored.live === 3 && restored.versions.every((v) => v > 3) && restored.afterUndo === 1,
      JSON.stringify(restored),
    );
  }

  /* ---------------- straight arrows are edited by their ends ---------------- */

  // A flat arrow's box has no height, so its eight resize handles all sat on
  // the line: grabbing an end to move it caught a corner handle, the box
  // stretched and the line stayed flat along the bottom of an empty frame.
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const tab = await context.newPage();
    tab.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    await tab.goto(BASE, { waitUntil: "networkidle" });
    await tab.waitForFunction(() => Boolean(window.axdraw));
    await tab.evaluate(() => document.querySelector(".welcome")?.remove());
    const dragTo = async (from, to) => {
      await tab.mouse.move(...from);
      await tab.mouse.down();
      await tab.mouse.move(...to, { steps: 10 });
      await tab.mouse.up();
    };
    const arrow = () => tab.evaluate(() => {
      const a = window.axdraw.elements.filter((e) => e.type === "arrow" && !e.isDeleted).at(-1);
      const ys = a.points.map((p) => p[1]);
      return { x: Math.round(a.x), y: Math.round(a.y), h: Math.round(a.height), points: a.points.length,
        fits: Math.abs(Math.max(...ys) - Math.min(...ys) - a.height) < 0.5 && Math.min(...ys) === 0,
        ends: a.points.map(([px, py]) => [Math.round(a.x + px), Math.round(a.y + py)]) };
    });
    await tab.keyboard.press("a");
    await dragTo([300, 400], [620, 400]);
    await dragTo([620, 400], [640, 480]); // the right end, pulled down
    const moved = await arrow();
    check(
      "dragging an end of a flat arrow moves that end, and the box follows the line",
      moved.fits && moved.ends[0][0] === 300 && moved.ends[0][1] === 400 && moved.ends[1][0] === 640 && moved.ends[1][1] === 480,
      JSON.stringify(moved),
    );
    await tab.keyboard.press("Escape");
    await tab.keyboard.press("a");
    await dragTo([300, 600], [620, 600]);
    await dragTo([460, 600], [460, 520]); // the middle dot, pulled up
    const bent = await arrow();
    check("dragging the middle dot bends the arrow", bent.points === 3 && bent.fits && bent.ends[1][1] === 520, JSON.stringify(bent));
    await context.close();
  }

  /* ---------------- full view ---------------- */

  // One switch puts every menu away and leaves the drawing tools; again brings them back.
  {
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const tab = await context.newPage();
    tab.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    await tab.goto(BASE, { waitUntil: "networkidle" });
    await tab.waitForFunction(() => Boolean(window.axdraw));
    await tab.evaluate(() => document.querySelector(".welcome")?.remove());
    const shown = () => tab.evaluate(() => Object.fromEntries(
      ["top-left", "top-right", "cdsa-banner", "bottom-left", "toolbar", "corner-actions"].map((name) => {
        const box = document.querySelector("." + name).getBoundingClientRect();
        return [name, box.width > 0 && box.height > 0];
      }),
    ));
    await tab.click(".focus-btn");
    const full = await shown();
    check(
      "full view hides every menu and keeps the drawing tools and the corner buttons",
      !full["top-left"] && !full["top-right"] && !full["cdsa-banner"] && !full["bottom-left"] && full.toolbar && full["corner-actions"],
      JSON.stringify(full),
    );
    await tab.keyboard.press("r");
    await tab.mouse.move(400, 300);
    await tab.mouse.down();
    await tab.mouse.move(600, 420);
    await tab.mouse.up();
    const drawn = await tab.evaluate(() => window.axdraw.elements.filter((element) => !element.isDeleted).length);
    check("drawing works in full view", drawn === 1, String(drawn));
    await tab.click(".focus-btn");
    const normal = await shown();
    check("pressing the switch again brings the menus back", Object.values(normal).every(Boolean), JSON.stringify(normal));
    await context.close();
  }

  /* ---------------- font weights ---------------- */

  // Text can be made lighter or heavier, and each step really looks different.
  {
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const tab = await context.newPage();
    tab.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    await tab.goto(BASE, { waitUntil: "networkidle" });
    await tab.waitForFunction(() => Boolean(window.axdraw));
    await tab.evaluate(() => document.querySelector(".welcome")?.remove());
    await tab.keyboard.press("t");
    await tab.mouse.click(300, 300);
    await tab.keyboard.type("굵기 Weight");
    await tab.keyboard.press("Escape");
    const pick = () => tab.evaluate(() => {
      const app = window.axdraw;
      const text = app.elements.find((element) => element.type === "text" && !element.isDeleted);
      app.state.tool = "selection";
      app.state.selectedIds = new Set([text.id]);
      app.commit();
    });
    await pick();
    const ink = () => tab.evaluate(async () => {
      await document.fonts.ready;
      window.axdraw.refreshTextMetrics();
      window.axdraw.state.selectedIds = new Set();
      window.axdraw.commit();
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const canvas = document.querySelector(".ax-canvas--static");
      const dpr = canvas.width / canvas.clientWidth;
      const data = canvas.getContext("2d").getImageData(250 * dpr, 260 * dpr, 500 * dpr, 120 * dpr).data;
      let dark = 0;
      for (let i = 0; i < data.length; i += 4) dark += 255 - (data[i] + data[i + 1] + data[i + 2]) / 3 > 60 ? 1 : 0;
      return dark;
    });
    const amounts = [];
    for (const weight of [300, 400, 500, 700, 900]) {
      await pick();
      await tab.click(`.weight-option[data-weight="${weight}"]`);
      await tab.evaluate((w) => Promise.all([document.fonts.load(`${w} 20px Gaegu`, "굵기"), document.fonts.load(`${w} 20px Caveat`, "Weight")]), weight);
      await tab.waitForTimeout(300);
      amounts.push(await ink());
    }
    check(
      "the five text weights each put more ink on the canvas than the one before",
      amounts.every((amount, index) => index === 0 || amount > amounts[index - 1] * 1.03),
      amounts.join(" < "),
    );
    await pick();
    const state = await tab.evaluate(() => {
      const text = window.axdraw.elements.find((element) => element.type === "text" && !element.isDeleted);
      return { weight: text.fontWeight, active: document.querySelector(".weight-option.is-active")?.dataset.weight };
    });
    check("the chosen weight is stored on the text and marked in the panel", state.weight === 900 && state.active === "900", JSON.stringify(state));
    await pick();
    await tab.keyboard.press("Control+b");
    await tab.keyboard.press("Control+b");
    const toggled = await tab.evaluate(() => window.axdraw.elements.find((element) => element.type === "text" && !element.isDeleted).fontWeight);
    check("Ctrl+B switches bold off and on", toggled === 700, String(toggled));
    const svg = await tab.evaluate(() => {
      const originalCreate = URL.createObjectURL;
      const originalClick = HTMLAnchorElement.prototype.click;
      let captured = null;
      URL.createObjectURL = (blob) => { captured = blob; return originalCreate.call(URL, blob); };
      HTMLAnchorElement.prototype.click = function () {};
      window.axdraw.exportSvg({});
      HTMLAnchorElement.prototype.click = originalClick;
      URL.createObjectURL = originalCreate;
      return captured ? captured.text() : "";
    });
    check("the weight is kept in an exported SVG", /font-weight="700"/.test(svg), svg.slice(0, 200));
    await context.close();
  }

  /* ---------------- chalkboards ---------------- */

  // Blackboard and deep-green board: everything works as usual, what is drawn
  // looks like chalk, and the stored drawing is not touched.
  {
    const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
    const tab = await context.newPage();
    tab.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    await tab.goto(BASE, { waitUntil: "networkidle" });
    await tab.waitForFunction(() => Boolean(window.axdraw));
    await tab.evaluate(() => {
      document.querySelector(".welcome")?.remove();
      const app = window.axdraw;
      app.elements = [{ id: "chalk-box", type: "rectangle", x: 300, y: 250, width: 300, height: 200, angle: 0,
        strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 4, strokeStyle: "solid",
        roughness: 0, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 3, version: 1, versionNonce: 1,
        isDeleted: false, boundElements: null, updated: 1, link: null, locked: false }];
      app.state.scrollX = 0; app.state.scrollY = 0; app.state.zoom = 1;
      app.state.selectedIds = new Set();
      app.commit();
    });
    const look = () => tab.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const canvas = document.querySelector(".ax-canvas--static");
      const ctx = canvas.getContext("2d");
      const dpr = canvas.width / canvas.clientWidth;
      const at = (x, y, w, h) => [...ctx.getImageData(x * dpr, y * dpr, w * dpr, h * dpr).data];
      const board = at(100, 600, 1, 1);
      // Along the top edge of the box: how bright the stroke is, and how much of it took.
      const edge = at(320, 246, 260, 9);
      let brightest = 0, inked = 0;
      for (let i = 0; i < edge.length; i += 4) {
        const light = (edge[i] + edge[i + 1] + edge[i + 2]) / 3;
        brightest = Math.max(brightest, light);
        if (Math.abs(light - (board[0] + board[1] + board[2]) / 3) > 40) inked++;
      }
      return { board: board.slice(0, 3), brightest: Math.round(brightest), coverage: inked / (edge.length / 4),
        dataset: [document.documentElement.dataset.theme, document.documentElement.dataset.board ?? null] };
    });
    const plain = await look();
    await tab.click(".chalk-btn");
    const black = await look();
    check(
      "the chalkboard button shows the drawing as white chalk on a black board",
      black.dataset[1] === "blackboard" && black.dataset[0] === "dark" && Math.max(...black.board) < 60 && black.brightest > 200,
      JSON.stringify(black),
    );
    check(
      "chalk strokes are grainy, not a solid line",
      black.coverage > 0.15 && black.coverage < plain.coverage * 0.97,
      `chalk ${black.coverage.toFixed(2)} vs ink ${plain.coverage.toFixed(2)}`,
    );
    await tab.click(".chalk-btn");
    const green = await look();
    check(
      "pressing again gives the deep-green board",
      green.dataset[1] === "greenboard" && green.board[1] > green.board[0] + 15 && green.board[1] > green.board[2] + 5 && green.brightest > 200,
      JSON.stringify(green),
    );
    // Drawing works the same, and a new stroke is chalk while it is drawn.
    await tab.keyboard.press("p");
    await tab.mouse.move(200, 550);
    await tab.mouse.down();
    for (let i = 1; i <= 20; i++) await tab.mouse.move(200 + i * 12, 550 + Math.sin(i / 3) * 20);
    const midStroke = await tab.evaluate(() => {
      const active = document.querySelector(".ax-canvas--active");
      const data = active.getContext("2d").getImageData(0, 0, active.width, active.height).data;
      let light = 0, dark = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 120) continue;
        if ((data[i] + data[i + 1] + data[i + 2]) / 3 > 180) light++;
        else dark++;
      }
      return { light, dark };
    });
    await tab.mouse.up();
    await tab.keyboard.press("Escape");
    check("a stroke is chalk-coloured while it is being drawn", midStroke.light > 50 && midStroke.light > midStroke.dark * 5, JSON.stringify(midStroke));
    const stored = await tab.evaluate(() => {
      const app = window.axdraw;
      return { colours: app.elements.filter((e) => !e.isDeleted).map((e) => e.strokeColor), count: app.elements.filter((e) => !e.isDeleted).length, theme: app.state.theme };
    });
    check(
      "the stored drawing keeps its own colours",
      stored.count === 2 && stored.colours.every((c) => c === "#1e1e1e") && stored.theme === "greenboard",
      JSON.stringify(stored),
    );
    const exported = await tab.evaluate(async () => {
      const app = window.axdraw;
      const blob = await new Promise((resolve) => {
        const originalCreate = URL.createObjectURL;
        const originalClick = HTMLAnchorElement.prototype.click;
        URL.createObjectURL = (value) => { resolve(value); return originalCreate.call(URL, value); };
        HTMLAnchorElement.prototype.click = function () {};
        void app.exportPng({ scale: 1 }).then(() => { HTMLAnchorElement.prototype.click = originalClick; URL.createObjectURL = originalCreate; });
      });
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      return [...ctx.getImageData(2, 2, 1, 1).data].slice(0, 3);
    });
    check("an exported picture is the chalkboard too", exported[1] > exported[0] + 15 && Math.max(...exported) < 110, JSON.stringify(exported));
    await tab.waitForTimeout(700);
    await tab.reload({ waitUntil: "networkidle" });
    await tab.waitForFunction(() => Boolean(window.axdraw));
    const reopened = await tab.evaluate(() => ({ theme: window.axdraw.state.theme, board: document.documentElement.dataset.board ?? null, count: window.axdraw.elements.filter((e) => !e.isDeleted).length }));
    check("opening the app again starts on the plain light canvas, drawing intact", reopened.theme === "light" && reopened.board === null && reopened.count === 2, JSON.stringify(reopened));
    await tab.click(".chalk-btn");
    await tab.click(".chalk-btn");
    await tab.click(".chalk-btn");
    const back = await look();
    check(
      "a third press puts the board away",
      back.dataset[1] === null && back.dataset[0] === "light" && Math.min(...back.board) > 200 && back.brightest > 200,
      JSON.stringify(back),
    );
    await context.close();
  }

  check("no console or page errors", errors.length === 0, errors.join(" | "));

  console.log(`\n${passed} passed, ${failed} failed`);
} finally {
  await browser?.close();
  try {
    if (server) process.kill(-server.pid);
  } catch {
    // Already gone.
  }
}

process.exit(failed === 0 ? 0 : 1);
