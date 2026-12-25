/**
 * Deleting, as people see it: the owner of a live room, guests with the link,
 * someone who was offline, a snapshot link, a delete link from an AI
 * assistant, and an account on two devices. Real browsers, made-up drawings.
 */
import { check, example, section, startSite, summary, toolCaller } from "./harness.mjs";
import { elementsOf, launch, ready, SHOTS } from "./browser-harness.mjs";

const site = await startSite({ port: Number(process.env.PORT ?? 8818) });
const browser = await launch();
const errors = [];
const call = toolCaller(site.mcp, { ip: "198.51.100.50" });
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
/** Longer than a page waits before it saves, reconnects or syncs. */
const SETTLE = 9_000;

const open = async (url = site.origin) => {
  const page = await browser.person(errors, { scale: SHOTS ? 2 : 1, viewport: { width: 1280, height: 860 } });
  page.expectGone = true;
  await page.addInitScript(() => {
    window.__said = [];
    new MutationObserver(() => {
      for (const toast of document.querySelectorAll('[class*="toast"]')) if (toast.textContent && window.__said.at(-1) !== toast.textContent) window.__said.push(toast.textContent);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() => window.axdraw);
  return page;
};
const said = (page, words) => page.waitForFunction((text) => window.__said.some((one) => one.includes(text)), words, { timeout: 12_000 }).then(() => true, () => false);
const drag = async (page, from, to) => {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 6 });
  await page.mouse.up();
};
const closeWindows = (page) => page.evaluate(() => [...document.querySelectorAll(".modal-backdrop")].reverse().forEach((backdrop) => {
  backdrop.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}));
const box = async (page, x = 500, y = 350) => {
  await closeWindows(page);
  await page.keyboard.press("Escape");
  await page.keyboard.press("r");
  await drag(page, [x, y], [x + 150, y + 90]);
};
const copied = async (page, part) => {
  await page.waitForFunction((text) => window.__copied.some((one) => one.includes(text)) || document.querySelector(".join-private"), part, { timeout: 15_000 });
  if (!(await page.evaluate((text) => window.__copied.some((one) => one.includes(text)), part))) await page.click(".join-private");
  await page.waitForFunction((text) => window.__copied.some((one) => one.includes(text)), part, { timeout: 15_000 });
  return page.evaluate((text) => window.__copied.findLast((one) => one.includes(text)), part);
};
const count = async (page) => (await elementsOf(page)).length;
const session = (page) => page.evaluate(() => Boolean(window.axdraw.collab));
const roomLeft = async (id) => {
  const [room, history] = await Promise.all([site.store("keys", { key: `room/${id}` }), site.store("keys", { key: `history/room/${id}/` })]);
  return room.r2.length + room.kv.length + history.r2.length;
};
const shot = async (page, name) => SHOTS && (await pause(400), await page.screenshot({ path: `${SHOTS}/${name}.png` }));

async function liveRoom() {
  section("A live room: only whoever made it can delete it");
  const owner = await open();
  await box(owner);
  await owner.click(".share-btn");
  await owner.click(".share-live-start");
  const link = await copied(owner, "#room=");
  const id = /#room=([A-Za-z0-9]+),/.exec(link)[1];
  const [guest, away] = await Promise.all([open(link), open(link)]);
  await Promise.all([ready(guest), ready(away)]);
  await box(guest, 300, 550);
  await owner.waitForFunction(() => window.axdraw.elements.filter((element) => !element.isDeleted).length === 2, null, { timeout: 10_000 });
  await owner.waitForFunction(async (path) => (await fetch(path)).ok, `/api/rooms/${id}/scene`, { timeout: 15_000, polling: 500 });
  await guest.click(".share-btn");
  check("a guest is not offered the button", (await guest.locator(".share-gather").count()) === 1 && (await guest.locator(".share-delete-room").count()) === 0);
  await closeWindows(guest);

  await away.waitForFunction(() => window.axdraw.elements.filter((element) => !element.isDeleted).length === 2, null, { timeout: 10_000 });
  await away.context().setOffline(true);
  await box(away, 700, 600);

  await closeWindows(owner);
  await owner.click(".share-btn");
  await shot(owner, "delete-room-button");
  await owner.click(".share-delete-room");
  await shot(owner, "delete-room-confirm");
  await owner.locator(".modal-backdrop").last().getByText("취소", { exact: true }).click();
  await pause(500);
  check("cancelling deletes nothing", (await owner.evaluate(async (path) => (await fetch(path)).status, `/api/rooms/${id}/scene`)) === 200 && (await session(owner)));
  await owner.click(".share-delete-room");
  await owner.locator(".confirm-btn").last().click();
  check("the owner is told", await said(owner, "서버에서 삭제했습니다"));
  check("the guest is told", await said(guest, "서버에서 삭제되었습니다"));
  await shot(guest, "delete-room-guest");
  check("nobody is in the room any more", !(await session(owner)) && !(await session(guest)));
  check("both keep the drawing in their own canvas", (await count(owner)) === 2 && (await count(guest)) === 2);

  section("A live room: open pages do not bring it back");
  await Promise.all([box(owner, 350, 200), box(guest, 700, 200)]);
  await away.context().setOffline(false);
  check("someone who was offline is told on return", await said(away, "서버에서 삭제되었습니다"));
  check("and keeps what they drew meanwhile", (await count(away)) === 3 && !(await session(away)));
  await pause(SETTLE);
  await Promise.all([owner, guest, away].map((page) => page.reload({ waitUntil: "load" })));
  await Promise.all([owner, guest, away].map(ready));
  await box(guest, 300, 300);
  await pause(SETTLE);
  check("after more drawing, waiting and reloading, nothing is stored", (await roomLeft(id)) === 0, await roomLeft(id));
  check("their canvases are still theirs", (await count(owner)) === 3 && (await count(guest)) === 4 && (await count(away)) === 3);
  check("none of them goes back to the room", !(await session(owner)) && !(await session(guest)) && !(await session(away)));
  const late = await open(link);
  check("a newcomer with the link is told, and no new room starts", (await said(late, "이 방을 삭제했습니다")) && !(await session(late)) && (await roomLeft(id)) === 0, await late.evaluate(() => window.__said));
  const drawn = await call("axdraw_draw_live", { room_url: link, elements: [{ type: "rectangle", x: 0, y: 0, width: 100, height: 60 }] });
  check("nor can an AI assistant draw it back", drawn.text.includes("NOT_FOUND") && (await roomLeft(id)) === 0, drawn.text);
}

async function snapshot() {
  section("A snapshot link");
  const page = await open();
  await box(page);
  await page.click(".share-btn");
  await page.locator(".share-option").last().locator("button").first().click();
  const link = await copied(page, "#share=");
  const id = /#share=([A-Za-z0-9]+),/.exec(link)[1];
  await page.locator(".share-made summary").click();
  await shot(page, "delete-snapshot-list");
  check("it is listed for whoever made it", (await page.locator(".share-delete").count()) === 1);
  const reader = await open(link);
  await ready(reader);
  check("someone else's list stays empty", await reader.evaluate(() => !localStorage.getItem("axdraw:shares")));
  await page.click(".share-delete");
  await page.locator(".confirm-btn").last().click();
  check("deleted", await said(page, "서버에서 삭제했습니다"));
  check("and off the list", (await page.locator(".share-delete").count()) === 0);
  check("nothing is stored", (await site.store("keys", { key: `share/${id}` })).r2.length === 0);
  const late = await open(link);
  await pause(1500);
  check("the link opens nothing", (await count(late)) === 0);
  await reader.reload({ waitUntil: "load" });
  await ready(reader);
  check("a copy someone opened before is still theirs", (await count(reader)) === 1);
}

async function assistant() {
  section("A drawing made by an AI assistant");
  for (const type of ["copy", "live"]) {
    const made = await call("axdraw_create_drawing", { ...example("flowchart-refund"), link_type: type });
    const link = new RegExp(`${site.origin}/#delete=\\S+`).exec(made.text)?.[0];
    check(`${type}: the answer carries a private delete link`, Boolean(link), made.text);
    check(`${type}: it is not in the structured result, whose shape was approved`, !JSON.stringify(made.data).includes("delete"));
    const path = type === "copy" ? `/api/scenes/${/#share=(\w+)/.exec(made.data.url)[1]}` : `/api/rooms/${/#room=(\w+)/.exec(made.data.url)[1]}/scene`;
    const status = async () => (await fetch(site.origin + path)).status;
    const page = await open(link);
    await page.waitForSelector(".confirm-btn");
    if (type === "copy") await shot(page, "delete-link-confirm");
    check(`${type}: opening it only asks`, (await status()) === 200);
    check(`${type}: the key is gone from the address`, !(await page.evaluate(() => location.href)).includes("delete"));
    await page.locator(".confirm-btn").click();
    check(`${type}: confirming deletes`, (await said(page, "서버에서 삭제했습니다")) && [404, 410].includes(await status()), await page.evaluate(() => window.__said));
  }
  const made = await call("axdraw_create_drawing", example("flowchart-refund"));
  const id = /#share=(\w+)/.exec(made.data.url)[1];
  const page = await open(`${site.origin}/#delete=share,${id},${"A".repeat(43)}`);
  await page.locator(".confirm-btn").click();
  check("a made-up key is refused and says so", (await said(page, "삭제 링크가 아닙니다")) && (await fetch(`${site.origin}/api/scenes/${id}`)).ok);
  const copy = await call("axdraw_copy_drawing", { url: made.data.url, updates: [{ id: made.data.objects[0].id, text: "바꾼 사본" }] });
  check("a copy has a delete link of its own", /#delete=share,/.test(copy.text) && !copy.text.includes(`#delete=share,${id}`));
}

async function account() {
  section("An account on two devices");
  const PASSWORD = "synthetic-pass-1";
  const saved = (page) => page.waitForFunction(() => window.axdraw.cloud.status === "saved" && !window.axdraw.cloud.pushing?.size, null, { timeout: 20_000 }).catch(async (error) => {
    throw new Error(`${await page.evaluate(() => JSON.stringify({ status: window.axdraw.cloud.status, error: window.axdraw.cloud.lastError, pushing: [...(window.axdraw.cloud.pushing ?? [])], shown: document.querySelector(".cloud-error")?.textContent }))} ${error.message}`);
  });
  // The window puts the cursor in the e-mail box a moment after opening; typing
  // sooner than that, as only a test can, lands in the wrong box.
  const formReady = (page) => page.waitForFunction(() => document.activeElement?.classList.contains("cloud-email"));
  const laptop = await open();
  await box(laptop);
  await laptop.click(".cloud-chip");
  await formReady(laptop);
  await laptop.click(".cloud-swap");
  await formReady(laptop);
  await laptop.fill(".cloud-email", "synthetic@example.com");
  await laptop.fill(".cloud-password", PASSWORD);
  await laptop.fill(".cloud-password-confirm", PASSWORD);
  for (const consent of await laptop.locator(".modal input[type=checkbox], [class*=cloud] input[type=checkbox]").all()) if (!(await consent.isChecked())) await consent.check();
  await laptop.click(".cloud-submit");
  await saved(laptop);
  await closeWindows(laptop);
  const doomed = await laptop.evaluate(() => localStorage.getItem("axdraw:board-current") ?? JSON.parse(localStorage.getItem("axdraw:boards"))[0].id);
  await laptop.click(".share-btn");
  await laptop.locator(".share-option").last().locator("button").first().click();
  await copied(laptop, "#share=");
  await laptop.evaluate(() => window.axdraw.cloud.flushRooms());

  const phone = await open();
  await phone.click(".cloud-chip");
  await formReady(phone);
  await phone.fill(".cloud-email", "synthetic@example.com");
  await phone.fill(".cloud-password", PASSWORD);
  await phone.click(".cloud-submit");
  await phone.waitForFunction((id) => JSON.parse(localStorage.getItem("axdraw:boards")).some((board) => board.id === id), doomed, { timeout: 20_000 });
  await phone.evaluate((id) => window.axdraw.openBoard(id), doomed);
  await ready(phone);
  await saved(phone);
  check("snapshot links can be deleted from any device of the account", await phone.waitForFunction(() => JSON.parse(localStorage.getItem("axdraw:shares") ?? "[]").some((share) => share.owner), null, { timeout: 15_000 }).then(() => true, () => false));

  await laptop.evaluate(() => window.axdraw.newBoard());
  await laptop.evaluate((id) => window.axdraw.deleteBoard(id), doomed);
  const stored = async () => (await site.store("sql", { sql: `SELECT id FROM canvases WHERE id = '${doomed}'` })).length;
  for (let i = 0; i < 40 && (await stored()); i++) await pause(250);
  check("deleted from the account", (await stored()) === 0);
  await box(phone, 700, 500);
  await pause(SETTLE);
  await phone.reload({ waitUntil: "load" });
  await ready(phone);
  await pause(SETTLE);
  check("the other device does not upload it again", (await stored()) === 0 && (await site.store("keys", { key: "canvas/" })).r2.every((name) => !name.endsWith(doomed)));
  check("what it holds is kept there, and marked", (await count(phone)) === 2 && (await phone.textContent(".cloud-chip")).includes("이 브라우저에만"), await phone.textContent(".cloud-chip"));
  await shot(phone, "delete-account-other-device");
}

try {
  const parts = { room: liveRoom, snapshot, assistant, account };
  const wanted = Object.entries(parts).filter(([name]) => !process.argv[2] || name === process.argv[2]);
  const results = await Promise.allSettled(wanted.map(([, part]) => part()));
  for (const result of results) if (result.status === "rejected") check("finished without breaking off", false, String(result.reason?.stack ?? result.reason).slice(0, 900));
  section("Nothing private in the logs, nothing broken on the pages");
  check("no owner keys or links in the server log", !/#delete=|#room=|#share=|x-owner-key/.test(site.logs()));
  check("no script errors", errors.length === 0, errors.slice(0, 5));
} finally {
  await browser.close();
  await site.stop();
}
process.exit(summary() ? 0 : 1);
