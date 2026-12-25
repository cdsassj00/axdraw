/**
 * A whole AXDraw on this machine: the site's real Worker and the MCP Worker,
 * bound together as in production, with empty storage that is thrown away.
 * Nothing here ever reaches axdraw.org.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, openSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "../..");
const WRANGLER = (process.env.WRANGLER ?? "npx --yes wrangler@4").split(" ");

let failed = 0;
let passed = 0;
export function check(name, ok, extra = "") {
  ok ? passed++ : failed++;
  console.log(`${ok ? "  ok  " : "FAIL  "}${name}${extra !== "" && !ok ? ` :: ${typeof extra === "string" ? extra : JSON.stringify(extra)}` : ""}`);
  return ok;
}
export function section(name) {
  console.log(`\n${name}`);
}
export function summary() {
  console.log(`\n${passed} passed, ${failed} failed`);
  return failed === 0;
}

export async function startSite({ port = 8811, vars = {}, siteVars = {} } = {}) {
  const work = mkdtempSync(join(tmpdir(), "axdraw-mcp-"));
  const origin = `http://localhost:${port}`;
  const write = (name, text) => (writeFileSync(join(work, name), text), join(work, name));
  write(
    "front.js",
    `// Stands in for DNS: one port, two Workers. A test may choose its address.
// /__store looks straight into the storage, past every rule under test.
const MCP = ["/mcp", "/privacy", "/terms", "/support", "/mcp-home", "/.well-known/openai-apps-challenge"];
const store = async (env, { op, key, keys = [key], value, meta, sql }) => {
  if (op === "sql") return Response.json((await env.DB.prepare(sql).all()).results);
  if (op === "keys") {
    const [r2, kv] = await Promise.all([env.R2.list({ prefix: key }), env.KV.list({ prefix: key })]);
    return Response.json({ r2: r2.objects.map((o) => o.key), kv: kv.keys.map((k) => k.name) });
  }
  if (op === "r2") for (let i = 0; i < keys.length; i += 50) await Promise.all(keys.slice(i, i + 50).map((one) => env.R2.put(one, value, meta ? { customMetadata: meta } : undefined)));
  if (op === "kv") await env.KV.put(key, value);
  return Response.json({ ok: true });
};
export default { async fetch(request, env) {
  const url = new URL(request.url);
  if (url.pathname === "/__whose") return new Response(${JSON.stringify(work)});
  if (url.pathname === "/__store") return store(env, await request.json());
  if (!MCP.includes(url.pathname)) return env.SITE.fetch(request);
  if (url.pathname === "/mcp-home") url.pathname = "/";
  const headers = new Headers(request.headers);
  headers.set("cf-connecting-ip", request.headers.get("x-test-ip") ?? "203.0.113.1");
  return env.MCP.fetch(new Request(url, { method: request.method, headers, body: request.body, redirect: "manual" }));
} };`,
  );
  const front = write(
    "front.toml",
    `name = "front"\nmain = "front.js"\ncompatibility_date = "2026-08-01"\n[[services]]\nbinding = "SITE"\nservice = "axdraw"\n[[services]]\nbinding = "MCP"\nservice = "axdraw-mcp"\n[[kv_namespaces]]\nbinding = "KV"\nid = "test"\n[[r2_buckets]]\nbinding = "R2"\nbucket_name = "axdraw-rooms"\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "axdraw-db"\ndatabase_id = "00000000-0000-0000-0000-000000000000"\n`,
  );
  // The real configurations, with only paths and storage names replaced.
  const site = write(
    "site.toml",
    readFileSync(join(ROOT, "wrangler.toml"), "utf8")
      .replace('"worker/index.js"', JSON.stringify(join(ROOT, "worker/index.js")))
      .replace('"./dist"', JSON.stringify(join(ROOT, "dist")))
      .replace(/^id = ".*"$/m, 'id = "test"')
      .replace(/^database_id = ".*"$/m, 'database_id = "00000000-0000-0000-0000-000000000000"') +
      `\n[vars]\n${Object.entries(siteVars).map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join("\n")}\n`,
  );
  const mcp = write(
    "mcp.toml",
    readFileSync(join(ROOT, "mcp/wrangler.toml"), "utf8")
      .replace('"src/worker.ts"', JSON.stringify(join(ROOT, "mcp/src/worker.ts")))
      .replace(/^SITE_ORIGIN = .*$/m, `SITE_ORIGIN = "${origin}"\n${Object.entries(vars).map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join("\n")}`),
  );
  const log = join(work, "wrangler.log");
  const out = openSync(log, "w");
  const child = spawn(
    WRANGLER[0],
    [...WRANGLER.slice(1), "dev", "-c", front, "-c", site, "-c", mcp, "--port", String(port), "--inspector-port", String(port + 1000), "--persist-to", join(work, "state")],
    { cwd: work, stdio: ["ignore", out, out], detached: true, env: { ...process.env, WRANGLER_REGISTRY_PATH: join(work, "registry"), WRANGLER_SEND_METRICS: "false", CI: "1" } },
  );
  const stop = async () => {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      // Already gone.
    }
    await new Promise((done) => setTimeout(done, 500));
    rmSync(work, { recursive: true, force: true });
  };
  for (let i = 0; ; i++) {
    // Two suites on one port would silently test each other's site.
    const whose = await fetch(`${origin}/__whose`).then((r) => r.text(), () => work);
    if (whose.startsWith(tmpdir()) && whose !== work) {
      await stop();
      throw new Error(`port ${port} already belongs to another test`);
    }
    try {
      const [home, api] = await Promise.all([fetch(`${origin}/privacy`), fetch(`${origin}/api/scenes/nothing`)]);
      if (home.ok && api.status === 404) break;
    } catch {
      // Not listening yet.
    }
    if (i > 180 || child.exitCode !== null) {
      console.error(readFileSync(log, "utf8").slice(-4000));
      await stop();
      throw new Error("wrangler dev did not start");
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  const store = async (op, details) => (await fetch(`${origin}/__store`, { method: "POST", body: JSON.stringify({ op, ...details }) })).json();
  return { origin, mcp: `${origin}/mcp`, stop, store, logs: () => readFileSync(log, "utf8") };
}

/** Calls one tool the way a 2026-07-28 client does. */
export function toolCaller(url, { ip, subject } = {}) {
  let id = 0;
  return async (name, args, options = {}) => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": name,
        ...((options.ip ?? ip) ? { "x-test-ip": options.ip ?? ip } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++id,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
            ...((options.subject ?? subject) ? { "openai/subject": options.subject ?? subject } : {}),
          },
        },
      }),
    });
    const body = await response.json();
    const result = body.result;
    return { status: response.status, headers: response.headers, error: body.error, isError: result?.isError ?? false, text: result?.content?.map((part) => part.text).join("\n") ?? "", data: result?.structuredContent };
  };
}

/** Opens what a link points to, using only the public API and the link's key. */
export async function openLink(origin, url) {
  const [, kind, id, key] = /#(share|room)=([A-Za-z0-9]+),([A-Za-z0-9_-]+)$/.exec(url);
  const response = await fetch(`${origin}/api/${kind === "share" ? `scenes/${id}` : `rooms/${id}/scene`}`);
  if (!response.ok) return null;
  return decrypt(key, await response.arrayBuffer());
}
export async function decrypt(keyText, body) {
  const key = await crypto.subtle.importKey("raw", Buffer.from(keyText, "base64url"), "AES-GCM", false, ["decrypt"]);
  const bytes = new Uint8Array(body);
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, key, bytes.slice(12))));
}
export async function encrypt(keyText, data) {
  const key = await crypto.subtle.importKey("raw", Buffer.from(keyText, "base64url"), "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const out = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(data))));
  return Buffer.concat([iv, out]);
}
export const example = (name) => JSON.parse(readFileSync(join(ROOT, "mcp/examples", `${name}.json`), "utf8"));
