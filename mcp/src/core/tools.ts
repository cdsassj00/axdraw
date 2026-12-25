/** What each tool does, free of any protocol detail. */

import { randomId } from "../../../src/utils/random";
import { generateKeyBytes, toBase64Url } from "../../../src/scene/crypto";
import { getElementBounds } from "../../../src/element/bounds";
import type { AxElement, BinaryFiles, Bounds } from "../../../src/types";
import { loadShare, saveShare, type Backend } from "./backend";
import { drawElements } from "./build";
import { drawDiagram } from "./diagram";
import { applyUpdates, deleteElements, restoreElements } from "./edit";
import { ToolError } from "./errors";
import { canonicalJson, idsForRequest, randomIdSource, type IdSource } from "./ids";
import { Canvas, live, read, type Reading } from "./inspect";
import { LIMITS } from "./limits";
import { formatSceneLink, parseSceneLink, type SceneLink } from "./links";
import { createRoom, Room } from "./room";
import type { DiagramSpec, ElementSpec, UpdateSpec } from "./schema";
import { boundsOf, objectOf, Sketch, type DrawnObject } from "./sketch";

const CANVAS = "#faf7f2";
/** Clear space between an existing drawing and a new one placed beside it. */
const BESIDE = 120;

export interface UndoStep {
  tool: string;
  arguments: { object_ids?: string[]; restore_ids?: string[]; updates?: UpdateSpec[] };
}

export interface Outcome {
  status: "created" | "drawn" | "already_drawn" | "updated" | "deleted";
  url: string;
  link_type: "copy" | "live";
  objects: DrawnObject[];
  warnings: string[];
  undo?: UndoStep[];
  /** Opens the site's own confirmation. Told to the user in words only: the published result schema has no such field. */
  delete_url?: string;
}

export interface Drawing {
  elements?: ElementSpec[] | undefined;
  diagram?: DiagramSpec | undefined;
}

type At = { x: number; y: number };

function need(drawing: Drawing): void {
  if (!drawing.elements && !drawing.diagram) {
    throw new ToolError("INVALID_INPUT", "Nothing to draw: give diagram (nodes and edges, laid out for you) or elements (placed by you).");
  }
}

/** Beside or below what is there, whichever keeps the whole canvas compact. */
function freeSpot(existing: readonly AxElement[], size: { width: number; height: number }): At {
  if (!existing.length) return { x: 0, y: 0 };
  const b = boundsOf(existing);
  const [width, height] = [b.x2 - b.x1, b.y2 - b.y1];
  const beside = Math.max((width + BESIDE + size.width) / 1.6, height, size.height);
  const below = Math.max(width / 1.6, size.width / 1.6, height + BESIDE + size.height);
  return beside <= below ? { x: Math.ceil(b.x2 + BESIDE), y: Math.floor(b.y1) } : { x: Math.floor(b.x1), y: Math.ceil(b.y2 + BESIDE) };
}

function draw(drawing: Drawing, ids: IdSource, existing: readonly AxElement[], options: { background: string; position?: At | undefined }): Sketch {
  const sketch = new Sketch(ids, existing);
  if (drawing.diagram) {
    drawDiagram(sketch, drawing.diagram);
    const b = sketch.bounds();
    const at = options.position ?? freeSpot(existing, { width: b.x2 - b.x1, height: b.y2 - b.y1 });
    sketch.shift(Math.round(at.x - b.x1), Math.round(at.y - b.y1));
  }
  if (drawing.elements) {
    const font = drawing.diagram?.style?.font ?? (drawing.diagram ? "pretendard" : "hand");
    const start = sketch.elements.length;
    const objects = sketch.objects.length;
    drawElements(sketch, drawing.elements, { font, background: options.background });
    if (options.position && !drawing.diagram) {
      if (sketch.touched.size) throw new ToolError("INVALID_INPUT", "position cannot be combined with connectors to existing objects; use scene coordinates for the elements instead.");
      const b = boundsOf(sketch.elements.slice(start));
      sketch.shift(Math.round(options.position.x - b.x1), Math.round(options.position.y - b.y1));
    }
    warnCovering(sketch, sketch.objects.slice(objects), existing);
  }
  return sketch;
}

