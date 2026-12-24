/**
 * The submission package against OpenAI's published limits
 * (https://developers.openai.com/plugins/deploy/submission) and against the
 * tools that really exist.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const at = (path) => new URL(`../../plugin/${path}`, import.meta.url);
const manifest = JSON.parse(readFileSync(at("plugin.json"), "utf8"));
const { interface: listing, review, publication } = manifest.extensions["com.openai"];
const tools = [...readFileSync(new URL("../../src/server.ts", import.meta.url), "utf8").matchAll(/registerTool\(\s*"([a-z_]+)"/g)].map((match) => match[1]);

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

test("listing texts are within the limits", () => {
  const most = { displayName: 30, shortDescription: 30, longDescription: 4000, developerName: 80 };
  for (const [field, limit] of Object.entries(most)) assert.ok(listing[field].trim() && listing[field].length <= limit, `${field}: ${listing[field].length}`);
  assert.ok(manifest.description.length <= 4000 && manifest.keywords.length <= 25);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.ok(listing.capabilities.length <= 20 && listing.capabilities.every((text) => text.length <= 120));
  assert.ok(new Set(listing.defaultPrompt).size <= 3 && listing.defaultPrompt.every((text) => text.length <= 128 && !text.includes("@")));
  for (const { subtitle, description } of Object.values(publication.translations)) assert.ok(subtitle.length <= 30 && description.length <= 4000 && !/\t/.test(description));
});

test("links, icons and colours are acceptable", () => {
  const host = new URL(JSON.parse(readFileSync(at("mcp.json"), "utf8")).mcpServers.axdraw.url).host;
  for (const field of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"]) {
    const url = new URL(listing[field]);
    assert.ok(url.protocol === "https:" && url.host === host, field);
  }
  for (const field of ["logo", "composerIcon"]) {
    assert.ok(listing[field].startsWith("./") && existsSync(at(listing[field])), field);
    const png = readFileSync(at(listing[field]));
    assert.ok(png.readUInt32BE(16) === png.readUInt32BE(20) && png.readUInt32BE(16) >= 48, `${field} has to be square`);
  }
  assert.ok(contrast(listing.brandColor, "#FFFFFF") >= 2 && contrast(listing.brandColorDark, "#212121") >= 2);
});

test("five positive and three negative cases, naming tools that exist", () => {
  const { positive, negative } = review.test_cases;
  assert.equal(positive.length, 5);
  assert.equal(negative.length, 3);
  for (const item of positive) {
    assert.ok(item.description && item.prompt && item.expected_behavior);
    for (const name of item.tools_triggered.split(", ")) assert.ok(tools.includes(name), name);
  }
  for (const item of negative) assert.ok(item.description && item.prompt);
  const covered = new Set(positive.flatMap((item) => item.tools_triggered.split(", ")));
  assert.deepEqual(tools.filter((name) => !covered.has(name)), [], "every tool should be shown at least once");
});
