/**
 * The MCP Worker over real HTTP, next to the site's real Worker, both under
 * `wrangler dev`; then the stdio server against the same site.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { check, example, openLink, ROOT, section, startSite, summary, toolCaller } from "./harness.mjs";

const approved = JSON.parse(readFileSync(new URL("approved-tools.json", import.meta.url), "utf8"));
const definitions = (tools) => JSON.parse(JSON.stringify([...tools].sort((a, b) => a.name.localeCompare(b.name))));
const site = await startSite({ port: 8812 });
const roomOf = (url) => /#room=([A-Za-z0-9]+),([A-Za-z0-9_-]+)$/.exec(url).slice(1);
const alive = (scene) => scene.elements.filter((element) => !element.isDeleted);
const TOOLS = ["axdraw_create_drawing", "axdraw_draw_live", "axdraw_read_drawing", "axdraw_copy_drawing", "axdraw_update_live", "axdraw_delete_live"];
const box = (x, y, more = {}) => ({ type: "rectangle", x, y, width: 160, height: 80, ...more });

try {
  section("Official SDK client, 2026-07-28 and 2025-era");
  for (const mode of ["auto", "legacy"]) {
    const client = new Client({ name: "test", version: "1" }, { versionNegotiation: { mode } });
    await client.connect(new StreamableHTTPClientTransport(new URL(site.mcp), { requestInit: { headers: { "x-test-ip": "198.51.100.1" } } }));
    const { tools } = await client.listTools();
    // What OpenAI reviewed and published. A difference here means a new review:
    // change the file only together with a submission.
    check(`${mode}: tools and instructions are exactly the approved 2.0.1`, isDeepStrictEqual(definitions(tools), definitions(approved.tools)) && client.getInstructions() === approved.instructions);
    check(`${mode}: tools/list has the six tools`, tools.map((tool) => tool.name).sort().join() === [...TOOLS].sort().join());
    check(`${mode}: every hint is an explicit boolean`, tools.every((tool) => ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"].every((hint) => typeof tool.annotations[hint] === "boolean")));
    const result = await client.callTool({ name: "axdraw_create_drawing", arguments: example("flowchart-refund") });
    check(`${mode}: create returns a link, ids and status`, result.structuredContent.status === "created" && result.content[0].text === result.structuredContent.url && result.structuredContent.objects.length === 22);
    const bad = await client.callTool({ name: "axdraw_create_drawing", arguments: { elements: [box(1e9, 0)] } });
    check(`${mode}: bad coordinates come back as a tool error`, bad.isError === true, bad);
    await client.close();
  }

  section("Raw HTTP");
  const post = (body, headers = {}) =>
    fetch(site.mcp, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-test-ip": "198.51.100.2", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "1" } } };
  let response = await post(init);
  let text = await response.text();
  check("initialize answers with the asked version and instructions", response.status === 200 && text.includes('"protocolVersion":"2025-06-18"') && text.includes('"instructions"'), text.slice(0, 200));
  check("no session is created", response.headers.get("mcp-session-id") === null);
  check("notifications are accepted with 202", (await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status === 202);
  check("GET is refused with 405", (await fetch(site.mcp)).status === 405);
  check("DELETE is refused with 405", (await fetch(site.mcp, { method: "DELETE" })).status === 405);
  response = await post("{not json");
  check("broken JSON is a 400 parse error", response.status === 400 && (await response.json()).error.code === -32700);
  response = await post([init, init]);
  check("batches are refused", response.status === 400);
  response = await post({ ...init, params: { ...init.params, pad: "x".repeat(600_000) } });
  check("a body over 512 KB is refused with 413", response.status === 413);
  response = await post({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "axdraw_drop_everything", arguments: {} } });
  text = await response.text();
  check("an unknown tool is an error", text.includes("-32602") || text.includes('"isError":true'), text);
  response = await post(init, { origin: "https://evil.example" });
  check("a foreign website is refused with 403", response.status === 403);
  response = await post(init, { origin: "https://chatgpt.com" });
  check("ChatGPT's website is allowed", response.status === 200 && response.headers.get("access-control-allow-origin") === "https://chatgpt.com");
  await response.text();
  response = await fetch(site.mcp, { method: "OPTIONS", headers: { origin: "https://claude.ai", "access-control-request-method": "POST" } });
  check("preflight works for an allowed website", response.status === 204);
  for (const path of ["/privacy", "/terms", "/support", "/mcp-home"]) {
    response = await fetch(site.origin + path);
    text = await response.text();
    check(`${path} is served as a marked draft`, response.status === 200 && text.includes("초안") && text.includes("noindex"));
  }
  response = await fetch(`${site.origin}/.well-known/openai-apps-challenge`);
  check("no challenge token is made up", response.status === 404);

  const call = toolCaller(site.mcp, { ip: "198.51.100.3" });
  section("Too many requests");
  {
    const flood = await Promise.all(Array.from({ length: 45 }, () => call("axdraw_create_drawing", {}, { ip: "198.51.100.200" })));
    const refused = flood.filter((out) => out.status === 429);
    check("exactly 30 drawings a minute get through, the rest are refused with 429", refused.length === 15, refused.length);
    check("with Retry-After and a readable error", refused[0]?.headers.get("retry-after") === "60" && refused[0]?.error.message.startsWith("RATE_LIMITED"));
    check("someone else is not affected", (await call("axdraw_create_drawing", {}, { ip: "198.51.100.201" })).status === 200);
    const shared = await Promise.all(Array.from({ length: 40 }, (_, i) => call("axdraw_create_drawing", {}, { ip: "104.210.139.193", subject: `user-${i}` })));
    check("different ChatGPT users share an address without blocking each other", shared.every((out) => out.status === 200));
    const one = await Promise.all(Array.from({ length: 45 }, () => call("axdraw_create_drawing", {}, { ip: "104.210.139.193", subject: "greedy" })));
    check("but one ChatGPT user cannot flood", one.filter((out) => out.status === 429).length === 15, one.length);
    const crowd = [];
    for (let i = 0; i < 13; i++) crowd.push(...(await Promise.all(Array.from({ length: 50 }, () => call("axdraw_create_drawing", {}, { ip: "160.79.104.9" })))));
    check("callers nobody can tell apart draw at most 600 times a minute together", crowd.filter((out) => out.status === 429).length === 50, crowd.filter((out) => out.status === 429).length);
  }

  section("stdio, as registered today");
  const child = spawn("node", [`${ROOT}/mcp/index.js`], { env: { ...process.env, AXDRAW_ORIGIN: site.origin }, stdio: ["pipe", "pipe", "pipe"] });
  const waiting = new Map();
  let buffer = "";
  let stderr = "";
  child.stderr.on("data", (data) => (stderr += data));
  child.stdout.on("data", (data) => {
    buffer += data;
    let cut;
    while ((cut = buffer.indexOf("\n")) >= 0) {
      const message = JSON.parse(buffer.slice(0, cut));
      buffer = buffer.slice(cut + 1);
      waiting.get(message.id)?.(message);
    }
  });
  let next = 0;
  const ask = (method, params) =>
    new Promise((done, fail) => {
      waiting.set(++next, done);
      setTimeout(() => fail(new Error(`${method} timed out: ${stderr}`)), 15_000).unref();
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: next, method, params })}\n`);
    });
  const live = (await call("axdraw_create_drawing", { elements: [box(0, 0, { label: "기준" })], link_type: "live" })).data.url;
  const [roomId, roomKey] = roomOf(live);
  const hello = await ask("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "old", version: "1" } });
  check("initialize with 2024-11-05", hello.result.protocolVersion === "2024-11-05");
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  check("ping", JSON.stringify((await ask("ping", {})).result) === "{}");
  check("tools/list keeps both old names", ["axdraw_create_drawing", "axdraw_draw_live"].every((name, i) => TOOLS[i] === name) && (await ask("tools/list", {})).result.tools.length === 6);
  let out = await ask("tools/call", { name: "axdraw_create_drawing", arguments: { elements: [box(0, 0, { label: "로컬" })] } });
  check("create over stdio opens", alive(await openLink(site.origin, out.result.content[0].text)).some((e) => e.text === "로컬"));
  out = await ask("tools/call", { name: "axdraw_draw_live", arguments: { room_url: live, elements: [box(2000, 0, { label: "로컬에서" })] } });
  check("draw_live over stdio is saved in the room", alive(await openLink(site.origin, live)).some((e) => e.text === "로컬에서"), out);
  out = await ask("tools/call", { name: "axdraw_draw_live", arguments: { room_url: `https://evil.example/#room=${roomId},${roomKey}`, elements: [box(0, 0)] } });
  check("and refuses other sites", out.result.isError && out.result.content[0].text.startsWith("LINK_NOT_ALLOWED"));
  child.stdin.end();
  const code = await new Promise((done) => child.on("exit", done));
  check("it ends when the client goes away", code === 0, code);
} catch (error) {
  check("ran to the end", false, error.stack);
} finally {
  await site.stop();
}
process.exit(summary() ? 0 : 1);
