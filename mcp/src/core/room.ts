/**
 * Taking part in a live room, by the same end-to-end encrypted protocol the
 * browser speaks (src/scene/collab.ts).
 *
 * A change is saved first and announced second. Announcing alone — what the
 * first version of this server did — reached only the people looking at the
 * canvas at that moment and was lost if none of them went on to save it.
 */

import { randomId } from "../../../src/utils/random";
import { decryptJson, encryptJson, importAesKey, newOwnerKey, ownerProof } from "../../../src/scene/crypto";
import { isNewer, mergeElements } from "../../../src/scene/merge";
import type { AxElement, BinaryFiles, Bounds } from "../../../src/types";
import { call, checkCount, readLimited, type Backend, type Relay } from "./backend";
import { ToolError } from "./errors";
import { LIMITS } from "./limits";
import type { SceneLink } from "./links";

/** Long enough for an open browser to answer hello with its full canvas. */
const ANSWER_MS = 700;
/** After someone was heard, how much longer to wait for their canvas. */
const ANSWER_MORE_MS = 1500;
const FANOUT_MS = 200;
const SAVE_ATTEMPTS = 6;

interface Payload {
  elements: AxElement[];
  files: BinaryFiles;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface Commit {
  /** Reached the room's stored copy. */
  saved: boolean;
  /** Sent to the people who have the room open. */
  announced: boolean;
  /** Elements where someone else's simultaneous edit won. */
  lost: string[];
}

export class Room {
  elements: AxElement[] = [];
  private files: BinaryFiles = {};
  private version: string | null = null;
  private relay: Relay | null = null;
  private readonly selfId = randomId();
  private stored = false;
  private peers = false;
  private store: string | null = null;
  private inbox: Promise<void> = Promise.resolve();
  private readable = 0;
  private unreadable = 0;
  private onAnswer: (() => void) | null = null;
  private readonly backend: Backend;
  private readonly path: string;
  private readonly key: CryptoKey;

  private constructor(backend: Backend, roomId: string, key: CryptoKey) {
    this.backend = backend;
    this.path = `/api/rooms/${roomId}`;
    this.key = key;
  }

  /** Whether anything proved that the key belongs to this room. */
  get verified(): boolean {
    return this.stored || this.readable > 0;
  }

  /** Pictures used on the canvas, by file ID. */
  get images(): BinaryFiles {
    return this.files;
  }

  get hasPeers(): boolean {
    return this.peers;
  }

  static async open(backend: Backend, link: SceneLink): Promise<Room> {
    const room = new Room(backend, link.id, await importAesKey(link.key));
    await room.load();
    try {
      await room.join();
      checkCount(room.elements);
    } catch (error) {
      room.close();
      throw error;
    }
    return room;
  }

  private merge(payload: Partial<Payload> | null): void {
    if (Array.isArray(payload?.elements)) this.elements = mergeElements(this.elements, payload.elements);
    if (payload?.files && typeof payload.files === "object") this.files = { ...this.files, ...payload.files };
  }

  private async load(): Promise<void> {
    const response = await call(this.backend, `${this.path}/scene`, { cache: "no-store" } as RequestInit);
    this.version = response.headers.get("x-room-version");
    this.store = response.headers.get("x-room-store");
    if (response.status === 404) {
      await response.body?.cancel();
      return;
    }
    if (response.status === 410) throw gone();
    if (!response.ok) throw new ToolError("UNAVAILABLE", "The room could not be loaded. Try again in a moment.");
    const body = await readLimited(response);
    let payload: Payload;
    try {
      payload = await decryptJson<Payload>(this.key, body);
    } catch {
      throw wrongKey();
    }
    this.stored = true;
    this.merge(payload);
  }

  private async join(): Promise<void> {
    if (!this.backend.connect) return;
    try {
      this.relay = await this.backend.connect(`${this.path}/ws`, (data) => {
        // One after another, so a big canvas is not overtaken by a small edit.
        this.inbox = this.inbox.then(() => this.receive(data));
      });
      await this.say({ t: "hello", from: this.selfId });
    } catch {
      this.relay = null;
      return;
    }
    const answered = new Promise<void>((resolve) => (this.onAnswer = resolve));
    await Promise.race([answered, pause(ANSWER_MS)]);
    if (this.peers) await Promise.race([answered, pause(ANSWER_MORE_MS)]);
    await this.inbox;
    // Someone is here and speaks another key: writing would only add noise
    // they cannot read, and could bury their canvas under ours.
    if (this.unreadable > 0 && this.readable === 0 && !this.stored) throw wrongKey();
  }

  private async receive(data: ArrayBuffer): Promise<void> {
    // A peer's huge canvas is still safe to skip: what they saved was loaded
    // already, and saving merges rather than replaces.
    if (data.byteLength > LIMITS.sceneBytes) {
      this.peers = true;
      return;
    }
    let message: { t?: string; from?: string } & Partial<Payload> & { full?: boolean };
    try {
      message = await decryptJson(this.key, data);
    } catch {
      this.unreadable++;
      return;
    }
    this.readable++;
    if (message.from === this.selfId) return;
    if (message.t !== "bye") this.peers = true;
    if (message.t === "scene") {
      this.merge(message);
      if (message.full) this.onAnswer?.();
    }
  }

