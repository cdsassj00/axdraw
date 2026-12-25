/**
 * Live collaboration.
 *
 * A room is a Cloudflare Durable Object that relays WebSocket messages
 * between everyone connected to the same room id — nothing more. Every
 * message is AES-GCM-encrypted in the browser with a key that only exists in
 * the room URL's `#` fragment, so the relay carries ciphertext it cannot
 * read: end-to-end encrypted collaboration on free-tier infrastructure.
 *
 * Room link:  https://…/#room=<id>,<key>
 *
 * Sync is deliberately simple — full-scene broadcasts merged element-wise by
 * (version, updated) last-writer-wins, the same convergence rule Excalidraw
 * uses. No operational transforms; a whiteboard's elements are independent
 * enough that per-element LWW converges fine in practice.
 *
 * The relay is still only a relay, but the room is no longer ephemeral: the
 * scene is also written to R2 as ciphertext, throttled, and read back on
 * join. That is what makes the room link sufficient on its own — before it,
 * keeping a room's work meant also minting a share link, which froze at the
 * moment it was made and had to be re-minted (as a new link) to catch up.
 */

import type { App } from "../app";
import type { AxElement, BinaryFiles } from "../types";
import { randomId } from "../utils/random";
import { t } from "../i18n";
import { decryptJson, encryptJson, fromBase64Url, generateKeyBytes, importAesKey, newOwnerKey, ownerProof, toBase64Url } from "./crypto";
import { roomState } from "./ownership";
import { rememberRoom } from "./recentRooms";
import { API_BASE } from "./share";

export const ROOM_HASH_PATTERN = /^#room=([A-Za-z0-9]+),([A-Za-z0-9_-]+)$/;

const CURSOR_COLORS = ["#0071e3", "#e03131", "#2f9e44", "#f08c00", "#be4bdb", "#0c8599"];
const CURSOR_TIMEOUT_MS = 6000;
// Changes go out while they happen — a stroke or a drag is seen as it is
// drawn, not when the button comes up — and only what changed is sent, so
// a short interval stays cheap however large the canvas is.
const SCENE_THROTTLE_MS = 60;
const CURSOR_THROTTLE_MS = 50;
// Only the person drawing saves, and only this often. A full-scene save
// carries everyone's merged work, so one artist's saves cover the room; a
// save per participant per edit would multiply writes for no extra safety.
// Five seconds: the room now refuses a save built on an outdated copy, so
// saving more often no longer risks one person's upload burying another's.
const SAVE_THROTTLE_MS = 5000;
// Backoff for a restore that reads a miss, covering KV's propagation delay.
const RESTORE_RETRY_MS = [1500, 3000, 5000];

type Message =
  | {
      t: "scene";
      from: string;
      elements: AxElement[];
      files: BinaryFiles;
      /** The whole canvas (for a newcomer) rather than just what changed. */
      full?: boolean;
    }
  | { t: "cursor"; from: string; x: number; y: number }
  | { t: "hello"; from: string }
  | { t: "view"; from: string; x1: number; y1: number; x2: number; y2: number }
  | { t: "bye"; from: string };

interface RemoteCursor {
  node: HTMLElement;
  x: number;
  y: number;
  lastSeen: number;
}

function websocketUrl(roomId: string): string {
  const base = API_BASE ? new URL(API_BASE) : new URL(location.href);
  const protocol = base.protocol === "http:" ? "ws:" : "wss:";
  return `${protocol}//${base.host}/api/rooms/${roomId}/ws`;
}

/** The room was deleted by its owner, or is held while a deletion is checked. */
export class RoomGone extends Error {
  constructor(readonly state: "deleted" | "held") {
    super(state === "deleted" ? "This room was deleted by its owner" : "This room is closed while a deletion request is checked");
  }
}

/** How the server closes the connections of a room that is gone (worker/deletion.js). */
const CLOSED_GONE = 4410;