function warnCovering(sketch: Sketch, objects: readonly DrawnObject[], existing: readonly AxElement[]): void {
  const canvas = new Canvas(existing);
  const solid = canvas.elements.filter((element) => element.type !== "frame" && element.type !== "arrow" && element.type !== "line" && element.type !== "freedraw");
  const hit = objects
    .filter((object) => object.type !== "arrow" && object.type !== "line" && object.type !== "frame")
    .filter((object) =>
      solid.some((element) => {
        const b = getElementBounds(element);
        const apart = object.x + object.width <= b.x1 + 2 || b.x2 <= object.x + 2 || object.y + object.height <= b.y1 + 2 || b.y2 <= object.y + 2;
        const within = object.x >= b.x1 && object.y >= b.y1 && object.x + object.width <= b.x2 && object.y + object.height <= b.y2;
        return !apart && !within;
      }),
    );
  if (hit.length) sketch.warnings.push(`${hit.length} new object(s) partly cover something that was already there: ${hit.slice(0, 5).map((object) => object.key ?? object.label ?? object.id).join(", ")}.`);
}

export class AxDraw {
  private readonly backend: Backend;

  constructor(backend: Backend) {
    this.backend = backend;
  }

  private parse(url: string, want?: "share" | "room"): SceneLink {
    return parseSceneLink(url, this.backend.siteOrigin, want);
  }

  private link(link: Pick<SceneLink, "kind" | "id" | "keyText">): string {
    return formatSceneLink(this.backend.siteOrigin, link);
  }

  private async publish(elements: AxElement[], files: BinaryFiles, type: "copy" | "live", background: string | null): Promise<Pick<Outcome, "url" | "delete_url">> {
    if (type === "copy") {
      const { ownerKey, ...share } = await saveShare(this.backend, { elements, files, background });
      return { url: this.link({ kind: "share", ...share }), ...this.deletion("share", share.id, ownerKey) };
    }
    const key = generateKeyBytes();
    const link: SceneLink = { kind: "room", id: randomId(), key, keyText: toBase64Url(key) };
    const ownerKey = await createRoom(this.backend, link, elements, files);
    return { url: this.link(link), ...this.deletion("room", link.id, ownerKey) };
  }

  private deletion(kind: SceneLink["kind"], id: string, ownerKey: string | null): Pick<Outcome, "delete_url"> {
    return ownerKey ? { delete_url: `${this.backend.siteOrigin}/#delete=${kind},${id},${ownerKey}` } : {};
  }

  async create(input: Drawing & { background?: string | undefined; link_type?: "copy" | "live" | undefined }): Promise<Outcome> {
    need(input);
    const type = input.link_type ?? "copy";
    const sketch = draw(input, randomIdSource(), [], { background: input.background ?? CANVAS });
    const links = await this.publish(sketch.elements, {}, type, input.background ?? null);
    if (type === "live" && input.background) sketch.warnings.push("A live canvas has no shared background colour, so background was not applied.");
    return { status: "created", ...links, link_type: type, objects: sketch.objects, warnings: sketch.warnings };
  }