  private async say(message: unknown): Promise<void> {
    this.relay?.send(await encryptJson(this.key, message));
  }

  /**
   * Stores and announces `changed`, which are already part of `elements`.
   * If someone saved in between, theirs is merged in and the save repeated,
   * so neither side's work is dropped.
   */
  async commit(changed: readonly AxElement[], options: { view?: Bounds } = {}): Promise<Commit> {
    const own = new Map(changed.map((element) => [element.id, element]));
    const local = new Map(this.elements.map((element) => [element.id, element]));
    for (const element of changed) local.set(element.id, element);
    this.elements = [...local.values()];
    checkCount(this.elements);

    const saved = await this.save();
    await this.inbox;
    const current = new Map(this.elements.map((element) => [element.id, element]));
    const lost = [...own.values()].filter((element) => isNewer(current.get(element.id)!, element)).map((element) => element.id);
    let announced = false;
    if (this.relay) {
      try {
        const kept = [...own.values()].filter((element) => !lost.includes(element.id));
        await this.say({ t: "scene", from: this.selfId, elements: kept, files: {} });
        if (options.view) {
          const { x1, y1, x2, y2 } = options.view;
          await this.say({ t: "view", from: this.selfId, x1, y1, x2, y2 });
        }
        announced = true;
        await pause(FANOUT_MS);
      } catch {
        // Saved is saved: people get it when they next load or save the room.
      }
    }
    if (!saved && !(announced && this.peers)) {
      throw new ToolError("UNAVAILABLE", "The room could not be saved and nobody has it open, so nothing was drawn. Try again in a moment.");
    }
    return { saved, announced, lost };
  }

  private async save(): Promise<boolean> {
    // On the slower fallback store a read can lag behind by up to a minute.
    // Saving on top of an old copy could undo someone's work, so leave the
    // saving to the browsers in the room.
    if (this.store !== null && this.store !== "r2") return false;
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
      await this.inbox;
      const body = await encryptJson(this.key, { elements: this.elements, files: this.files });
      const response = await call(this.backend, `${this.path}/scene`, {
        method: "PUT",
        headers: { "content-type": "application/octet-stream", ...(this.version !== null ? { "x-base-version": this.version } : {}) },
        body,
      });
      if (response.ok) {
        await response.body?.cancel();
        return true;
      }
      await response.body?.cancel();
      if (response.status === 410) throw gone();
      if (response.status !== 409) throw new ToolError("UNAVAILABLE", "The room did not accept the change. Try again in a moment.");
      await pause(30 + Math.random() * 120 * attempt);
      await this.load();
    }
    throw new ToolError("CONFLICT", "The room is being edited so quickly that the change could not be saved. Nothing was changed; try again in a moment.");
  }

  /** Leaves politely; safe to call more than once. */
  async leave(): Promise<void> {
    if (!this.relay) return;
    try {
      await this.say({ t: "bye", from: this.selfId });
    } catch {
      // Already gone.
    }
    this.close();
  }

  private close(): void {
    try {
      this.relay?.close();
    } catch {
      // Already closed.
    }
    this.relay = null;
  }
}

function wrongKey(): ToolError {
  return new ToolError("WRONG_KEY", "The key in the link does not open this room. Ask for the current link: in AXDraw, open Live collaboration and copy it again.");
}

function gone(): ToolError {
  return new ToolError("NOT_FOUND", "This room was deleted or closed on AXDraw. Nothing was drawn or saved.");
}

/**
 * Fills a brand-new room, so its link works before anyone has opened it.
 * Returns the key that deletes it, or null if the site recorded no owner.
 */
export async function createRoom(backend: Backend, link: SceneLink, elements: readonly AxElement[], files: BinaryFiles): Promise<string | null> {
  const ownerKey = newOwnerKey();
  // Before the first save: a room in use can no longer be claimed.
  const claimed = await call(backend, `/api/rooms/${link.id}/owner`, { method: "POST", headers: { "x-owner-proof": await ownerProof(ownerKey) } });
  // Its word, not its status: a site without this path may answer 200 with a page.
  const { owned } = (await claimed.json().catch(() => ({}))) as { owned?: unknown };
  const body = await encryptJson(await importAesKey(link.key), { elements, files });
  const response = await call(backend, `/api/rooms/${link.id}/scene`, {
    method: "PUT",
    headers: { "content-type": "application/octet-stream", "x-base-version": "0" },
    body,
  });
  await response.body?.cancel();
  if (!response.ok) throw new ToolError("UNAVAILABLE", "The new room could not be created. Try again in a moment.");
  return owned === true ? ownerKey : null;
}
