/**
 * AXDraw's remote MCP server: Streamable HTTP on Cloudflare Workers.
 *
 * A Worker of its own rather than a route in the site's: it only ever talks
 * to AXDraw's public API, so it has no business holding that Worker's
 * database, storage or secrets, and it can be deployed, throttled or switched
 * off without touching the site.
 *
 * Nothing about a request is kept. The keys of the drawings it works on exist
 * here in memory, for the length of the call; see docs/mcp/security.md.
 */

import { createMcpHandler } from "@modelcontextprotocol/server";
import type { Backend, Relay } from "./core/backend";
import { DEFAULT_ORIGIN } from "./core/links";
import { LIMITS } from "./core/limits";
import { identify, MemoryLimit, type RateLimit } from "./limiter";
import { page } from "./pages";
import { createServer } from "./server";

interface WorkerSocket {
  accept(): void;
  binaryType?: string;
  send(data: ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
}

export interface Env {
  /** Service binding to the site's Worker. */
  AXDRAW: { fetch(request: Request): Promise<Response & { webSocket?: WorkerSocket | null }> };
  SITE_ORIGIN?: string;
  /** Extra browser origins allowed to call /mcp, space-separated. */
  ALLOWED_ORIGINS?: string;
  /** Issued by OpenAI during submission; served verbatim, never invented. */
  OPENAI_APPS_CHALLENGE?: string;
  SUPPORT_EMAIL?: string;
  /** "final" once the policy pages have been approved for publication. */
  LEGAL_STATUS?: string;
  CALLS?: RateLimit;
  WRITES?: RateLimit;
  SHARED?: RateLimit;
}

const CLIENT_ORIGINS = ["https://chatgpt.com", "https://chat.openai.com", "https://claude.ai", "https://claude.com"];
const WRITING = new Set(["axdraw_create_drawing", "axdraw_copy_drawing", "axdraw_draw_live", "axdraw_update_live", "axdraw_delete_live"]);

/** Also what wrangler.toml configures for the bindings. */
const CALLS_PER_MINUTE = 120;
const WRITES_PER_MINUTE = 30;
const SHARED_PER_MINUTE = 3_000;
const spare = { calls: new MemoryLimit(CALLS_PER_MINUTE), writes: new MemoryLimit(WRITES_PER_MINUTE), shared: new MemoryLimit(SHARED_PER_MINUTE) };

function backendFor(env: Env): Backend {
  const siteOrigin = env.SITE_ORIGIN || DEFAULT_ORIGIN;
  return {
    siteOrigin,
    fetch: (path, init) => env.AXDRAW.fetch(new Request(siteOrigin + path, init)),
    async connect(path, onMessage): Promise<Relay> {
      const response = await env.AXDRAW.fetch(new Request(siteOrigin + path, { headers: { upgrade: "websocket" } }));
      const socket = response.webSocket;
      if (!socket) throw new Error("no socket");
      socket.binaryType = "arraybuffer";
      socket.addEventListener("message", ({ data }) => {
        if (data instanceof ArrayBuffer) onMessage(data);
      });
      socket.accept();
      return { send: (data) => socket.send(data), close: () => socket.close(1000, "done") };
    },
  };
}

function originAllowed(request: Request, env: Env): boolean {
  const origin = request.headers.get("origin");
  // Programs send none; only a browser page has to prove where it is from.
  if (origin === null) return true;
  const allowed = [new URL(request.url).origin, env.SITE_ORIGIN || DEFAULT_ORIGIN, ...CLIENT_ORIGINS, ...(env.ALLOWED_ORIGINS ?? "").split(/\s+/)];
  return allowed.includes(origin);
}

function withCors(request: Request, response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  const origin = request.headers.get("origin");
  if (origin) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-expose-headers", "mcp-protocol-version, retry-after");
    headers.append("vary", "origin");
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function refuse(status: number, code: number, message: string, id: unknown = null, headers: Record<string, string> = {}): Response {
  return Response.json({ jsonrpc: "2.0", id: typeof id === "string" || typeof id === "number" ? id : null, error: { code, message } }, { status, headers });
}

/** Undefined when the body is larger than allowed. */
async function readBody(request: Request): Promise<string | undefined> {
  if (Number(request.headers.get("content-length") ?? 0) > LIMITS.bodyBytes) return undefined;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > LIMITS.bodyBytes) {
      await reader.cancel();
      return undefined;
    }
    text += decoder.decode(value, { stream: true });
  }
}

