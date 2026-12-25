/**
 * The only doorway to AXDraw: a handful of fixed paths on one configured
 * site. Nothing here takes a host or URL from the caller.
 */

import type { AxElement, BinaryFiles, SceneData } from "../../../src/types";
import { decryptJson, encryptJson, generateKeyBytes, importAesKey, newOwnerKey, ownerProof, toBase64Url } from "../../../src/scene/crypto";
import { parseScene } from "../../../src/scene/export";
import { ToolError } from "./errors";
import { LIMITS } from "./limits";
import type { SceneLink } from "./links";

/** One open connection to a room's relay. */
export interface Relay {
  send(data: Uint8Array<ArrayBuffer>): void;
  close(): void;
}

export interface Backend {
  /** Where the links handed to people point, e.g. https://axdraw.org */
  readonly siteOrigin: string;
  /** `path` is always one of the fixed API paths below. */
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** Absent where the platform has no WebSocket client. */
  connect?(path: string, onMessage: (data: ArrayBuffer) => void): Promise<Relay>;
}

export interface Scene {
  elements: AxElement[];
  files: BinaryFiles;
  background: string | null;
}

const BINARY = { "content-type": "application/octet-stream" };
const TIMEOUT_MS = 15_000;

export async function call(backend: Backend, path: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await backend.fetch(path, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new ToolError("UNAVAILABLE", "AXDraw could not be reached. Try again in a moment.");
  }
  if (response.status === 413) throw new ToolError("TOO_LARGE", "The drawing is too large to save on AXDraw.");
  if (response.status === 429) throw new ToolError("RATE_LIMITED", "AXDraw is receiving too many requests. Try again in a minute.");
  if (response.status >= 500) throw new ToolError("UNAVAILABLE", "AXDraw had a problem handling the request. Try again in a moment.");
  return response;
}

/** Reads at most the size limit; a bigger body is refused, not cut off. */
export async function readLimited(response: Response, limit: number = LIMITS.sceneBytes): Promise<ArrayBuffer> {
  const tooBig = () => new ToolError("TOO_LARGE", `This drawing is larger than ${Math.round(limit / 1024 / 1024)} MB (usually because of images), which is more than this service handles.`);
  if (Number(response.headers.get("content-length") ?? 0) > limit) {
    await response.body?.cancel();
    throw tooBig();
  }
  if (!response.body) return new ArrayBuffer(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw tooBig();
    }
    chunks.push(value);
  }
  const joined = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.byteLength;
  }
  return joined.buffer;
}

export function checkCount(elements: readonly AxElement[]): void {
  const count = elements.reduce((sum, element) => sum + (element.isDeleted ? 0 : 1), 0);
  if (count > LIMITS.sceneElements) {
    throw new ToolError("TOO_LARGE", `This canvas has ${count} elements; this service handles up to ${LIMITS.sceneElements}.`);
  }
}

export interface SavedShare {
  id: string;
  keyText: string;
  /** Deletes the drawing from AXDraw. null if the site recorded no owner. */
  ownerKey: string | null;
}

export async function saveShare(backend: Backend, scene: Scene): Promise<SavedShare> {
  const data: SceneData = {
    type: "axdraw",
    version: 1,
    source: "axdraw-mcp",
    elements: scene.elements.filter((element) => !element.isDeleted),
    appState: { viewBackgroundColor: scene.background ?? "#faf7f2" },
    files: scene.files,
  } as SceneData;
  const keyBytes = generateKeyBytes();
  const body = await encryptJson(await importAesKey(keyBytes, ["encrypt"]), data);
  const ownerKey = newOwnerKey();
  const response = await call(backend, "/api/scenes", { method: "POST", headers: { ...BINARY, "x-owner-proof": await ownerProof(ownerKey) }, body });
  if (!response.ok) throw new ToolError("UNAVAILABLE", "AXDraw did not accept the drawing. Try again in a moment.");
  const { id, owned } = (await response.json()) as { id?: unknown; owned?: unknown };
  if (typeof id !== "string" || !/^[A-Za-z0-9]+$/.test(id)) throw new ToolError("UNAVAILABLE", "AXDraw did not return a link. Try again in a moment.");
  return { id, keyText: toBase64Url(keyBytes), ownerKey: owned === true ? ownerKey : null };
}

export async function loadShare(backend: Backend, link: SceneLink): Promise<Scene> {
  const response = await call(backend, `/api/scenes/${link.id}`);
  if (response.status === 404) throw new ToolError("NOT_FOUND", "There is no drawing behind this share link. It may have been mistyped or removed.");
  if (!response.ok) throw new ToolError("UNAVAILABLE", "The shared drawing could not be loaded. Try again in a moment.");
  const body = await readLimited(response);
  let text: string;
  try {
    text = JSON.stringify(await decryptJson(await importAesKey(link.key, ["decrypt"]), body));
  } catch {
    throw new ToolError("WRONG_KEY", "The key in the link does not open this drawing. Copy the whole link again.");
  }
  let scene;
  try {
    scene = parseScene(text);
  } catch {
    throw new ToolError("INVALID_LINK", "This link does not hold an AXDraw drawing.");
  }
  checkCount(scene.elements);
  return { elements: scene.elements, files: scene.files, background: scene.appState.viewBackgroundColor ?? null };
}