  async drawLive(input: Drawing & { room_url: string; position?: At | undefined; show_to_everyone?: boolean | undefined; request_id?: string | undefined }): Promise<Outcome> {
    need(input);
    const link = this.parse(input.room_url, "room");
    const url = this.link(link);
    return this.inRoom(link, async (room) => {
      const seed = `${link.id}\u0000${input.request_id ? `id:${input.request_id}` : canonicalJson({ e: input.elements, d: input.diagram, p: input.position })}`;
      const attempt = await idsForRequest(seed, room.elements);
      if (attempt.existing) {
        // Whoever missed it the first time gets it now; for others it is no news.
        await room.commit(attempt.existing);
        const canvas = new Canvas(room.elements);
        const parts = new Set(attempt.existing.flatMap((element) => canvas.parts(element).map((part) => part.id)));
        const objects = attempt.existing
          .filter((element) => !parts.has(element.id))
          .map((element) => objectOf(element, { label: canvas.wording(element).label, parts: canvas.parts(element).map((part) => part.id) }));
        return {
          status: "already_drawn",
          url,
          link_type: "live",
          objects,
          warnings: ["This exact request was already drawn here, so nothing was added. To draw another copy, send a new request_id."],
        };
      }
      const existing = live(room.elements);
      const sketch = draw(input, attempt.source, existing, { background: CANVAS, position: input.position });
      const b = sketch.bounds();
      const { saved, lost } = await room.commit([...sketch.touched.values(), ...sketch.elements], input.show_to_everyone ? { view: pad(b, 60) } : {});
      return {
        status: "drawn",
        url,
        link_type: "live",
        objects: sketch.objects,
        warnings: [...sketch.warnings, ...this.notes(room, saved, lost, !existing.length)],
        undo: [{ tool: "axdraw_delete_live", arguments: { object_ids: sketch.objects.map((object) => object.id) } }],
      };
    });
  }

  async read(input: { url: string; object_ids?: string[] | undefined; area?: { x: number; y: number; width: number; height: number } | undefined; limit?: number | undefined; offset?: number | undefined }): Promise<Reading & { link_type: "copy" | "live"; open_now: boolean; warnings: string[] }> {
    const link = this.parse(input.url);
    const { elements, room } = await this.load(link);
    const options = {
      limit: input.limit ?? 150,
      offset: input.offset ?? 0,
      ...(input.object_ids ? { ids: input.object_ids } : {}),
      ...(input.area ? { within: { x1: input.area.x, y1: input.area.y, x2: input.area.x + input.area.width, y2: input.area.y + input.area.height } } : {}),
    };
    const warnings: string[] = [];
    if (room && !room.verified) warnings.push(EMPTY_ROOM);
    return { ...read(elements, options), link_type: link.kind === "room" ? "live" : "copy", open_now: room?.hasPeers ?? false, warnings };
  }

  /** The canvas behind either kind of link, without changing it. */
  private async load(link: SceneLink): Promise<{ elements: AxElement[]; files: BinaryFiles; background: string | null; room: Room | null }> {
    if (link.kind === "share") return { ...(await loadShare(this.backend, link)), room: null };
    const room = await Room.open(this.backend, link);
    await room.leave();
    return { elements: room.elements, files: room.images, background: null, room };
  }

  async copy(
    input: Drawing & {
      url: string;
      updates?: UpdateSpec[] | undefined;
      delete_ids?: string[] | undefined;
      position?: At | undefined;
      background?: string | undefined;
      link_type?: "copy" | "live" | undefined;
    },
  ): Promise<Outcome> {
    const source = await this.load(this.parse(input.url));
    let elements = structuredClone(live(source.elements));
    if (!elements.length) throw new ToolError("NOT_FOUND", "There is nothing on that canvas to copy.");
    const objects: DrawnObject[] = [];
    const warnings: string[] = [];
    if (input.updates) {
      const result = applyUpdates(elements, input.updates, randomIdSource());
      elements = [...elements, ...result.added];
      objects.push(...result.objects);
      warnings.push(...result.warnings);
    }
    if (input.delete_ids) {
      const result = deleteElements(elements, input.delete_ids);
      elements = live(elements);
      if (result.loose.length) warnings.push(looseNote(result.loose));
    }
    if (input.elements || input.diagram) {
      const sketch = draw(input, randomIdSource(), elements, { background: input.background ?? source.background ?? CANVAS, position: input.position });
      elements = [...elements.map((element) => sketch.touched.get(element.id) ?? element), ...sketch.elements];
      objects.push(...sketch.objects);
      warnings.push(...sketch.warnings);
    }
    if (!elements.length) throw new ToolError("INVALID_INPUT", "The copy would be empty.");
    const type = input.link_type ?? "copy";
    const links = await this.publish(elements, source.files, type, input.background ?? source.background);
    return { status: "created", ...links, link_type: type, objects, warnings };
  }

