/**
 * Integration tests against the real Worker.
 *
 * The e2e suite runs on `vite preview`, which has no relay, no R2 and no
 * database, so everything that crosses the network — share links, live rooms,
 * cloud canvases — was only ever tested by hand. This runs the actual
 * worker/index.js under `wrangler dev` (local Durable Objects, R2, KV and D1,
 * fresh state every run) and drives several browser profiles against it: a
 * teacher, a student, and a second device of the same person.
 *
 *   npm run build && node tests/integration.mjs
 *
 * WRANGLER overrides the wrangler command (default: npx --yes wrangler@4).
 * PLAYWRIGHT_CHROMIUM points at a specific Chromium binary.
 */

import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const ROOT = resolve(import.meta.dirname, "..");
const PORT = Number(process.env.PORT ?? 8797);
// BASE_URL runs everything against a deployed site instead of wrangler dev.
// Cloud checks that need the database then only confirm the app copes with
// cloud storage not being switched on, unless CLOUD=1 says it is.
const LIVE = process.env.BASE_URL ?? null;
const BASE = LIVE ?? `http://localhost:${PORT}`;
const WRANGLER = (process.env.WRANGLER ?? "npx --yes wrangler@4").split(" ");

let passed = 0;
let failed = 0;
function check(name, ok, extra = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "FAIL  "}${name}${extra ? ` :: ${extra}` : ""}`);
}

const work = mkdtempSync(join(tmpdir(), "axdraw-it-"));
const config = join(work, "wrangler.toml");
writeFileSync(
  config,
  `name = "axdraw-test"