interface Rpc {
  id?: unknown;
  method?: unknown;
  params?: { name?: unknown; _meta?: Record<string, unknown> };
}

async function overLimit(request: Request, env: Env, message: Rpc): Promise<boolean> {
  const calling = message.method === "tools/call";
  const caller = await identify(request.headers.get("cf-connecting-ip") ?? "local", message.params?._meta?.["openai/subject"]);
  const checks: Promise<{ success: boolean }>[] = [];
  if (caller.shared) checks.push((env.SHARED ?? spare.shared).limit({ key: caller.shared }));
  if (caller.key) {
    checks.push((env.CALLS ?? spare.calls).limit({ key: caller.key }));
    if (calling && WRITING.has(String(message.params?.name))) checks.push((env.WRITES ?? spare.writes).limit({ key: caller.key }));
  }
  return (await Promise.all(checks)).some(({ success }) => !success);
}

async function serveMcp(request: Request, env: Env): Promise<Response> {
  if (!originAllowed(request, env)) return refuse(403, -32600, "This website may not use the AXDraw server directly.");
  if (request.method === "OPTIONS") {
    return withCors(
      request,
      new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-methods": "POST, OPTIONS",
          "access-control-allow-headers": "content-type, accept, authorization, mcp-protocol-version, mcp-method, mcp-name, mcp-session-id, last-event-id",
          "access-control-max-age": "86400",
        },
      }),
    );
  }
  if (request.method !== "POST") return withCors(request, refuse(405, -32600, "Send MCP messages with POST.", null, { allow: "POST, OPTIONS" }));

  const text = await readBody(request);
  if (text === undefined) return withCors(request, refuse(413, -32600, `The request is larger than ${LIMITS.bodyBytes / 1024} KB. Draw it in several calls.`));
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return withCors(request, refuse(400, -32700, "The request body is not valid JSON."));
  }
  // Batches left the protocol in 2025-06; counting one as a single request
  // would be a way around the limits below.
  if (Array.isArray(body)) return withCors(request, refuse(400, -32600, "Send one message per request."));
  const message = (body ?? {}) as Rpc;
  if (await overLimit(request, env, message)) {
    return withCors(request, refuse(429, -32000, "RATE_LIMITED: Too many requests. Wait a minute, then continue.", message.id, { "retry-after": "60" }));
  }

  const handler = createMcpHandler(
    () =>
      createServer({
        backend: backendFor(env),
        onUnexpected: (tool, kind) => console.error(`unexpected ${kind} in ${tool}`),
      }),
    // No logger: the SDK's notes can quote what a request contained.
    { responseMode: "json", logger: {}, maxSubscriptions: 0 },
  );
  const forwarded = new Request(request.url, { method: "POST", headers: request.headers, body: text });
  return withCors(request, await handler.fetch(forwarded, { parsedBody: body }));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") return serveMcp(request, env);
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    if (pathname === "/.well-known/openai-apps-challenge") {
      const token = env.OPENAI_APPS_CHALLENGE?.trim();
      return token
        ? new Response(token, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } })
        : new Response("Not found", { status: 404 });
    }
    return page(pathname, { supportEmail: env.SUPPORT_EMAIL ?? "", final: env.LEGAL_STATUS === "final", siteOrigin: env.SITE_ORIGIN || DEFAULT_ORIGIN }) ?? new Response("Not found", { status: 404 });
  },
};