  async updateLive(input: { room_url: string; updates?: UpdateSpec[] | undefined; restore_ids?: string[] | undefined }): Promise<Outcome> {
    if (!input.updates && !input.restore_ids) throw new ToolError("INVALID_INPUT", "Give updates, restore_ids or both.");
    const link = this.parse(input.room_url, "room");
    return this.inRoom(link, async (room) => {
      const elements = structuredClone(room.elements);
      const changed = new Map<string, AxElement>();
      const objects: DrawnObject[] = [];
      const warnings: string[] = [];
      const undo: UndoStep[] = [];
      if (input.restore_ids) {
        const result = restoreElements(elements, input.restore_ids);
        for (const element of result.changed) changed.set(element.id, element);
        objects.push(...result.objects);
        if (result.restored.length) undo.push({ tool: "axdraw_delete_live", arguments: { object_ids: result.restored } });
        else warnings.push("Those objects are already on the canvas.");
      }
      if (input.updates) {
        const result = applyUpdates(elements, input.updates, randomIdSource());
        for (const element of result.changed) changed.set(element.id, element);
        objects.push(...result.objects);
        warnings.push(...result.warnings);
        if (result.added.length) undo.unshift({ tool: "axdraw_delete_live", arguments: { object_ids: result.added.map((element) => element.id) } });
        const back = result.undo.filter((update) => Object.keys(update).length > 1);
        for (let at = Math.ceil(back.length / LIMITS.editsPerCall) - 1; at >= 0; at--) {
          undo.unshift({ tool: "axdraw_update_live", arguments: { updates: back.slice(at * LIMITS.editsPerCall, (at + 1) * LIMITS.editsPerCall) } });
        }
      }
      const { saved, lost } = changed.size ? await room.commit([...changed.values()]) : { saved: true, lost: [] };
      return { status: "updated", url: this.link(link), link_type: "live", objects, warnings: [...warnings, ...this.notes(room, saved, lost, false)], undo };
    });
  }

  async deleteLive(input: { room_url: string; object_ids: string[] }): Promise<Outcome> {
    const link = this.parse(input.room_url, "room");
    return this.inRoom(link, async (room) => {
      const result = deleteElements(structuredClone(room.elements), input.object_ids);
      const { saved, lost } = await room.commit(result.changed);
      return {
        status: "deleted",
        url: this.link(link),
        link_type: "live",
        objects: result.objects,
        warnings: [...(result.loose.length ? [looseNote(result.loose)] : []), ...this.notes(room, saved, lost, false)],
        undo: [{ tool: "axdraw_update_live", arguments: { restore_ids: result.deleted } }],
      };
    });
  }

  private async inRoom<T>(link: SceneLink, work: (room: Room) => Promise<T>): Promise<T> {
    const room = await Room.open(this.backend, link);
    try {
      return await work(room);
    } finally {
      await room.leave();
    }
  }

  private notes(room: Room, saved: boolean, lost: readonly string[], empty: boolean): string[] {
    const notes: string[] = [];
    if (empty && !room.verified) notes.push(EMPTY_ROOM);
    if (!saved) notes.push("Shown to the people who have the room open, but not stored by this service; it is kept once one of their browsers saves the room.");
    if (lost.length) notes.push(`Someone changed the same object at the same moment and their version was kept: ${lost.slice(0, 5).join(", ")}.`);
    return notes;
  }
}

const EMPTY_ROOM = "This room was empty and nobody had it open, so the link could not be checked. If the user expected a drawing here, ask them to copy the link again.";

function looseNote(ids: readonly string[]): string {
  return `These connectors still point at what was deleted: ${ids.slice(0, 20).join(", ")}${ids.length > 20 ? ", …" : ""}. Delete them too if they are no longer needed.`;
}

function pad(b: Bounds, by: number): Bounds {
  return { x1: b.x1 - by, y1: b.y1 - by, x2: b.x2 + by, y2: b.y2 + by };
}