export class CollabSession {
  readonly url: string;
  /** Set on a room made here: what deletes it from the server. */
  ownerKey: string | null = null;
  private readonly app: App;
  private readonly selfId = randomId();
  private key: CryptoKey | null = null;
  private ws: WebSocket | null = null;
  private closed = false;
  private everConnected = false;
  private cursors = new Map<string, RemoteCursor>();
  private cursorLayer: HTMLElement;
  private sceneTimer: number | null = null;
  private saveTimer: number | null = null;
  /**
   * The room's save version this copy is built on, sent with every save so
   * the room can refuse one made from an outdated copy. null until known, or
   * when the server predates versions — then saves go up unconditionally.
   */
  private savedVersion: number | null = null;
  private saving = false;
  private saveAgain = false;
  private restored = false;
  private broadcastPending = false;
  private framePending = false;
  private detachFrameCancel: (() => void) | null = null;
  private sawPeerScene = false;
  private lastCursorSent = 0;
  private sentFileIds = new Set<string>();
  /**
   * The version of each element the room has already seen, from this tab or
   * from a peer. Only elements whose version differs go out, so editing one
   * shape on a canvas of hundreds sends one shape, not the whole canvas.
   */
  private knownVersions = new Map<string, number>();
  private fullPending = false;
  private raf = 0;
  private detachPointer: (() => void) | null = null;

  private constructor(
    app: App,
    private roomId: string,
    private keyBytes: Uint8Array<ArrayBuffer>,
    /** Joined someone else's link, rather than opened a room of my own. */
    private readonly guest = false,
  ) {
    this.app = app;
    this.url = `${location.origin}${location.pathname}#room=${roomId},${toBase64Url(keyBytes)}`;
    this.cursorLayer = document.createElement("div");
    this.cursorLayer.className = "collab-cursors";
    app.container.appendChild(this.cursorLayer);
  }

  /** Room id, for labelling this room in the recent list. */
  get id(): string {
    return this.roomId;
  }

  /** The room key as it appears in the link. */
  get keyText(): string {
    return toBase64Url(this.keyBytes);
  }

  /** Creates a fresh room and connects to it. */
  static async create(app: App): Promise<CollabSession> {
    const roomId = randomId();
    const ownerKey = newOwnerKey();
    // Before anyone can have the link: a room in use can no longer be claimed.
    const owned = await fetch(`${API_BASE}/api/rooms/${roomId}/owner`, {
      method: "POST",
      headers: { "x-owner-proof": await ownerProof(ownerKey) },
      signal: AbortSignal.timeout(5000),
    })
      .then(async (response) => ((await response.json()) as { owned?: boolean }).owned === true)
      .catch(() => false);
    const session = await new CollabSession(app, roomId, generateKeyBytes()).connect();
    if (owned) session.ownerKey = ownerKey;
    return session;
  }

  /**
   * Joins the room named in an existing link's fragment pieces. `guest` is
   * false when the owner's own canvas reconnects to its room — they are
   * already looking at their work and must not have the view moved.
   */
  static join(
    app: App,
    roomId: string,
    keyText: string,
    options: { guest?: boolean } = {},
  ): Promise<CollabSession> {
    return new CollabSession(app, roomId, fromBase64Url(keyText), options.guest ?? true).connect();
  }

