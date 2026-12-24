/** The same tools over stdin/stdout, for clients that start a local program. */

import { serveStdio } from "@modelcontextprotocol/server/stdio";
import type { Backend, Relay } from "./core/backend";
import { DEFAULT_ORIGIN } from "./core/links";
import { createServer } from "./server";

declare const process: { env: Record<string, string | undefined> };

/** Whoever starts the program chooses the site; a tool call never can. */
const siteOrigin = new URL(process.env.AXDRAW_ORIGIN || DEFAULT_ORIGIN).origin;

const backend: Backend = {
  siteOrigin,
  fetch: (path, init) => fetch(siteOrigin + path, init),
  // Node before 22 has no WebSocket client: drawings are then saved to the
  // room but show up for others only when they next load or save it.
  ...(typeof WebSocket === "undefined"
    ? {}
    : {
        connect: (path, onMessage) =>
          new Promise<Relay>((resolve, reject) => {
            const socket = new WebSocket(siteOrigin.replace(/^http/, "ws") + path);
            socket.binaryType = "arraybuffer";
            const timer = setTimeout(() => {
              socket.close();
              reject(new Error("timeout"));
            }, 8_000);
            socket.onmessage = ({ data }) => {
              if (data instanceof ArrayBuffer) onMessage(data);
            };
            socket.onerror = () => {
              clearTimeout(timer);
              reject(new Error("socket"));
            };
            socket.onopen = () => {
              clearTimeout(timer);
              resolve({ send: (data) => socket.send(data), close: () => socket.close() });
            };
          }),
      }),
};

serveStdio(() => createServer({ backend, onUnexpected: (tool, kind) => console.error(`unexpected ${kind} in ${tool}`) }));