main = "${join(ROOT, "worker/index.js")}"
compatibility_date = "2026-08-01"
[assets]
directory = "${join(ROOT, "dist")}"
binding = "ASSETS"
run_worker_first = ["/api/*", "/j/*"]
[[kv_namespaces]]
binding = "SCENES"
id = "test"
[[durable_objects.bindings]]
name = "ROOMS"
class_name = "Room"
[[migrations]]
tag = "v1"
new_sqlite_classes = ["Room"]
[[r2_buckets]]
binding = "ROOM_SCENES"
bucket_name = "axdraw-rooms"
[[d1_databases]]
binding = "DB"
database_name = "axdraw-db"
database_id = "00000000-0000-0000-0000-000000000000"
`,
);
const state = join(work, "state");

const server = LIVE
  ? null
  : spawn(
      WRANGLER[0],
      [...WRANGLER.slice(1), "dev", "-c", config, "--port", String(PORT), "--persist-to", state],
      { cwd: work, stdio: "ignore", detached: true },
    );

/** Runs SQL against the local D1 the Worker is using. */
function sql(command) {
  const out = execFileSync(
    WRANGLER[0],
    [...WRANGLER.slice(1), "d1", "execute", "axdraw-db", "-c", config, "--local", "--persist-to", state, "--json", "--command", command],
    { cwd: work, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  return JSON.parse(out)[0].results;
}

async function waitForServer(timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(BASE)).ok) return;
    } catch {
      // Not up yet.
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("wrangler dev did not start");
}

let browser;
try {
  await waitForServer();
  browser = await chromium.launch({
    ...(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {}),
    ...(LIVE && process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {}),
    // CHROMIUM_ARGS: extra flags, e.g. trusting a proxy's CA by its key.
    args: ["--no-sandbox", ...(process.env.CHROMIUM_ARGS ?? "").split(" ").filter(Boolean)],
  });

  const errors = [];
  /** A browser profile: its own localStorage, i.e. its own person or device. */
  async function profile(name) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    await context.addInitScript(() => {
      window.__copied = [];
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: async (text) => void window.__copied.push(text) },
      });
    });
    const open = async (url = BASE) => {
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(`${name}: ${error.message}`));
      await page.goto(url, { waitUntil: "networkidle" });
      await page.waitForFunction(() => Boolean(window.axdraw));
      return page;
    };
    return { context, open };
  }

  const drag = async (page, from, to) => {
    await page.mouse.move(from[0], from[1]);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) {
      await page.mouse.move(from[0] + ((to[0] - from[0]) * i) / 10, from[1] + ((to[1] - from[1]) * i) / 10);
    }
    await page.mouse.up();
  };
  const rect = async (page, from, to) => {
    await page.keyboard.press("r");
    await drag(page, from, to);
    await page.keyboard.press("Escape");
  };
  const live = (page) =>
    page.evaluate(() => window.axdraw.elements.filter((element) => !element.isDeleted).map((element) => element.id));
  const boards = (page) => page.evaluate(() => window.axdraw.listBoards());
  const currentName = (page) => page.evaluate(() => window.axdraw.currentBoardName());
  const lastCopied = (page) => page.evaluate(() => window.__copied[window.__copied.length - 1]);
  const onScreen = (page) =>
    page.evaluate(() => {
      const { zoom, scrollX, scrollY } = window.axdraw.state;
      const w = innerWidth / zoom;
      const h = innerHeight / zoom;
      return window.axdraw.elements.filter(
        (e) => !e.isDeleted && e.x + scrollX < w && e.x + e.width + scrollX > 0 && e.y + scrollY < h && e.y + e.height + scrollY > 0,
      ).length;
    });

  /* -------------------------------------------------- share links -- */

  const teacher = await profile("teacher");
  let tPage = await teacher.open();
  await rect(tPage, [300, 300], [420, 380]);
  await rect(tPage, [700, 500], [820, 580]);
  await tPage.click(".share-btn");
  await tPage.click(".share-snapshot");
  await tPage.waitForFunction(() => window.__copied.length > 0);
  const shareUrl = await lastCopied(tPage);
  await tPage.keyboard.press("Escape");
  check("the Share dialog copies a snapshot link", /#share=/.test(shareUrl ?? ""), shareUrl);

  const student = await profile("student");
  let sPage = await student.open();
  // The student's own work, far away where a share used to land on top of it.
  await sPage.evaluate(() => {
    window.axdraw.state.scrollX = -5000;
    window.axdraw.state.scrollY = -5000;
  });
  await rect(sPage, [300, 300], [400, 400]);
  const ownBoard = await sPage.evaluate(() => window.axdraw.currentBoardId());
  // Straight after it was made — the moment a class opens a link.
  await sPage.goto(shareUrl, { waitUntil: "networkidle" });
  await sPage.waitForFunction(() => window.axdraw.currentBoardName().startsWith("받은 그림"), null, { timeout: 10000 });
  check("a share link opens in a canvas of its own", (await currentName(sPage)).startsWith("받은 그림"), await currentName(sPage));
  check("the shared drawing is all there", (await live(sPage)).length === 2, `${(await live(sPage)).length} elements`);
  check("and on screen, not off in the distance", (await onScreen(sPage)) >= 1, `${await onScreen(sPage)} on screen`);
  const ownStill = await sPage.evaluate(
    (id) => JSON.parse(window.axdrawStore.readScene(`axdraw:scene:${id}`)).elements.filter((e) => !e.isDeleted).length,
    ownBoard,
  );
  check("the student's own canvas is untouched", ownStill === 1, `${ownStill} on their own canvas`);
  const boardsBefore = (await boards(sPage)).length;
  await sPage.evaluate((url) => (location.hash = new URL(url).hash), shareUrl);
  await sPage.waitForTimeout(800);
  check("opening the same link again reuses that canvas", (await boards(sPage)).length === boardsBefore, `${boardsBefore} -> ${(await boards(sPage)).length}`);

  /* -------------------------------------------------- live rooms -- */

  // SKIP_ROOMS: for networks that cannot carry WebSockets (some egress proxies).
  if (process.env.SKIP_ROOMS) console.log("  --  live rooms skipped (SKIP_ROOMS)");
  else {

  await tPage.click(".share-btn");
  await tPage.click(".share-live-start");
  await tPage.waitForFunction(() => window.__copied.some((text) => text.includes("#room=")));
  const roomUrl = await lastCopied(tPage);
  // The one Invite button shows the code, the QR and the link together.
  await tPage.waitForSelector(".join-code", { timeout: 15000 });
  const invite = await tPage.evaluate(() => ({
    code: document.querySelector(".join-code")?.getAttribute("aria-label") ?? "",
    qr: Boolean(document.querySelector(".join-qr svg")),
    link: document.querySelector(".join-link-row .share-url")?.value ?? "",
    buttons: document.querySelectorAll(".share-option.is-recommended .primary-btn").length,
  }));
  check(
    "one Invite button shows the join code, the QR and the short link together",
    /^\d{6}$/.test(invite.code) && invite.qr && invite.link.endsWith(`/j/${invite.code}`) && invite.buttons === 1,
    JSON.stringify(invite),
  );
  await tPage.click(".join-private");
  check("the long private link can still be copied from there", (await lastCopied(tPage)).includes("#room="), await lastCopied(tPage));
  await tPage.keyboard.press("Escape");
  await tPage.keyboard.press("Escape");
  const roomId = /#room=([A-Za-z0-9]+)/.exec(roomUrl)[1];
  check("the Share dialog starts a live room", Boolean(roomId), roomUrl);
  check(
    "the room belongs to the teacher's canvas",
    (await tPage.evaluate(() => window.axdraw.listBoards().find((b) => b.id === window.axdraw.currentBoardId())?.room?.id)) === roomId,
  );
  const teacherBoards = (await boards(tPage)).length;
  await tPage.reload({ waitUntil: "networkidle" });
  await tPage.waitForFunction(() => Boolean(window.axdraw.collab), null, { timeout: 10000 });
  check(
    "reloading the owner's tab does not spawn a duplicate canvas",
    (await boards(tPage)).length === teacherBoards,
    `${teacherBoards} -> ${(await boards(tPage)).length}`,
  );
  await tPage.goto(BASE, { waitUntil: "networkidle" });
  await tPage.waitForFunction(() => Boolean(window.axdraw.collab), null, { timeout: 10000 });
  check(
    "coming back without the link reconnects the canvas to its room",
    (await tPage.evaluate(() => window.axdraw.collab?.id)) === roomId,
  );

  await sPage.goto(roomUrl, { waitUntil: "networkidle" });
  await sPage.waitForFunction(() => window.axdraw.elements.filter((e) => !e.isDeleted).length === 2, null, { timeout: 15000 });
  check("a student joining sees the teacher's drawing", (await live(sPage)).length === 2);

  // Erase one shape while the student is away; their browser keeps the old copy.
  const erased = (await live(tPage))[0];
  await sPage.waitForTimeout(1000); // let the student's copy reach their storage
  const staleCopy = await sPage.evaluate(
    () => JSON.parse(window.axdrawStore.readScene(`axdraw:scene:${window.axdraw.currentBoardId()}`)).elements.filter((e) => !e.isDeleted).length,
  );
  check("the student's browser holds a copy of the room", staleCopy === 2, `${staleCopy} stored`);
  await sPage.close();
  await tPage.evaluate((id) => {
    const app = window.axdraw;
    app.state.selectedIds = new Set([id]);
    app.deleteSelection();
  }, erased);
  await tPage.close({ runBeforeUnload: true }); // pagehide flushes the room save
  await new Promise((r) => setTimeout(r, 1500));

  sPage = await student.open(roomUrl);
  await sPage.waitForFunction(() => Boolean(window.axdraw.collab), null, { timeout: 10000 });
  await sPage.waitForTimeout(2500);
  check(
    "an erased shape stays erased for someone rejoining with an old copy",
    !(await live(sPage)).includes(erased),
    JSON.stringify(await live(sPage)),
  );
  const observer = await profile("observer");
  const oPage = await observer.open(roomUrl);
  await oPage.waitForTimeout(3000);
  check(
    "and the rejoin did not bring it back for anyone else",
    !(await live(oPage)).includes(erased) && (await live(oPage)).length === 1,
    JSON.stringify(await live(oPage)),
  );

  // A snapshot opened from inside a room must not leak into the room.
  await sPage.evaluate((url) => (location.hash = new URL(url).hash), shareUrl);
  await sPage.waitForTimeout(1500);
  check("a share link opened inside a room leaves the room", !(await sPage.evaluate(() => Boolean(window.axdraw.collab))));
  await oPage.waitForTimeout(1500);
  check("and nothing from it reaches the room", (await live(oPage)).length === 1, `${(await live(oPage)).length} in the room`);

  // Another room's link while in a room switches rooms instead of doing nothing.
  await oPage.evaluate(() => window.axdraw.newBoard());
  await oPage.evaluate(() => window.axdraw.startCollab());
  await oPage.waitForFunction(() => Boolean(window.axdraw.collab));
  const otherRoom = await oPage.evaluate(() => window.axdraw.collab.url);
  await sPage.evaluate((url) => (location.hash = new URL(url).hash), roomUrl);
  await sPage.waitForFunction((id) => window.axdraw.collab?.id === id, roomId, { timeout: 10000 });
  await sPage.evaluate((url) => (location.hash = new URL(url).hash), otherRoom);
  await sPage.waitForFunction((url) => window.axdraw.collab?.url === url, otherRoom, { timeout: 10000 }).catch(() => undefined);
  check(
    "pasting another room's link while in a room switches to it",
    (await sPage.evaluate(() => window.axdraw.collab?.url)) === otherRoom,
  );

  // A room in one tab, a new canvas in another tab of the same browser. The
  // open canvas used to be one value shared by all tabs: the room tab then
  // saved the room's drawing into the other tab's new canvas.
  const pupil = await profile("pupil");
  const roomTab = await pupil.open(otherRoom);
  await roomTab.waitForFunction(() => Boolean(window.axdraw.collab), null, { timeout: 10000 });
  const roomBoard = await roomTab.evaluate(() => window.axdraw.currentBoardId());
  const roomName = await roomTab.evaluate(() => window.axdraw.currentBoardName());
  const plainTab = await pupil.open();
  await plainTab.evaluate(() => window.axdraw.newBoard());
  const plainBoard = await plainTab.evaluate(() => window.axdraw.currentBoardId());
  await rect(oPage, [300, 300], [420, 380]); // someone draws in the room
  await roomTab.waitForFunction(() => window.axdraw.elements.some((e) => !e.isDeleted), null, { timeout: 10000 });
  await roomTab.waitForTimeout(800);
  const placed = await roomTab.evaluate(
    ([room, plain]) => {
      const live = (id) => JSON.parse(window.axdrawStore.readScene(`axdraw:scene:${id}`) || '{"elements":[]}').elements.filter((e) => !e.isDeleted).length;
      return {
        room: live(room),
        plain: live(plain),
        field: document.querySelector(".board-name-input").value,
        inRoom: window.axdraw.elements.filter((e) => !e.isDeleted).map((e) => `${e.type}@${Math.round(e.x)},${Math.round(e.y)}`),
      };
    },
    [roomBoard, plainBoard],
  );
  check(
    "a room's drawing stays in the room's canvas when another tab opens a new one",
    placed.room === 1 && placed.plain === 0 && placed.field === roomName,
    JSON.stringify(placed),
  );
  await roomTab.reload({ waitUntil: "networkidle" });
  await roomTab.waitForTimeout(1000);
  check(
    "and the room tab reloading does not rename the other tab's canvas",
    (await plainTab.$eval(".board-name-input", (node) => node.value)) !== roomName,
    await plainTab.$eval(".board-name-input", (node) => node.value),
  );


  // Leaving a room before its saved drawing has arrived — a slow phone, or a
  // quick "New canvas" right after opening the link. The download used to
  // finish anyway and pour the room's drawing into whatever canvas was open
  // by then, and broadcast it into that canvas's room.
  const hopper = await profile("hopper");
  const hopPage = await hopper.open();
  await hopPage.route(`**/api/rooms/${roomId}/scene`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await route.continue();
  });
  await hopPage.evaluate((url) => (location.hash = new URL(url).hash), roomUrl);
  await hopPage.waitForFunction((id) => window.axdraw.collab?.id === id, roomId, { timeout: 10000 });
  await hopPage.evaluate(() => window.axdraw.newBoard());
  const fresh = await hopPage.evaluate(() => window.axdraw.currentBoardId());
  await hopPage.waitForTimeout(4000);
  const leaked = await hopPage.evaluate(
    (id) => ({
      onScreen: window.axdraw.elements.filter((e) => !e.isDeleted).length,
      stored: JSON.parse(window.axdrawStore.readScene(`axdraw:scene:${id}`) || '{"elements":[]}').elements.filter((e) => !e.isDeleted).length,
    }),
    fresh,
  );
  check(
    "a room left before its drawing arrives does not pour it into the next canvas",
    leaked.onScreen === 0 && leaked.stored === 0,
    JSON.stringify(leaked),
  );

  // "Bring everyone to my view": one press puts every participant's screen on
  // the area the presenter is looking at.
  const presenter = await profile("presenter");
  const pPage = await presenter.open();
  await pPage.evaluate(() => window.axdraw.startCollab());
  await pPage.waitForFunction(() => Boolean(window.axdraw.collab));
  const gatherUrl = await pPage.evaluate(() => window.axdraw.collab.url);
  const attendee = await profile("attendee");
  const aPage = await attendee.open(gatherUrl);
  await aPage.waitForFunction(() => Boolean(window.axdraw.collab), null, { timeout: 10000 });
  await aPage.waitForTimeout(800);
  await pPage.evaluate(() => {
    const app = window.axdraw;
    app.state.scrollX = -6000;
    app.state.scrollY = -4000;
    app.render();
  });
  await pPage.click(".share-btn");
  await pPage.click(".share-gather");
  await pPage.keyboard.press("Escape");
  await aPage.waitForTimeout(1500);
  const centres = await Promise.all(
    [pPage, aPage].map((pg) =>
      pg.evaluate(() => {
        const { zoom, scrollX, scrollY } = window.axdraw.state;
        return [innerWidth / 2 / zoom - scrollX, innerHeight / 2 / zoom - scrollY].map(Math.round);
      }),
    ),
  );
  check(
    "gathering moves a participant's view onto the presenter's",
    Math.abs(centres[0][0] - centres[1][0]) < 60 && Math.abs(centres[0][1] - centres[1][1]) < 60,
    JSON.stringify(centres),
  );

  // A real class: three people drawing at the same moment, two of them
  // dragging the same shape. Everyone must end with the same canvas — every
  // shape once, nothing duplicated, the dragged shape in one place.
  const crowd = [aPage];
  for (const name of ["student-b", "student-c"]) {
    const extra = await (await profile(name)).open(gatherUrl);
    await extra.waitForFunction(() => Boolean(window.axdraw.collab), null, { timeout: 10000 });
    crowd.push(extra);
  }
  await pPage.evaluate(() => window.axdraw.newBoard()).catch(() => undefined);
  const everyone = [pPage, ...crowd].slice(1); // the three students
  await Promise.all(
    everyone.map((pg, who) =>
      pg.evaluate(async (who) => {
        const app = window.axdraw;
        for (let i = 0; i < 5; i++) {
          app.setTool?.("rectangle");
          // Shapes straight through the API, at the same time from all three.
          const id = `p${who}-${i}`;
          const now = Date.now();
          app.elements = [
            ...app.elements,
            {
              id, type: "rectangle", x: who * 300, y: i * 120, width: 100, height: 80, angle: 0,
              strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "hachure", strokeWidth: 2,
              strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null,
              seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: now,
              link: null, locked: false,
            },
          ];
          app.commit();
          await new Promise((r) => setTimeout(r, 60));
        }
      }, who),
    ),
  );
  await everyone[0].waitForTimeout(3000);
  // Two people drag the same shape at once.
  await Promise.all(
    everyone.slice(0, 2).map((pg, who) =>
      pg.evaluate((dx) => {
        const app = window.axdraw;
        const target = app.elements.find((e) => e.id === "p2-0");
        if (!target) return;
        app.elements = app.elements.map((e) =>
          e.id === "p2-0" ? { ...e, x: e.x + dx, version: e.version + 1, updated: Date.now() } : e,
        );
        app.commit();
      }, who === 0 ? 50 : -50),
    ),
  );
  await everyone[0].waitForTimeout(3000);
  const views = await Promise.all(
    everyone.map((pg) =>
      pg.evaluate(() => {
        const live = window.axdraw.elements.filter((e) => !e.isDeleted && /^p\d-\d$/.test(e.id));
        return {
          count: live.length,
          unique: new Set(live.map((e) => e.id)).size,
          dragged: live.find((e) => e.id === "p2-0")?.x ?? null,
        };
      }),
    ),
  );
  check(
    "three people drawing at once all end with every shape, exactly once",
    views.every((v) => v.count === 15 && v.unique === 15),
    JSON.stringify(views),
  );
  check(
    "a shape two people dragged at once ends in the same place for everyone",
    views.every((v) => v.dragged !== null && v.dragged === views[0].dragged),
    JSON.stringify(views.map((v) => v.dragged)),
  );

  // Someone whose connection quietly dropped keeps drawing on an older copy.
  // Their save used to replace the room's newer one outright, erasing what
  // everyone else drew meanwhile; now the room refuses it, their browser
  // merges the newer save in, and both people's work is kept.
  const host = await (await profile("conflict-host")).open();
  await host.evaluate(() => window.axdraw.startCollab());
  await host.waitForFunction(() => Boolean(window.axdraw.collab?.restored), null, { timeout: 10000 });
  const conflictUrl = await host.evaluate(() => window.axdraw.collab.url);
  const late = await (await profile("conflict-late")).open(conflictUrl);
  await late.waitForFunction(() => Boolean(window.axdraw.collab?.restored), null, { timeout: 10000 });
  // Cut off without noticing: nothing in, nothing out.
  await late.evaluate(() => {
    const ws = window.axdraw.collab.ws;
    ws.onmessage = null;
    ws.send = () => undefined;
  });
  await rect(host, [200, 200], [300, 280]);
  await host.waitForTimeout(400);
  await host.evaluate(() => window.axdraw.collab.flushSave());
  await host.waitForTimeout(1500);
  await rect(late, [500, 200], [600, 280]);
  await late.waitForTimeout(400);
  await late.evaluate(() => window.axdraw.collab.flushSave());
  await late.waitForTimeout(2500);
  const lateSees = (await live(late)).length;
  await host.context().close();
  await late.context().close();
  const reader = await (await profile("conflict-reader")).open(conflictUrl);
  await reader.waitForFunction(() => window.axdraw.elements.some((e) => !e.isDeleted), null, { timeout: 15000 }).catch(() => undefined);
  await reader.waitForTimeout(1000);
  const saved = (await live(reader)).length;
  check(
    "a save from an out-of-date copy merges instead of erasing others' work",
    saved === 2 && lateSees === 2,
    `room keeps ${saved}, the late browser shows ${lateSees}`,
  );
  await reader.context().close();

  // Live sync: a stroke shows up for the class while it is being drawn, and
  // changing one shape on a big canvas sends that shape, not the canvas.
  {
    const lecturer = await (await profile("sync-teacher")).open();
    await lecturer.evaluate(() => {
      document.querySelector(".welcome")?.remove();
      const app = window.axdraw;
      const shapes = [];
      for (let i = 0; i < 400; i++) {
        shapes.push({ id: `bulk-${i}`, type: "rectangle", x: (i % 20) * 60, y: 900 + Math.floor(i / 20) * 60, width: 50, height: 40,
          angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid",
          roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: i + 1, version: 1, versionNonce: 1,
          isDeleted: false, boundElements: null, updated: Date.now(), link: null, locked: false });
      }
      app.elements = shapes;
      app.commit();
    });
    await lecturer.evaluate(() => window.axdraw.startCollab());
    await lecturer.waitForFunction(() => Boolean(window.axdraw.collab?.restored), null, { timeout: 15000 });
    const syncUrl = await lecturer.evaluate(() => window.axdraw.collab.url);
    const learner = await (await profile("sync-student")).open(syncUrl);
    await learner.waitForFunction(() => window.axdraw.elements.filter((e) => !e.isDeleted).length >= 400, null, { timeout: 20000 });
    await lecturer.waitForTimeout(800);

    // Count what the lecturer's socket sends from here on.
    await lecturer.evaluate(() => {
      window.__sent = [];
      const ws = window.axdraw.collab.ws;
      const send = ws.send.bind(ws);
      ws.send = (data) => { window.__sent.push(data.byteLength ?? data.length ?? 0); return send(data); };
    });
    await lecturer.keyboard.press("p");
    await lecturer.mouse.move(300, 300);
    await lecturer.mouse.down();
    for (let i = 0; i < 25; i++) await lecturer.mouse.move(300 + i * 12, 300 + Math.sin(i / 3) * 40, { steps: 2 });
    // Still drawing: the button is down.
    const seenMidStroke = await learner
      .waitForFunction(() => window.axdraw.elements.some((e) => e.type === "freedraw" && !e.isDeleted && e.points.length > 5), null, { timeout: 5000 })
      .then(() => true, () => false);
    await lecturer.mouse.up();
    check("students see a stroke while the teacher is still drawing it", seenMidStroke);

    await lecturer.keyboard.press("Escape");
    await lecturer.keyboard.press("v");
    await lecturer.waitForTimeout(500);
    await lecturer.evaluate(() => { window.__sent = []; });
    await lecturer.evaluate(() => {
      const app = window.axdraw;
      const shape = app.elements.find((e) => e.id === "bulk-0");
      shape.x += 30;
      shape.version += 1;
      app.commit();
    });
    await learner.waitForFunction(() => window.axdraw.elements.find((e) => e.id === "bulk-0")?.x === 30, null, { timeout: 5000 }).catch(() => undefined);
    const bytes = await lecturer.evaluate(() => window.__sent.reduce((n, b) => n + b, 0));
    const moved = await learner.evaluate(() => window.axdraw.elements.find((e) => e.id === "bulk-0")?.x);
    check(
      "moving one shape on a 400-shape canvas sends only that shape",
      moved === 30 && bytes > 0 && bytes < 4000,
      `${bytes} bytes sent, student sees x=${moved}`,
    );
    await lecturer.context().close();
    await learner.context().close();
  }

  // The sweep of empty canvases and dead room links.
  const tidy = await profile("tidy");
  const tPage2 = await tidy.open();
  const roomKey = /#room=[A-Za-z0-9]+,([A-Za-z0-9_-]+)/.exec(roomUrl)[1];
  await tPage2.evaluate(
    ({ roomId, roomKey }) => {
      const app = window.axdraw;
      app.newBoard(); // empty
      app.newBoard(); // empty, will be the one with work
    },
    { roomId, roomKey },
  );
  await rect(tPage2, [300, 300], [420, 380]);
  const workBoard = await tPage2.evaluate(() => window.axdraw.currentBoardId());
  await tPage2.evaluate(
    ({ roomId, roomKey }) => {
      // A room canvas whose copy here is empty, while the room has a drawing on
      // the server; a link to a room that has nothing; a link to the room with
      // a drawing but no canvas here.
      const boards = JSON.parse(localStorage.getItem("axdraw:boards"));
      boards.push({ id: "roomcopy", name: "협업 old", updated: Date.now(), room: { id: roomId, key: roomKey } });
      localStorage.setItem("axdraw:boards", JSON.stringify(boards));
      localStorage.setItem(
        "axdraw:rooms",
        JSON.stringify([
          { id: "deadroom00000001", key: "AAAAAAAAAAAAAAAAAAAAAA", name: "빈 방", visited: Date.now() },
          { id: roomId, key: roomKey, name: "그림 있는 방", visited: Date.now() },
        ]),
      );
      window.axdraw.newBoard(); // open on a blank canvas
    },
    { roomId, roomKey },
  );
  const removed = await tPage2.evaluate(() => window.axdraw.cleanupEmpty());
  const tidied = await tPage2.evaluate(() => ({
    boards: window.axdraw.listBoards().map((b) => b.id),
    rooms: JSON.parse(localStorage.getItem("axdraw:rooms")).filter((r) => !r.deleted).map((r) => r.name),
    open: window.axdraw.currentBoardId(),
  }));
  check(
    "the sweep removes empty canvases and links to empty rooms",
    removed.canvases === 3 && removed.rooms === 1 && !tidied.rooms.includes("빈 방"),
    JSON.stringify({ removed, tidied }),
  );
  check(
    "and keeps the canvas with work, plus a room canvas whose drawing is on the server",
    tidied.boards.includes(workBoard) && tidied.boards.includes("roomcopy") && tidied.rooms.includes("그림 있는 방"),
    JSON.stringify(tidied),
  );
  check("and opens the canvas with work instead of a blank one", tidied.open === workBoard);

  // A room saved while scenes went to KV — before the R2 bucket existed.
  if (!LIVE) {
    const sealed = await tPage2.evaluate(async () => {
      const element = window.axdraw.elements.find((e) => !e.isDeleted);
      const keyBytes = crypto.getRandomValues(new Uint8Array(16));
      const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const plain = new TextEncoder().encode(JSON.stringify({ elements: [element], files: {} }));
      const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
      const body = new Uint8Array(iv.length + cipher.length);
      body.set(iv);
      body.set(cipher, iv.length);
      const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
      return { key: b64(keyBytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), body: b64(body) };
    });
    const kvRoom = "kvroom0000000001";
    const file = join(work, "kvscene.bin");
    writeFileSync(file, Buffer.from(sealed.body, "base64"));
    execFileSync(
      WRANGLER[0],
      [...WRANGLER.slice(1), "kv", "key", "put", `room:${kvRoom}`, "--path", file, "--binding", "SCENES", "--local", "--persist-to", state, "-c", config],
      { cwd: work, stdio: "ignore" },
    );
    const old = await profile("old-room");
    const oldPage = await old.open(`${BASE}/#room=${kvRoom},${sealed.key}`);
    await oldPage.waitForFunction(() => window.axdraw.elements.some((e) => !e.isDeleted), null, { timeout: 15000 }).catch(() => undefined);
    check("a room saved before the move to R2 still opens with its drawing", (await live(oldPage)).length === 1);
  }
  }

  /* -------------------------------------------------- cloud -- */

  if (LIVE && process.env.CLOUD !== "1") {
    const visitor = await profile("visitor");
    const vPage = await visitor.open();
    await rect(vPage, [300, 300], [420, 380]);
    check("the cloud chip offers cloud saving", (await vPage.getAttribute(".cloud-chip", "data-state")) === "off");
    await vPage.click(".cloud-chip");
    await vPage.fill(".cloud-email", "e2e-check@example.com");
    await vPage.check(".consent-privacy");
    await vPage.click(".cloud-submit");
    await vPage.waitForFunction(() => (document.querySelector(".cloud-error")?.textContent ?? "").length > 0, null, { timeout: 15000 });
    check(
      "before the database exists, signing up says so plainly",
      /not switched on/.test((await vPage.textContent(".cloud-error")) ?? ""),
      await vPage.textContent(".cloud-error"),
    );
    check("and leaves nothing half-registered", await vPage.evaluate(() => !localStorage.getItem("axdraw:cloud")));
    check("the drawing is untouched", (await live(vPage)).length === 1);
    check("no page errors", errors.length === 0, errors.join(" | "));
    throw "done";
  }

  // What the server holds, read back through the API with the browser's own
  // credentials — works against a deployed site, where the database cannot
  // be queried directly.
  const cloudApi = (page, path, account) =>
    page.evaluate(
      async ({ path, account }) => {
        const acct = account ?? JSON.parse(localStorage.getItem("axdraw:cloud"));
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`axdraw-cloud-auth:${acct.secret}`));
        let binary = "";
        for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
        const token = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        const response = await fetch(path, { headers: { authorization: `Bearer ${acct.workspace}.${token}` } });
        return { status: response.status, body: await response.json().catch(() => null), account: acct };
      },
      { path, account },
    );
  // A throwaway address on a live site; the run deletes it again at the end.
  const testEmail = LIVE ? `e2e-check+${Date.now()}@example.com` : "teacher@example.com";

  const PASSWORD = "class-2026!";
  /** Sign up through the window a person uses: the chip, then "create an account". */
  const signup = async (page, email, { consent = true, marketing = true } = {}) => {
    await page.click(".cloud-chip");
    await page.click(".cloud-swap");
    await page.fill(".cloud-email", email);
    await page.fill(".cloud-password", PASSWORD);
    await page.fill(".cloud-password-confirm", PASSWORD);
    if (consent) await page.check(".consent-privacy");
    if (marketing) await page.check(".consent-marketing");
    await page.click(".cloud-submit");
  };
  const login = async (page, email, password = PASSWORD) => {
    await page.click(".cloud-chip");
    await page.fill(".cloud-email", email);
    await page.fill(".cloud-password", password);
    await page.click(".cloud-submit");
  };
  const chipState = (page) => page.getAttribute(".cloud-chip", "data-state");

  const laptop = await profile("laptop");
  const lPage = await laptop.open();
  await rect(lPage, [300, 300], [420, 380]);
  check("the cloud chip starts at 'log in'", (await chipState(lPage)) === "off");
  await signup(lPage, LIVE ? testEmail : "Teacher@Example.com", { consent: false });
  await lPage.waitForFunction(() => (document.querySelector(".cloud-error")?.textContent ?? "").length > 0);
  check(
    "the required consent cannot be skipped",
    await lPage.evaluate(() => !localStorage.getItem("axdraw:cloud")),
    await lPage.textContent(".cloud-error"),
  );
  await lPage.check(".consent-privacy");
  await lPage.check(".consent-marketing");
  await lPage.click(".cloud-submit");
  await lPage.waitForFunction(() => document.querySelector(".cloud-chip")?.dataset.state === "saved", null, { timeout: 20000 });
  check("signing up switches saving to the account on", true);
  if (LIVE) {
    const account = await cloudApi(lPage, "/api/cloud/account");
    check(
      "the email and both consents are recorded",
      account.status === 200 && account.body.email === testEmail && account.body.marketing === true,
      JSON.stringify(account.body),
    );
  } else {
    const lead = sql("SELECT email, marketing_consent, consent_version FROM leads");
    const accounts = sql("SELECT email, length(pw_hash) AS hash FROM accounts");
    check(
      "the email and both consents are recorded",
      lead.length === 1 && lead[0].email === "teacher@example.com" && lead[0].marketing_consent === 1,
      JSON.stringify(lead),
    );
    check(
      "the password is stored only as a hash",
      accounts.length === 1 && accounts[0].hash === 64 && !JSON.stringify(sql("SELECT * FROM accounts")).includes(PASSWORD),
      JSON.stringify(accounts),
    );
  }

  // A live room run from the laptop: its link must reach the account too.
  let laptopRoom = null;
  if (!process.env.SKIP_ROOMS) {
    await lPage.evaluate(() => window.axdraw.startCollab());
    await lPage.waitForFunction(() => Boolean(window.axdraw.collab), null, { timeout: 10000 });
    laptopRoom = await lPage.evaluate(() => window.axdraw.collab.id);
    await lPage.waitForTimeout(2500); // the room list goes up a moment after it changes
  }

  await lPage.evaluate(() => window.axdraw.newBoard());
  await rect(lPage, [500, 400], [620, 480]);
  const listStored = async () =>
    LIVE ? (await cloudApi(lPage, "/api/cloud/canvases")).body.canvases : sql("SELECT id, name, size FROM canvases");
  let stored = await listStored();
  // Saves trail edits by a couple of seconds, more against a real deployment.
  for (let deadline = Date.now() + 15000; stored.filter((row) => !row.id.startsWith("_")).length < 2 && Date.now() < deadline; ) {
    await lPage.waitForTimeout(1000);
    stored = await listStored();
  }
  stored = stored.filter((row) => !row.id.startsWith("_")); // the room list is stored beside the canvases
  check("every canvas is saved to the account", stored.length === 2, `${stored.length} canvases`);
  check("canvas names reach the server encrypted", stored.every((row) => !/캔버스/.test(row.name)), stored.map((r) => r.name.slice(0, 12)).join(","));

  // A save that fails must say why, offer to try again, and recover — the
  // chip used to sit on "saving…" with no error at all.
  const canvasPut = /\/api\/cloud\/canvases\/[a-z0-9]+$/;
  await lPage.route(canvasPut, (route) =>
    route.request().method() === "PUT" ? route.fulfill({ status: 500, body: "" }) : route.continue(),
  );
  await rect(lPage, [520, 200], [600, 260]);
  await lPage.waitForFunction(() => document.querySelector(".cloud-chip")?.dataset.state === "error", null, { timeout: 15000 });
  const alert = await lPage.evaluate(() => ({
    shown: !document.querySelector(".cloud-alert").hidden,
    text: document.querySelector(".cloud-alert-text").textContent,
    retry: Boolean(document.querySelector(".cloud-alert .cloud-retry")),
    error: window.axdraw.cloud.lastError,
  }));
  check(
    "a failed save shows its reason and a try-again button",
    alert.shown && alert.retry && alert.error.length > 0 && /500/.test(alert.text),
    JSON.stringify(alert),
  );
  check("and says it will try again by itself", /\d+/.test(alert.text.split("·")[1] ?? ""), alert.text);
  await lPage.unroute(canvasPut);
  await lPage.route(canvasPut, (route) => (route.request().method() === "PUT" ? route.abort() : route.continue()));
  await lPage.click(".cloud-retry");
  await lPage.waitForFunction(
    () => document.querySelector(".cloud-chip")?.dataset.state === "error" && window.axdraw.cloud.lastError.length > 0,
    null,
    { timeout: 15000 },
  );
  check("a dropped connection is reported, not left on 'saving'", (await lPage.evaluate(() => window.axdraw.cloud.lastError)).length > 0);
  await lPage.unroute(canvasPut);
  await lPage.click(".cloud-retry");
  await lPage.waitForFunction(() => document.querySelector(".cloud-chip")?.dataset.state === "saved", null, { timeout: 20000 });
  check("'try again' saves once the server answers", await lPage.evaluate(() => document.querySelector(".cloud-alert").hidden));
  // Take the test shape back out, so the canvas holds what the rest expects.
  await lPage.evaluate(() => window.axdraw.undo());
  await lPage.waitForTimeout(500);
  await lPage.evaluate(() => window.axdraw.saveNow());
  await lPage.waitForFunction(() => window.axdraw.cloud.status === "saved" && !window.axdraw.cloud.pushing.size, null, { timeout: 20000 });

  // After a reload, switching between unchanged canvases uploads nothing.
  await lPage.reload({ waitUntil: "networkidle" });
  await lPage.waitForFunction(() => window.axdraw?.cloud.status === "saved", null, { timeout: 20000 });
  const puts = [];
  const countPut = (request) => {
    if (request.method() === "PUT" && canvasPut.test(request.url()) && !request.url().endsWith("/_rooms")) puts.push(request.url());
  };
  lPage.on("request", countPut);
  const others = await lPage.evaluate(() => window.axdraw.listBoards().map((b) => b.id).filter((id) => id !== window.axdraw.currentBoardId()));
  const here = await lPage.evaluate(() => window.axdraw.currentBoardId());
  await lPage.evaluate((id) => window.axdraw.openBoard(id), others[0]);
  await lPage.waitForTimeout(1500);
  await lPage.evaluate((id) => window.axdraw.openBoard(id), here);
  await lPage.waitForTimeout(4000);
  lPage.off("request", countPut);
  check("reopening unchanged canvases after a reload uploads nothing", puts.length === 0, puts.join(", "));


  // Another device: nothing but the email and password.
  const tablet = await profile("tablet");
  const tabPage = await tablet.open();
  await login(tabPage, LIVE ? testEmail : "teacher@example.com", "wrong-password");
  await tabPage.waitForFunction(() => (document.querySelector(".cloud-error")?.textContent ?? "").length > 0, null, { timeout: 15000 });
  check("a wrong password is refused", /Wrong email or password/.test(await tabPage.textContent(".cloud-error")), await tabPage.textContent(".cloud-error"));
  await tabPage.fill(".cloud-password", PASSWORD);
  await tabPage.click(".cloud-submit");
  await tabPage.waitForFunction(() => window.axdraw.elements.some((e) => !e.isDeleted), null, { timeout: 20000 });
  check(
    "logging in on another device lists the account's canvases",
    (await boards(tabPage)).filter((b) => b.cloudSynced || b.remote).length >= 2,
    JSON.stringify((await boards(tabPage)).map((b) => b.name)),
  );
  check("and opens one with its drawing", (await live(tabPage)).length === 1);
  if (laptopRoom) {
    const tabletRooms = await tabPage.evaluate(() =>
      JSON.parse(localStorage.getItem("axdraw:rooms") || "[]").filter((r) => !r.deleted).map((r) => r.id),
    );
    check("the room list follows the login to another device", tabletRooms.includes(laptopRoom), JSON.stringify(tabletRooms));
    // And the room's canvas, opened there, joins the room again.
    const roomCanvas = await tabPage.evaluate(
      (id) => JSON.parse(localStorage.getItem("axdraw:rooms")).find((r) => r.id === id)?.boardId,
      laptopRoom,
    );
    const back = await tabPage.evaluate(() => window.axdraw.currentBoardId());
    await tabPage.evaluate((id) => window.axdraw.openBoard(id), roomCanvas);
    await tabPage.waitForFunction((id) => window.axdraw.collab?.id === id, laptopRoom, { timeout: 15000 }).catch(() => undefined);
    check(
      "a room canvas opened on another device rejoins its room",
      (await tabPage.evaluate(() => window.axdraw.collab?.id)) === laptopRoom,
    );
    await tabPage.evaluate((id) => window.axdraw.openBoard(id), back);
  }

  // Both devices edit the same canvas without seeing each other's save.
  const shared = await tabPage.evaluate(() => window.axdraw.currentBoardId());
  await lPage.evaluate((id) => window.axdraw.openBoard(id), shared);
  await lPage.waitForTimeout(800);
  await rect(tabPage, [300, 550], [380, 620]);
  await tabPage.waitForTimeout(3500);
  await rect(lPage, [700, 550], [780, 620]);
  // The laptop's save meets the tablet's, merges, and saves again: a few
  // round trips, slower against a real deployment than a local Worker. The
  // tablet sees it the next time it opens the canvas, so reopen until it
  // does — bounded, so a merge that never lands still fails.
  const reopenUntil = async (want, deadline = Date.now() + 20000) => {
    for (;;) {
      await tabPage.waitForTimeout(2000);
      await tabPage.evaluate(() => {
        const app = window.axdraw;
        const here = app.currentBoardId();
        const other = app.listBoards().find((b) => b.id !== here).id;
        app.openBoard(other);
        app.openBoard(here);
      });
      await tabPage.waitForTimeout(1500);
      if ((await live(tabPage)).length === want || Date.now() > deadline) return;
    }
  };
  await reopenUntil(3);
  const laptopView = (await live(lPage)).length;
  const tabletView = (await live(tabPage)).length;
  check(
    "edits from two devices to one canvas are both kept",
    laptopView === 3 && tabletView === 3,
    `laptop ${laptopView}, tablet ${tabletView}`,
  );

  // Log out on the tablet — a shared classroom computer.
  await tabPage.click(".cloud-chip");
  await tabPage.click(".cloud-logout");
  await tabPage.waitForFunction(() => document.querySelector(".cloud-chip")?.dataset.state === "off", null, { timeout: 15000 });
  const afterLogout = await tabPage.evaluate(() => ({
    left: window.axdraw.listBoards().filter((b) => b.cloudSynced || b.remote).length,
    onScreen: window.axdraw.elements.filter((e) => !e.isDeleted).length,
    account: localStorage.getItem("axdraw:cloud"),
    rooms: JSON.parse(localStorage.getItem("axdraw:rooms") || "[]").length,
  }));
  check(
    "logging out removes the account's canvases from that device",
    afterLogout.left === 0 && afterLogout.onScreen === 0 && afterLogout.account === null && afterLogout.rooms === 0,
    JSON.stringify(afterLogout),
  );
  const stillStored = (await listStored()).filter((row) => !row.id.startsWith("_")).length;
  check("and they stay in the account", stillStored === 2, `${stillStored} in the account`);

  // Work overwritten in the cloud can be got back: the server keeps the copy
  // each save replaced, and the browser opens one as a new canvas.
  {
    const before = await lPage.evaluate(() => window.axdraw.elements.filter((e) => !e.isDeleted).length);
    await lPage.click('button[title="Menu"]');
    await lPage.click("text=되살리기 (지운 도형 · 이전 버전)…");
    await lPage.waitForSelector(".recover-version button", { timeout: 15000 });
    const versions = await lPage.locator(".recover-version").count();
    await lPage.click(".recover-version button");
    await lPage.waitForFunction(() => /복원/.test(window.axdraw.currentBoardName()), null, { timeout: 15000 });
    const restored = await lPage.evaluate(() => ({
      name: window.axdraw.currentBoardName(),
      shapes: window.axdraw.elements.filter((e) => !e.isDeleted).length,
    }));
    check(
      "an earlier server copy of a canvas opens as a new canvas",
      versions >= 1 && restored.shapes >= 1 && restored.shapes <= before + 1,
      JSON.stringify({ versions, before, ...restored }),
    );
  }

  // A canvas well past the old 20 MB limit still saves: it streams to R2.
  if (!LIVE) {
    await lPage.evaluate(() => {
      const app = window.axdraw;
      app.newBoard();
      const big = "data:image/png;base64," + "QUJD".repeat(7_500_000); // ~30 MB
      app.files = { bigpic: { id: "bigpic", mimeType: "image/png", dataURL: big, created: Date.now() } };
      app.elements = [{ id: "bigimg", type: "image", fileId: "bigpic", status: "saved", scale: [1, 1], x: 0, y: 0,
        width: 200, height: 200, angle: 0, strokeColor: "transparent", backgroundColor: "transparent", fillStyle: "solid",
        strokeWidth: 1, strokeStyle: "solid", roughness: 0, opacity: 100, groupIds: [], frameId: null, roundness: null,
        seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: Date.now(), link: null, locked: false }];
      app.commit();
      app.saveNow();
    });
    await lPage.waitForFunction(
      () => window.axdraw.cloud.status === "saved" && !window.axdraw.cloud.pushing.size,
      null,
      { timeout: 120000 },
    ).catch(() => undefined);
    const bigId = await lPage.evaluate(() => window.axdraw.currentBoardId());
    const row = sql(`SELECT size FROM canvases WHERE id = '${bigId}'`);
    const chip = await lPage.evaluate(() => ({ status: window.axdraw.cloud.status, error: window.axdraw.cloud.lastError }));
    check(
      "a 30 MB canvas saves to the cloud (the limit is now 90 MB)",
      row.length === 1 && row[0].size > 25 * 1024 * 1024 && chip.status === "saved",
      JSON.stringify({ row, chip }),
    );
  }

  await lPage.click(".cloud-chip");
  await lPage.waitForFunction(() => !document.querySelector(".consent-marketing")?.disabled);
  await lPage.uncheck(".consent-marketing");
  await lPage.waitForTimeout(800);
  if (LIVE) {
    const account = await cloudApi(lPage, "/api/cloud/account");
    check("the newsletter consent can be withdrawn", account.body?.marketing === false, JSON.stringify(account.body));
  } else {
    const lead = sql("SELECT marketing_consent FROM leads");
    check("the newsletter consent can be withdrawn", lead[0]?.marketing_consent === 0, JSON.stringify(lead));
  }
  const credentials = (await cloudApi(lPage, "/api/cloud/canvases")).account;

  lPage.once("dialog", (dialog) => void dialog.accept());
  await lPage.click(".danger-btn");
  await lPage.waitForTimeout(1500);
  if (LIVE) {
    // The account is gone, so its old credentials no longer open anything.
    const after = await cloudApi(lPage, "/api/cloud/canvases", credentials);
    check("deleting the account removes the email and every canvas", after.status === 401, `status ${after.status}`);
  } else {
    const left = sql(
      "SELECT (SELECT count(*) FROM leads) AS leads, (SELECT count(*) FROM workspaces) AS workspaces, (SELECT count(*) FROM canvases) AS canvases, (SELECT count(*) FROM accounts) AS accounts",
    );
    check(
      "deleting the account removes the email and every canvas",
      left[0].leads === 0 && left[0].workspaces === 0 && left[0].canvases === 0 && left[0].accounts === 0,
      JSON.stringify(left[0]),
    );
  }
  check("and this browser keeps its own copies", (await boards(lPage)).length >= 2);

  // Someone who saved with the earlier email-only cloud keeps those canvases
  // when they create an account.
  if (!LIVE) {
    const veteran = await profile("veteran");
    const vetPage = await veteran.open();
    await rect(vetPage, [300, 300], [420, 380]);
    await vetPage.evaluate(() => window.axdraw.enableCloud("veteran@example.com", { privacy: true, marketing: false }));
    await vetPage.waitForTimeout(3500);
    const before = await vetPage.evaluate(() => JSON.parse(localStorage.getItem("axdraw:cloud")).workspace);
    // Their account window offers to choose a password, email filled in.
    await vetPage.click(".cloud-chip");
    await vetPage.click(".cloud-make-account");
    check("an email-only saver is offered a password", (await vetPage.inputValue(".cloud-email")) === "veteran@example.com");
    await vetPage.fill(".cloud-password", PASSWORD);
    await vetPage.fill(".cloud-password-confirm", PASSWORD);
    await vetPage.check(".consent-privacy");
    await vetPage.click(".cloud-submit");
    await vetPage.waitForFunction(() => document.querySelector(".cloud-chip")?.dataset.state === "saved", null, { timeout: 20000 });
    const after = await vetPage.evaluate(() => JSON.parse(localStorage.getItem("axdraw:cloud")).workspace);
    const phone = await profile("veteran-phone");
    const phonePage = await phone.open();
    await login(phonePage, "veteran@example.com");
    await phonePage.waitForFunction(() => window.axdraw.elements.some((e) => !e.isDeleted), null, { timeout: 20000 });
    check(
      "an account created over earlier cloud saving keeps those canvases",
      before === after && (await live(phonePage)).length === 1,
      `${before} -> ${after}`,
    );
  }

  /* -------------------------------------------------- class boards -- */

  // A teacher opens a post-it board from a canvas; students post to it from
  // the link. Permissions are enforced on the server, and uploaded files can
  // never run as part of the site.
  if (!LIVE) {
    const teacherB = await profile("board-teacher");
    const tb = await teacherB.open();
    await tb.evaluate(() => document.querySelector(".welcome")?.remove());
    await tb.evaluate(() => window.axdraw.renameBoard(window.axdraw.currentBoardId(), "행안부 블루과정"));
    // Making a board asks for the instructor password: the instructor is
    // whoever knows it, not whoever pressed the button.
    await tb.click(".board-btn");
    await tb.fill(".cb-pass-input", "강사비번-2026");
    await tb.click(".cb-pass-go");
    await tb.waitForSelector(".class-board .cb-title");
    await tb.waitForSelector(".cb-instructor.is-active", { timeout: 10000 });
    const slug = await tb.evaluate(() => window.axdraw.classBoardSlug());
    check(
      "the Board button makes a board for the canvas and pairs the two",
      /^[A-Z0-9]{8}$/.test(slug ?? "") && (await tb.textContent(".cb-title")) === "행안부 블루과정",
      String(slug),
    );
    const post = async (page, { title, text = "", link = "", file = null }) => {
      await page.click(".cb-composer-collapsed");
      await page.locator(".cb-composer .cb-input.is-title").fill(title);
      if (text) await page.locator(".cb-composer textarea").fill(text);
      if (link) await page.locator(".cb-composer input[type=url]").fill(link);
      if (file) await page.setInputFiles(".cb-composer input[type=file]", file);
      const before = await page.locator(".cb-card").count();
      await page.click(".cb-composer .cb-btn.is-primary");
      await page.waitForFunction((n) => document.querySelectorAll(".cb-card").length > n, before, { timeout: 15000 });
    };
    await post(tb, { title: "1교시 안내", text: "오늘 실습 사이트", link: "axdraw.org" });
    check(
      "a post with a link shows a link card",
      (await tb.locator(".cb-card .cb-link-host").first().textContent()) === "axdraw.org" &&
        (await tb.locator(".cb-card .cb-link").first().getAttribute("href")) === "https://axdraw.org/",
    );

    // A file dropped anywhere on the board starts a post-it with it attached,
    // and a posted file opens on a click or drags out to be saved.
    await tb.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File(["drop body"], "끌어온 자료.txt", { type: "text/plain" }));
      const target = document.querySelector(".cb-body");
      for (const type of ["dragenter", "dragover", "drop"]) {
        target.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
      }
    });
    const droppedInto = await tb.evaluate(() => ({
      open: !document.querySelector(".cb-composer").hidden,
      file: document.querySelector(".cb-file-name").textContent,
      title: document.querySelector(".cb-composer .cb-input.is-title").value,
    }));
    check(
      "dropping a file anywhere on the board attaches it to a new post-it",
      droppedInto.open && droppedInto.file.includes("끌어온 자료.txt") && droppedInto.title === "끌어온 자료",
      JSON.stringify(droppedInto),
    );
    const cardsBefore = await tb.locator(".cb-card").count();
    await tb.click(".cb-composer .cb-btn.is-primary");
    await tb.waitForFunction((n) => document.querySelectorAll(".cb-card").length > n, cardsBefore, { timeout: 15000 });
    const dragged = await tb.evaluate(() => {
      const card = document.querySelector(".cb-file");
      const data = new DataTransfer();
      card.dispatchEvent(new DragEvent("dragstart", { dataTransfer: data, bubbles: true }));
      return { draggable: card.getAttribute("draggable"), download: data.getData("DownloadURL") };
    });
    check(
      "a posted file can be dragged out to save, under its own name",
      dragged.draggable === "true" && /^text\/plain:끌어온 자료\.txt:http.+\?download=1$/.test(dragged.download),
      JSON.stringify(dragged),
    );
    const [opened] = await Promise.all([
      // (The name itself is checked through the response header further down;
      // the test browser does not decode filename*= for suggestedFilename.)
      tb.waitForEvent("download", { timeout: 10000 }).then((d) => d.url(), () => null),
      tb.click(".cb-file .cb-link-host"),
    ]);
    check("clicking a posted file opens it", /\/files\/[A-Za-z0-9_-]+\?download=1$/.test(opened ?? ""), String(opened));

    // A student opens the link on another device.
    const studentB = await profile("board-student");
    const sb = await studentB.open(`${BASE}/#board=${slug}`);
    await sb.waitForSelector(".class-board .cb-card", { timeout: 15000 });
    const studentCanvas = await sb.evaluate(() => ({ name: window.axdraw.currentBoardName(), slug: window.axdraw.classBoardSlug() }));
    check(
      "opening a board link shows the board, on a canvas of its own paired with it",
      studentCanvas.slug === slug && studentCanvas.name === "행안부 블루과정",
      JSON.stringify(studentCanvas),
    );
    await post(sb, { title: "제 과제", file: { name: "과제 보고서.hwpx", mimeType: "application/hwp+zip", buffer: Buffer.from("PK hwpx body") } });
    const download = await sb.locator(".cb-card .cb-file a", { hasText: /받기|Download/ }).first().getAttribute("href");
    const fileResponse = await fetch(new URL(download, BASE));
    check(
      "an uploaded file downloads with its original Korean name",
      fileResponse.ok &&
        (await fileResponse.text()) === "PK hwpx body" &&
        fileResponse.headers.get("content-disposition") === `attachment; filename*=UTF-8''${encodeURIComponent("과제 보고서.hwpx")}`,
      fileResponse.headers.get("content-disposition") ?? String(fileResponse.status),
    );

    // An uploaded page must never run under the site's origin.
    const evil = await sb.evaluate(async (slug) => {
      const up = await fetch(`/api/boards/${slug}/files`, {
        method: "POST",
        headers: { "content-type": "text/html", "x-file-name": "page.html" },
        body: "<script>alert(1)</script>",
      }).then((r) => r.json());
      const served = await fetch(`/api/boards/${slug}/files/${up.file.id}`);
      return {
        type: served.headers.get("content-type"),
        disposition: served.headers.get("content-disposition"),
        nosniff: served.headers.get("x-content-type-options"),
        csp: served.headers.get("content-security-policy"),
      };
    }, slug);
    check(
      "an uploaded HTML file is served as an inert download",
      evil.type === "application/octet-stream" && evil.disposition.startsWith("attachment") && evil.nosniff === "nosniff" && /sandbox/.test(evil.csp ?? ""),
      JSON.stringify(evil),
    );

    // Permissions: the student cannot remove the teacher's post or change the board.
    const denied = await sb.evaluate(async (slug) => {
      const board = await fetch(`/api/boards/${slug}`).then((r) => r.json());
      const teacherPost = board.posts.find((p) => p.title === "1교시 안내");
      const del = await fetch(`/api/boards/${slug}/posts/${teacherPost.id}`, { method: "DELETE" });
      const patch = await fetch(`/api/boards/${slug}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sections: ["해킹"] }),
      });
      return { del: del.status, patch: patch.status, isOwner: board.isOwner };
    }, slug);
    check(
      "a student cannot remove someone else's post or change the board",
      denied.del === 403 && denied.patch === 403 && denied.isOwner === false,
      JSON.stringify(denied),
    );
    check("a student sees no remove button on others' posts, but has one on their own", await sb.evaluate(() => {
      const cards = [...document.querySelectorAll(".cb-card")];
      const own = cards.find((c) => c.textContent.includes("제 과제"));
      const other = cards.find((c) => c.textContent.includes("1교시 안내"));
      const hasRemove = (card) => [...card.querySelectorAll(".cb-act")].some((b) => b.textContent === "🗑");
      return hasRemove(own) && !hasRemove(other);
    }));

    // The teacher adds a category in one click, sees the student's post, and can remove it.
    await tb.evaluate(() => { window.prompt = () => "3교시 실습"; });
    await tb.click(".cb-pill.is-add");
    await tb.waitForFunction(() => [...document.querySelectorAll(".cb-pill")].some((p) => p.textContent.startsWith("3교시 실습")), null, { timeout: 10000 });
    check("the board's owner adds a category in one click", true);

    // ...and renames or removes one, with its posts following.
    await tb.click(".cb-pill >> text=/^1교시 /");
    await tb.evaluate(() => { window.prompt = () => "오전 수업"; });
    await tb.click("[data-cat-rename]");
    await tb.waitForFunction(() => [...document.querySelectorAll(".cb-pill")].some((p) => p.textContent.startsWith("오전 수업")), null, { timeout: 10000 });
    const renamed = await tb.evaluate(async (slug) => {
      const board = await fetch(`/api/boards/${slug}`).then((r) => r.json());
      return { sections: board.board.sections, post: board.posts.find((p) => p.title === "1교시 안내").section };
    }, slug);
    check(
      "the owner renames a category and its posts follow",
      renamed.sections.includes("오전 수업") && !renamed.sections.includes("1교시") && renamed.post === "오전 수업",
      JSON.stringify(renamed),
    );
    await tb.click("[data-cat-remove]");
    await tb.click(".modal .primary-btn");
    await tb.waitForFunction(() => ![...document.querySelectorAll(".cb-pill")].some((p) => p.textContent.startsWith("오전 수업")), null, { timeout: 10000 });
    const afterRemove = await tb.evaluate(async (slug) => {
      const board = await fetch(`/api/boards/${slug}`).then((r) => r.json());
      return { sections: board.board.sections, post: board.posts.find((p) => p.title === "1교시 안내").section };
    }, slug);
    check(
      "the owner removes a category and its posts move to another",
      !afterRemove.sections.includes("오전 수업") && afterRemove.sections.includes(afterRemove.post),
      JSON.stringify(afterRemove),
    );
    const studentRename = await sb.evaluate(async (slug) =>
      (await fetch(`/api/boards/${slug}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ remove: "2교시" }) })).status,
    slug);
    check("a student cannot rename or remove categories", studentRename === 403 && !(await sb.locator("[data-cat-rename]").count()), String(studentRename));
    await tb.evaluate(() => window.dispatchEvent(new Event("focus")));
    const studentPostId = await tb.evaluate(async (slug) => {
      const board = await fetch(`/api/boards/${slug}`).then((r) => r.json());
      return board.posts.find((p) => p.title === "제 과제").id;
    }, slug);
    const removed = await tb.evaluate(async ({ slug, id }) => {
      const key = JSON.parse(localStorage.getItem("axdraw:class-boards")).find((b) => b.slug === slug).ownerKey;
      return (await fetch(`/api/boards/${slug}/posts/${id}`, { method: "DELETE", headers: { "x-board-key": encodeURIComponent(key) } })).status;
    }, { slug, id: studentPostId });
    check("the board's owner can remove any post", removed === 200, String(removed));

    // Instructor mode is the password, on any device — and nothing else.
    await sb.click(".cb-instructor");
    await sb.fill(".cb-pass-input", "틀린비번");
    await sb.click(".cb-pass-go");
    await sb.waitForTimeout(1500);
    check(
      "a wrong instructor password opens nothing",
      !(await sb.locator(".cb-instructor.is-active").count()) && !(await sb.locator(".cb-pill.is-add").count()),
    );
    const takeover = await sb.evaluate(async (slug) =>
      (await fetch(`/api/boards/${slug}/admin`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "내가강사" }) })).status,
    slug);
    check("a student cannot replace the instructor password", takeover === 403, String(takeover));
    await sb.click(".cb-instructor");
    await sb.fill(".cb-pass-input", "강사비번-2026");
    await sb.click(".cb-pass-go");
    await sb.waitForSelector(".cb-instructor.is-active", { timeout: 10000 });
    check("the right password switches instructor mode on, on another device", (await sb.locator(".cb-pill.is-add").count()) === 1);
    await sb.click(".cb-instructor");
    await sb.waitForFunction(() => !document.querySelector(".cb-instructor.is-active"), null, { timeout: 10000 });
    check("switching instructor mode off shows the student view", !(await sb.locator(".cb-pill.is-add").count()));

    // A locked board takes no new posts from students.
    await tb.click(".cb-btn >> text=/잠그기|Lock/");
    await tb.waitForSelector(".cb-badge >> text=/잠김|Locked/", { timeout: 10000 });
    const lockedPost = await sb.evaluate(async (slug) =>
      (await fetch(`/api/boards/${slug}/posts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "늦은 글" }) })).status,
    slug);
    check("a locked board refuses students' posts", lockedPost === 403, String(lockedPost));

    // The pairing travels with the canvas to the teacher's other devices.
    const paired = await tb.evaluate(() => {
      const app = window.axdraw;
      return JSON.parse(JSON.stringify(app.listBoards().find((b) => b.id === app.currentBoardId())));
    });
    check("the canvas remembers its board", paired.classBoard === slug, JSON.stringify(paired));
    // The board is a window over the canvas, not a page of its own.
    const windowed = await tb.evaluate(() => {
      const board = document.querySelector(".class-board").getBoundingClientRect();
      return { left: board.left, top: board.top, right: innerWidth - board.right, bottom: innerHeight - board.bottom, canvas: Boolean(document.querySelector(".ax-canvas--static")) };
    });
    check(
      "the board opens as a window with the canvas still visible around it",
      windowed.left >= 100 && windowed.top >= 50 && windowed.right >= 100 && windowed.bottom >= 50 && windowed.canvas,
      JSON.stringify(windowed),
    );
    await tb.keyboard.press("Escape");
    check("Escape closes the board window", !(await tb.locator(".class-board").count()));
    await tb.click(".board-btn");
    await tb.waitForSelector(".class-board .cb-title");
    await tb.mouse.click(8, 400);
    check("a click outside the board window closes it", !(await tb.locator(".class-board").count()));
    await tb.click(".board-btn");
    await tb.waitForSelector(".class-board .cb-title");
    await tb.click(".cb-btn >> text=/← 캔버스|← Canvas/");
    check("'← Canvas' goes back to the paired canvas", !(await tb.locator(".class-board").count()) && (await tb.evaluate(() => window.axdraw.classBoardSlug())) === slug);
    // Back on the canvas, the way to the board is large and hard to miss.
    const go = await tb.evaluate(() => {
      const big = document.querySelector(".board-go");
      const box = big.getBoundingClientRect();
      const top = document.querySelector(".board-btn");
      return {
        shown: !big.hidden && box.height >= 44, text: big.textContent,
        corner: innerWidth - box.right < 40 && innerHeight - box.bottom < 100,
        shine: getComputedStyle(big, "::after").animationName, topShine: top.classList.contains("is-paired") ? getComputedStyle(top, "::after").animationName : "",
      };
    });
    check(
      "a canvas with a board shows a large button to it at the bottom right, and both board buttons shine",
      go.shown && go.corner && go.shine === "board-glint" && go.topShine === "board-glint",
      JSON.stringify(go),
    );
    await tb.click(".board-go");
    await tb.waitForSelector(".class-board .cb-title");
    check("the large button opens the class board", true);
    await tb.keyboard.press("Escape");
    await teacherB.context.close();
    await studentB.context.close();
  }

  // Six-digit join codes: a board by its short link, a live room by typing
  // the code in, with a QR alongside and lookups rate-limited.
  if (!LIVE) {
    const host = await (await profile("code-teacher")).open();
    await host.evaluate(() => document.querySelector(".welcome")?.remove());
    await host.click(".board-btn");
    await host.click(".cb-pass-skip");
    await host.waitForSelector(".class-board .cb-title");
    check(
      "making a board without a password makes nobody its instructor",
      !(await host.locator(".cb-instructor.is-active").count()) && !(await host.locator(".cb-pill.is-add").count()),
    );
    // Sharing it asks once more, since anyone could take an unclaimed board.
    await host.click(".cb-code");
    await host.fill(".cb-pass-input", "share-2026");
    await host.click(".cb-pass-go");
    await host.waitForSelector(".join-code");
    check("setting the password while sharing switches instructor mode on", (await host.locator(".cb-instructor.is-active").count()) === 1);
    const boardCode = (await host.getAttribute(".join-code", "aria-label")) ?? "";
    const qrModules = await host.evaluate(() => (document.querySelector(".join-qr svg path")?.getAttribute("d") ?? "").split("M").length - 1);
    const boardSlug = await host.evaluate(() => window.axdraw.classBoardSlug());
    check("a board gets a six-digit code with a QR", /^\d{6}$/.test(boardCode) && qrModules > 100, `${boardCode}, ${qrModules} modules`);
    const kid = await (await profile("code-student")).open(`${BASE}/j/${boardCode}`);
    await kid.waitForSelector(".class-board .cb-title", { timeout: 15000 });
    check(
      "the short link /j/<code> opens the board",
      (await kid.evaluate(() => window.axdraw.classBoardSlug())) === boardSlug,
      await kid.evaluate(() => location.href),
    );
    await host.keyboard.press("Escape");
    await host.click(".cb-btn >> text=/← 캔버스|← Canvas/");

    // A live room by code: the teacher shows it, the student types it in.
    if (!process.env.SKIP_ROOMS) {
      await host.click(".share-btn");
      await host.click(".share-code >> nth=0");
      await host.waitForSelector(".join-code", { timeout: 15000 });
      const roomCode = (await host.getAttribute(".join-code", "aria-label")) ?? "";
      const roomId = await host.evaluate(() => window.axdraw.collab?.id);
      const pupil = await (await profile("code-pupil")).open();
      await pupil.evaluate(() => document.querySelector(".welcome")?.remove());
      await pupil.click('button[title="Menu"]');
      await pupil.click("text=/코드로 입장…|Join with a code…/");
      await pupil.fill(".join-input", `${roomCode.slice(0, 3)} ${roomCode.slice(3)}`);
      await pupil.click(".join-go");
      await pupil.waitForFunction((id) => window.axdraw.collab?.id === id, roomId, { timeout: 15000 }).catch(() => undefined);
      check("typing a room's code joins that live room", (await pupil.evaluate(() => window.axdraw.collab?.id)) === roomId, String(roomId));
      await pupil.context().close();
    }

    const tries = await kid.evaluate(async () => {
      const statuses = [];
      for (let i = 0; i < 24; i++) statuses.push((await fetch("/api/codes/000000")).status);
      return statuses;
    });
    check("an unknown code is refused, and guessing is rate-limited", tries[0] === 404 && tries.at(-1) === 429, tries.join(","));
    await host.context().close();
    await kid.context().close();
  }

  // The board's owner is the account, not one browser: a board made on the
  // laptop is managed from the tablet too, and logging out leaves no keys.
  if (!LIVE) {
    const ownerLaptop = await profile("board-owner-laptop");
    const ol = await ownerLaptop.open();
    await ol.evaluate(() => document.querySelector(".welcome")?.remove());
    await signup(ol, "boardowner@example.com");
    await ol.waitForFunction(() => document.querySelector(".cloud-chip")?.dataset.state === "saved", null, { timeout: 20000 });
    await ol.keyboard.press("Escape");
    await ol.click(".board-btn");
    await ol.fill(".cb-pass-input", "account-2026");
    await ol.click(".cb-pass-go");
    await ol.waitForSelector(".class-board .cb-title");
    const ownedSlug = await ol.evaluate(() => window.axdraw.classBoardSlug());
    await ol.evaluate(() => window.axdraw.cloud.flushRooms());

    const ownerTablet = await profile("board-owner-tablet");
    const ot = await ownerTablet.open();
    await login(ot, "boardowner@example.com");
    await ot.waitForFunction(() => document.querySelector(".cloud-chip")?.dataset.state === "saved", null, { timeout: 20000 });
    await ot.waitForFunction(
      (slug) => (JSON.parse(localStorage.getItem("axdraw:class-boards") || "[]").find((b) => b.slug === slug) ?? {}).ownerKey,
      ownedSlug,
      { timeout: 15000 },
    );
    await ot.evaluate((slug) => { location.hash = `#board=${slug}`; }, ownedSlug);
    await ot.waitForSelector(".class-board .cb-title", { timeout: 15000 });
    const tabletOwner = await ot.evaluate(() => Boolean(document.querySelector(".cb-pill.is-add")));
    check("the instructor password follows the account to its other devices", tabletOwner);

    await ot.evaluate(() => window.axdraw.logout());
    const leftKeys = await ot.evaluate(() => localStorage.getItem("axdraw:class-boards"));
    check("logging out removes the instructor passwords from that computer", leftKeys === null, String(leftKeys));
    await ownerLaptop.context.close();
    await ownerTablet.context.close();
  }

  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (error) {
  if (error !== "done") {
    failed++;
    console.error(error);
  }
} finally {
  await browser?.close();
  try {
    if (server) process.kill(-server.pid);
  } catch {
    // Already gone.
  }
  rmSync(work, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
