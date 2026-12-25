/** A real Chromium looking at the local site. */
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

export const SHOTS = process.env.SHOTS ?? null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const fonts = new Map();
export async function launch() {
  const browser = await chromium.launch({ ...(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {}), args: ["--no-sandbox"] });
  return {
    close: () => browser.close(),
    /** A person with their own browser profile. */
    async person(errors, { scale = 1, viewport = { width: 1500, height: 940 } } = {}) {
      const context = await browser.newContext({ viewport, deviceScaleFactor: scale, locale: "ko-KR" });
      await context.route(/googletagmanager|google-analytics/, (route) => route.abort());
      // Fonts are fetched here, so they load where the browser itself has no way out.
      await context.route(/fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr/, async (route) => {
        const url = route.request().url();
        if (!fonts.has(url)) {
          const agent = { "user-agent": route.request().headers()["user-agent"] };
          fonts.set(url, fetch(url, { headers: agent }).then(async (r) => ({ status: r.status, contentType: r.headers.get("content-type") ?? "", body: Buffer.from(await r.arrayBuffer()) })).catch(() => null));
        }
        const font = await fonts.get(url);
        await (font ? route.fulfill({ ...font, headers: { "access-control-allow-origin": "*" } }) : route.abort()).catch(() => {});
      });
      await context.addInitScript(() => {
        window.__copied = [];
        Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => void window.__copied.push(text), readText: async () => "" } });
      });
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        const url = message.location()?.url ?? "";
        if (message.type() !== "error" || /fonts\.|jsdelivr|googletagmanager|favicon/.test(url)) return;
        // Not there yet, by design: a new room, and cloud storage in a test site.
        if (/\/api\/(rooms\/[A-Za-z0-9]+\/scene|cloud|account)/.test(url)) return;
        // A deleted room refuses the connection; that is what the test wants.
        if (page.expectGone && /\/api\/(rooms|scenes)\//.test(`${url} ${message.text()}`)) return;
        errors.push(`${message.text()} ${new URL(url || "http://x").pathname}`);
      });
      return page;
    },
  };
}

export const ready = (page) => page.waitForFunction(() => window.axdraw?.elements.some((element) => !element.isDeleted), null, { timeout: 15_000 });
export const elementsOf = (page) => page.evaluate(() => window.axdraw.elements.filter((element) => !element.isDeleted).map((element) => JSON.parse(JSON.stringify(element))));

export async function shoot(page, name) {
  if (!SHOTS) return;
  await page.keyboard.press("Escape");
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.axdraw.zoomToFit();
  });
  await page.waitForTimeout(700);
  await page.evaluate(() => window.axdraw.zoomToFit());
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}