  /**
   * Loads the room's saved scene.
   *
   * The relay itself keeps nothing, so a room used to die with its last tab.
   * Restoring here means the room link alone is enough — no second share link
   * frozen at the moment it was made. Peers' live broadcasts merge on top by
   * the usual last-writer-wins, so a stale save cannot undo newer work.
   */
  private async restoreSaved(): Promise<void> {
    if (!this.key) return;
    // A miss is ambiguous: the room may be new, or KV may not have caught up
    // (measured at ~40s in production). Saving during that window would
    // overwrite a real scene with an empty one, so retry before giving up —
    // and until then, refuse to save. On R2 the first attempt always wins.
    for (const wait of RESTORE_RETRY_MS) {
      if (this.closed) return;
      try {
        const response = await fetch(`${API_BASE}/api/rooms/${this.roomId}/scene`, { cache: "no-store" });
        this.noteVersion(response);
        if (response.status === 410) return this.endGone(await goneState(response));
        if (response.ok) {
          const scene = await decryptJson<{ elements: AxElement[]; files: BinaryFiles }>(
            this.key,
            await response.arrayBuffer(),
          );
          // The download can outlive the visit. Leaving right after opening
          // the link — another room, a new canvas — used to let it finish
          // anyway and pour this room's drawing into whatever was open by then.
          if (this.closed) return;
          if (Array.isArray(scene.elements) && scene.elements.length) {
            this.app.applyRemoteScene(scene.elements, scene.files ?? {});
            this.frameOnArrival();
          }
          this.markRestored();
          return;
        }
        // A miss from a consistent store is the truth: the room is new, and
        // waiting would only stop a first drawing from being saved.
        if (response.headers.get("x-room-store") === "r2") {
          this.markRestored();
          return;
        }
      } catch {
        // Offline or a wrong key: retrying costs nothing.
      }
      // A peer's live scene is proof the room is reachable and current.
      if (this.sawPeerScene) break;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    this.markRestored();
  }

  /**
   * From here on this tab may speak for the room.
   *
   * Broadcasting before the saved scene has loaded let a stale local copy —
   * a canvas last opened days ago — announce elements that others had since
   * deleted. A peer that had reloaded no longer held the deletion in memory,
   * accepted them as new, and saved them: old drawings came back from the
   * dead. Holding the first broadcast until the room's save has been merged
   * in means what goes out already carries those deletions.
   */
  private markRestored(): void {
    if (this.restored) return;
    this.restored = true;
    if (this.broadcastPending) {
      this.broadcastPending = false;
      this.queueBroadcast();
    }
  }

  /**
   * Takes a newcomer to the work.
   *
   * A guest opens the link and lands on their own last viewport, which on an
   * infinite canvas is almost never where the drawing is — the room looks
   * empty and they have to hunt for it. The first scene to arrive, from
   * storage or from a peer, is the cue to frame the busiest island.
   *
   * Only once, and only until the guest touches anything: someone who has
   * already started panning has chosen their own view, and yanking the
   * canvas out from under them would be worse than the blank screen.
   */
  private frameOnArrival(): void {
    if (!this.framePending) return;
    this.framePending = false;
    this.cancelFraming();
    this.app.frameBusiestCluster();
  }

  private cancelFraming = (): void => {
    this.framePending = false;
    this.detachFrameCancel?.();
    this.detachFrameCancel = null;
  };

  /**
   * Saves the room. Throttled well clear of KV's one-write-per-second per
   * key, since a busy room commits many times a second.
   */
  private queueSave(): void {
    if (this.saveTimer !== null) return;
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.saveScene();
    }, SAVE_THROTTLE_MS);
  }

  /**
   * Whether this tab is live in the room right now. A tab being closed has no
   * time to merge after a refusal; if it is connected it has been taking in
   * everyone's changes as they happened, so its copy is current and its last
   * save goes up unconditionally. A tab that lost the room still gets checked.
   */
  private connectedNow(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private noteVersion(response: Response): void {
    const header = response.headers.get("x-room-version");
    if (header !== null && Number.isFinite(Number(header))) this.savedVersion = Number(header);
  }

  /**
   * Fetches the room's newer save and merges it in, after the room refused
   * ours. The room cannot read the scene, so the merge happens here.
   */
  private async catchUp(): Promise<boolean> {
    if (!this.key) return false;
    const response = await fetch(`${API_BASE}/api/rooms/${this.roomId}/scene`, { cache: "no-store" });
    if (this.closed) return false;
    this.noteVersion(response);
    if (response.status === 410) this.endGone(await goneState(response));
    if (!response.ok) return response.status === 404;
    const scene = await decryptJson<{ elements: AxElement[]; files: BinaryFiles }>(this.key, await response.arrayBuffer());
    if (this.closed) return false;
    if (Array.isArray(scene.elements) && scene.elements.length) {
      this.app.applyRemoteScene(scene.elements, scene.files ?? {});
    }
    return true;
  }

  private async saveScene(unloading = false): Promise<void> {
    if (!this.key || this.closed) return;
    // Never write before knowing what is already there — see restoreSaved().
    if (!this.restored) return;
    if (this.saving && !unloading) {
      this.saveAgain = true;
      return;
    }
    this.saving = true;
    // Read before any await: closing the tab closes the socket meanwhile.
    const liveAtStart = this.connectedNow();
    try {
      // Unloading gets one try: there is no time to merge and retry.
      for (let attempt = 0; attempt < (unloading ? 1 : 3); attempt++) {
        // Deletions are saved too. Without them a returning collaborator's
        // older copy of an erased shape has nothing newer to lose to, and the
        // shape reappears for everyone.
        const payload = await encryptJson(this.key, {
          elements: this.app.elements,
          files: this.app.files,
        });
        // A tab being closed closes the session too, and that last save is
        // the one that matters most: send it regardless.
        if (this.closed && !unloading) return;
        const response = await fetch(`${API_BASE}/api/rooms/${this.roomId}/scene`, {
          method: "PUT",
          headers: {
            "content-type": "application/octet-stream",
            ...(this.savedVersion !== null && !(unloading && liveAtStart)
              ? { "x-base-version": String(this.savedVersion) }
              : {}),
          },
          body: payload,
          // A request started during unload is cancelled with the page unless
          // it is marked keepalive. Bodies over ~64 KiB are rejected outright,
          // which is why the hidden-tab flush below matters more.
          ...(unloading ? { keepalive: true } : {}),
        });
        if (response.status === 410) return this.endGone(await goneState(response));
        if (response.status === 409) {
          // Someone saved since this copy was loaded: take their save, then
          // save the union. Overwriting it is how work used to get lost.
          if (!(await this.catchUp())) return;
          continue;
        }
        if (response.ok) {
          const result = (await response.json().catch(() => null)) as { version?: number } | null;
          if (typeof result?.version === "number") this.savedVersion = result.version;
        }
        return;
      }
    } catch {
      // Offline, or a keepalive body over the cap. The visibility flush and
      // the next commit both get another chance.
    } finally {
      this.saving = false;
      if (this.saveAgain) {
        this.saveAgain = false;
        this.queueSave();
      }
    }
  }

  /**
   * Writes now instead of at the end of the throttle window.
   *
   * Closing a tab never runs destroy(), so without this the last few seconds
   * of a room's work died with whoever drew it. Hiding the tab is the useful
   * moment: it fires before unload, and unlike unload the request is allowed
   * to finish normally, so even a large scene gets written.
   */
  private flushSave = (unloading = false): void => {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    void this.saveScene(unloading);
  };

  private onPageHide = (): void => this.flushSave(true);
  private onVisibility = (): void => {
    if (document.visibilityState === "hidden") this.flushSave();
  };

  private async connect(): Promise<this> {
    this.key = await importAesKey(this.keyBytes);
    try {
      await this.openSocket();
    } catch (error) {
      // The app never sees this object, so nothing else will tidy it up.
      this.closed = true;
      this.cursorLayer.remove();
      const state = await roomState(this.roomId);
      throw state === "deleted" || state === "held" ? new RoomGone(state) : error;
    }
    const move = (event: PointerEvent) => this.sendCursor(event);
    this.app.container.addEventListener("pointermove", move);
    this.detachPointer = () => this.app.container.removeEventListener("pointermove", move);
    this.raf = requestAnimationFrame(this.renderCursors);
    history.replaceState(null, "", `${location.pathname}${location.search}#room=${this.roomId},${toBase64Url(this.keyBytes)}`);
    // The relay stores nothing, so this list is the only way back into a room
    // once its link leaves the address bar.
    rememberRoom(this.roomId, toBase64Url(this.keyBytes), this.app.currentBoardName());
    if (this.guest) {
      this.framePending = true;
      const target = this.app.container;
      target.addEventListener("pointerdown", this.cancelFraming);
      target.addEventListener("wheel", this.cancelFraming, { passive: true });
      window.addEventListener("keydown", this.cancelFraming);
      this.detachFrameCancel = () => {
        target.removeEventListener("pointerdown", this.cancelFraming);
        target.removeEventListener("wheel", this.cancelFraming);
        window.removeEventListener("keydown", this.cancelFraming);
      };
    }
    void this.restoreSaved();
    window.addEventListener("pagehide", this.onPageHide);
    document.addEventListener("visibilitychange", this.onVisibility);
    return this;
  }

  private openSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(websocketUrl(this.roomId));
      ws.binaryType = "arraybuffer";
      ws.onopen = () => {
        this.ws = ws;
        this.everConnected = true;
        void this.send({ t: "hello", from: this.selfId });
        // Joining or coming back after a drop, offer everything: changes made
        // while the socket was down reached no one.
        this.fullPending = true;
        // A fresh peer should also offer what it has — with two blank
        // canvases this is a no-op; with content it seeds the room.
        this.queueBroadcast();
        resolve();
      };
      ws.onmessage = (event) => void this.receive(event.data as ArrayBuffer);
      ws.onerror = () => reject(new Error("Could not reach the collaboration server"));
      ws.onclose = (event) => {
        this.ws = null;
        if (event.code === CLOSED_GONE) {
          this.endGone(event.reason === "held" ? "held" : "deleted");
          return;
        }
        // Reconnect only a session that was live: when the very first connect
        // fails, connect() rejects and the app never takes ownership of this
        // object, so retrying here would leave an unreachable session dialling
        // the relay every two seconds for the life of the page.
        if (!this.closed && this.everConnected) {
          setTimeout(() => void this.openSocket().catch(() => this.checkGone()), 2000);
        }
      };
    });
  }

  /** Called by the app after every local commit; trailing-throttled. */
  queueBroadcast(): void {
    if (this.sceneTimer !== null) return;
    this.sceneTimer = window.setTimeout(() => {
      this.sceneTimer = null;
      void this.broadcastScene();
    }, SCENE_THROTTLE_MS);
  }

  private async broadcastScene(): Promise<void> {
    if (!this.restored) {
      this.broadcastPending = true;
      return;
    }
    // Nothing is marked as seen unless it can actually go out now.
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    // Send files only once per session — they are immutable blobs, and
    // re-sending pasted images on every stroke would swamp the socket.
    const files: BinaryFiles = {};
    for (const [id, file] of Object.entries(this.app.files)) {
      if (!this.sentFileIds.has(id)) {
        files[id] = file;
        this.sentFileIds.add(id);
      }
    }
    const full = this.fullPending;
    this.fullPending = false;
    const all = this.app.elements as AxElement[];
    const elements = full ? all : all.filter((element) => this.knownVersions.get(element.id) !== element.version);
    if (!elements.length && !Object.keys(files).length) return;
    for (const element of elements) this.knownVersions.set(element.id, element.version);
    await this.send({ t: "scene", from: this.selfId, elements, files, ...(full ? { full: true } : {}) });
    this.queueSave();
  }

  /** Moves everyone else's view to this area of the canvas. */
  shareView(bounds: { x1: number; y1: number; x2: number; y2: number }): void {
    void this.send({ t: "view", from: this.selfId, ...bounds });
  }

  private sendCursor(event: PointerEvent): void {
    const now = performance.now();
    if (now - this.lastCursorSent < CURSOR_THROTTLE_MS) return;
    this.lastCursorSent = now;
    const rect = this.app.container.getBoundingClientRect();
    const { zoom, scrollX, scrollY } = this.app.state;
    const x = (event.clientX - rect.left) / zoom - scrollX;
    const y = (event.clientY - rect.top) / zoom - scrollY;
    void this.send({ t: "cursor", from: this.selfId, x, y });
  }

  private async send(message: Message): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.key) return;
    const frame = await encryptJson(this.key, message);
    // Encrypting takes a moment, and the socket can close in between — on
    // leaving the room, say. Sending then only earns a console warning.
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(frame);
  }

  private async receive(data: ArrayBuffer): Promise<void> {
    if (!this.key) return;
    let message: Message;
    try {
      message = await decryptJson<Message>(this.key, data);
    } catch {
      return; // Wrong key or corrupt frame — drop it.
    }
    // A frame can still arrive while the socket closes; the canvas it was
    // meant for may no longer be the one on screen.
    if (this.closed || message.from === this.selfId) return;

    switch (message.t) {
      case "scene":
        // No save here: a received scene is already merged into this
        // client's elements, so whoever is drawing writes it out with their
        // own next save. Saving on every peer frame would multiply writes by
        // the number of people in the room.
        // Only a whole canvas proves this peer holds the room's state; a
        // change on its own says nothing about the rest.
        if (message.full) this.sawPeerScene = true;
        this.app.applyRemoteScene(message.elements, message.files);
        // What a peer sent, the room has seen: never echo it back.
        for (const element of message.elements) {
          if (element && typeof element.id === "string") this.knownVersions.set(element.id, element.version);
        }
        // A peer only broadcasts once it has merged the room's save, so its
        // scene is at least as current as storage.
        this.markRestored();
        if (message.elements.length) this.frameOnArrival();
        break;
      case "cursor":
        this.updateCursor(message.from, message.x, message.y);
        break;
      case "view":
        // Someone gathered the room to what they are looking at.
        this.cancelFraming();
        this.app.showArea(message);
        break;
      case "hello":
        this.app.onMessage?.(t("A collaborator joined"));
        this.sentFileIds.clear(); // Newcomers need the images too.
        this.fullPending = true; // ...and the whole canvas, not just changes.
        void this.broadcastScene();
        break;
      case "bye":
        this.removeCursor(message.from);
        this.app.onMessage?.(t("A collaborator left"));
        break;
    }
  }

  /* ---------------- remote cursors ---------------- */

  private updateCursor(id: string, x: number, y: number): void {
    let cursor = this.cursors.get(id);
    if (!cursor) {
      const node = document.createElement("div");
      node.className = "collab-cursor";
      node.style.background = CURSOR_COLORS[
        Math.abs([...id].reduce((h, c) => h * 31 + c.charCodeAt(0), 0)) % CURSOR_COLORS.length
      ];
      this.cursorLayer.appendChild(node);
      cursor = { node, x, y, lastSeen: 0 };
      this.cursors.set(id, cursor);
    }
    cursor.x = x;
    cursor.y = y;
    cursor.lastSeen = performance.now();
  }

  private removeCursor(id: string): void {
    this.cursors.get(id)?.node.remove();
    this.cursors.delete(id);
  }

  /** Repositions cursors every frame so they track pan/zoom for free. */
  private renderCursors = (): void => {
    const now = performance.now();
    const { zoom, scrollX, scrollY } = this.app.state;
    for (const [id, cursor] of this.cursors) {
      if (now - cursor.lastSeen > CURSOR_TIMEOUT_MS) {
        this.removeCursor(id);
        continue;
      }
      cursor.node.style.transform = `translate(${(cursor.x + scrollX) * zoom}px, ${(cursor.y + scrollY) * zoom}px)`;
    }
    this.raf = requestAnimationFrame(this.renderCursors);
  };

  /** Coming back after a drop, a deleted room refuses the connection without saying why. */
  private async checkGone(): Promise<void> {
    if (this.closed) return;
    const state = await roomState(this.roomId);
    if (state === "deleted" || state === "held") this.endGone(state);
  }

  /** The room is gone from the server: stop, save nothing, tell the app. */
  private endGone(state: "deleted" | "held"): void {
    if (this.closed) return;
    this.dispose();
    this.app.roomGone(this.roomId, state);
  }

  destroy(): void {
    // Flush before closing: the throttle window is several seconds, and
    // leaving is exactly when the last edits must not be lost.
    this.flushSave();
    this.dispose();
  }

  private dispose(): void {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.cancelFraming();
    window.removeEventListener("pagehide", this.onPageHide);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.closed = true;
    void this.send({ t: "bye", from: this.selfId });
    this.ws?.close();
    this.detachPointer?.();
    cancelAnimationFrame(this.raf);
    this.cursorLayer.remove();
    if (ROOM_HASH_PATTERN.test(location.hash)) {
      history.replaceState(null, "", location.pathname + location.search);
    }
  }
}

async function goneState(response: Response): Promise<"deleted" | "held"> {
  const { error } = (await response.json().catch(() => ({}))) as { error?: string };
  return error === "held" ? "held" : "deleted";
}

/**
 * How many live elements a room has saved on the server. null when that
 * cannot be told — offline, a server error — so callers never treat "could
 * not check" as "empty" and delete something that has a drawing.
 */
export async function roomDrawingCount(roomId: string, keyText: string): Promise<number | null> {
  try {
    const response = await fetch(`${API_BASE}/api/rooms/${roomId}/scene`, { cache: "no-store" });
    if (response.status === 404) return 0;
    if (response.status === 410) return (await goneState(response)) === "deleted" ? 0 : null;
    if (!response.ok) return null;
    const key = await importAesKey(fromBase64Url(keyText));
    const scene = await decryptJson<{ elements?: AxElement[] }>(key, await response.arrayBuffer());
    return (scene.elements ?? []).filter((element) => !element.isDeleted).length;
  } catch {
    return null;
  }
}
