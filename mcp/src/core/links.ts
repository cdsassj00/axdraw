/**
 * Link parsing. The link is untrusted input, so it is only ever *read*: the
 * request that follows always goes to the configured AXDraw backend, never to
 * whatever host the link names. That, plus the origin allowlist, is what
 * closes server-side request forgery.
 */

import { fromBase64Url } from "../../../src/scene/crypto";
import { ToolError } from "./errors";

export interface SceneLink {
  kind: "share" | "room";
  id: string;
  /** Raw AES key bytes. Never log, never put in an error. */
  key: Uint8Array<ArrayBuffer>;
  keyText: string;
}

export const DEFAULT_ORIGIN = "https://axdraw.org";
const PUBLIC_ORIGINS = ["https://axdraw.org", "https://www.axdraw.org"];

/** Same shapes the app accepts (src/scene/share.ts, collab.ts), length-bounded. */
const FRAGMENT = /^#(share|room)=([A-Za-z0-9]{6,64}),([A-Za-z0-9_-]{16,64})$/;

export function allowedOrigins(siteOrigin: string): string[] {
  return PUBLIC_ORIGINS.includes(siteOrigin) ? PUBLIC_ORIGINS : [siteOrigin];
}

export function parseSceneLink(value: string, siteOrigin: string, want?: "share" | "room"): SceneLink {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new ToolError("INVALID_LINK", `That is not a link. Expected something like ${siteOrigin}/#room=… or ${siteOrigin}/#share=…`);
  }
  if (url.username || url.password || !allowedOrigins(siteOrigin).includes(url.origin)) {
    throw new ToolError("LINK_NOT_ALLOWED", `Only links on ${siteOrigin} can be opened.`);
  }
  if (url.pathname !== "/") {
    throw new ToolError("LINK_NOT_ALLOWED", `Only drawing links (${siteOrigin}/#share=… or ${siteOrigin}/#room=…) can be opened, not other pages of the site.`);
  }
  const match = FRAGMENT.exec(url.hash);
  if (!match) {
    if (/^#(join|cloud|board|recover)/.test(url.hash)) {
      throw new ToolError("LINK_NOT_ALLOWED", "Join codes, account canvases and class boards are not reachable from here. Open it in AXDraw and copy the live collaboration link (…/#room=…) instead.");
    }
    throw new ToolError(
      "INVALID_LINK",
      "The link is incomplete. It must end in #room=<id>,<key> (Live collaboration → copy link) or #share=<id>,<key> (Share). The part after # is needed to decrypt the drawing.",
    );
  }
  const [, kind, id, keyText] = match as unknown as [string, "share" | "room", string, string];
  if (want && kind !== want) {
    throw new ToolError(
      "INVALID_LINK",
      want === "room"
        ? "This tool needs a live collaboration link (…/#room=…). A share link (…/#share=…) is a fixed snapshot; use axdraw_copy_drawing to make a changed copy of it."
        : "This tool needs a share link (…/#share=…).",
    );
  }
  let key: Uint8Array<ArrayBuffer>;
  try {
    key = fromBase64Url(keyText);
  } catch {
    throw new ToolError("INVALID_LINK", "The key in the link is damaged. Copy the whole link again.");
  }
  if (key.length !== 16) throw new ToolError("INVALID_LINK", "The key in the link is damaged. Copy the whole link again.");
  return { kind, id, key, keyText };
}

export function formatSceneLink(siteOrigin: string, link: Pick<SceneLink, "kind" | "id" | "keyText">): string {
  return `${siteOrigin}/#${link.kind}=${link.id},${link.keyText}`;
}
