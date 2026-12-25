/**
 * Changing, deleting and restoring elements that already exist.
 *
 * Every function works on the caller's copy of the scene, bumps versions the
 * way the app does (so the change wins its merge) and says how to take the
 * change back.
 */

import { getElementBounds, normalizePoints } from "../../../src/element/bounds";
import { refreshArrowBindings } from "../../../src/element/binding";
import { mutateElement } from "../../../src/element/factory";
import { getContainerTextWidth } from "../../../src/element/text";
import type { AxElement, FreedrawElement, LinearElement, Point, TextElement } from "../../../src/types";
import { obstacles, setPath } from "./build";
import { ToolError } from "./errors";
import type { IdSource } from "./ids";
import { along, Canvas, isConnector, pathOf, pointAlong } from "./inspect";
import { LIMITS } from "./limits";
import { Router } from "./route";
import type { UpdateSpec } from "./schema";
import { objectOf, Sketch, type DrawnObject } from "./sketch";
import { fitText, WIDTH_SLACK, type TextStyle } from "./textfit";

export interface EditResult {
  /** Everything whose version went up. */
  changed: AxElement[];
  objects: DrawnObject[];
  warnings: string[];
}

function unknown(ids: readonly string[]): ToolError {
  const shown = ids.slice(0, 5).join(", ") + (ids.length > 5 ? `, … (${ids.length})` : "");
  return new ToolError("UNKNOWN_IDS", `Not on this canvas: ${shown}. Read the drawing again to get current object IDs. Nothing was changed.`);
}

function styleOf(text: TextElement): TextStyle {
  return {
    fontSize: text.fontSize,
    fontFamily: text.fontFamily,
    fontWeight: text.fontWeight ?? 400,
    lineHeight: text.lineHeight,
    letterSpacing: text.letterSpacing ?? 0,
  };
}

/** Lines written by hand stay; only what no longer fits is wrapped again. */
function layoutLabel(container: AxElement, label: TextElement): void {
  const width = getContainerTextWidth(container);
  const fitted = fitText(label.originalText, styleOf(label), Math.max(8, width));
  if (container.type !== "arrow" && container.type !== "line" && container.height < fitted.height + 10) {
    mutateElement(container, { height: Math.ceil(fitted.height + 10) });
  }
  const b = getElementBounds({ ...container, angle: 0 } as AxElement);
  mutateElement(label, {
    text: fitted.text,
    width,
    height: fitted.height,
    x: (b.x1 + b.x2) / 2 - width / 2,
    y: (b.y1 + b.y2) / 2 - fitted.height / 2,
    angle: container.angle,
  });
}

/** Free text: the breaks chosen here are kept as the author's own, or the app would undo them on the next edit. */
function layoutText(text: TextElement, value: string, width = Infinity): void {
  const fitted = fitText(value, styleOf(text), width);
  mutateElement(text, { text: fitted.text, originalText: fitted.text, width: fitted.width / WIDTH_SLACK, height: fitted.height });
}

/** The shape a loose text belongs to as part of a card. */
function cardOf(canvas: Canvas, text: AxElement): AxElement | null {
  if (text.type !== "text" || !text.groupIds.length) return null;
  const card = canvas.whole(text);
  return card === text || isConnector(card) || card.type === "frame" ? null : card;
}

/** New words on a card: what is below moves and the card grows or shrinks to match. */
function rewordCard(canvas: Canvas, card: AxElement, text: TextElement, value: string): void {
  const left = text.x - card.x;
  const inner = left > 0 && left < card.width * 0.4 ? card.width - left * 2 : card.width - 20;
  const height = text.height;
  layoutText(text, value, Math.max(20, inner));
  const by = text.height - height;
  if (!by) return;
  for (const other of canvas.parts(card)) {
    if (other !== text && other.type === "text" && !other.containerId && other.y > text.y) mutateElement(other, { y: other.y + by });
  }
  mutateElement(card, { height: Math.max(20, card.height + by) });
}

/** What travels with an element when it moves: as in the app, its group and a frame's contents. */
function company(canvas: Canvas, element: AxElement): AxElement[] {
  const found = new Set<AxElement>([element]);
  const visit = (current: AxElement) => {
    const near: AxElement[] = [];
    if (current.groupIds.length) near.push(...canvas.inGroup(current.groupIds[current.groupIds.length - 1]));
    if (isConnector(current)) near.push(...canvas.tagsOn(current));
    const label = canvas.boundLabel(current);
    if (label) near.push(label);
    if (current.type === "frame") {
      const area = canvas.boundsOf(current);
      for (const other of canvas.elements) {
        const b = canvas.boundsOf(other);
        if (b.x1 >= area.x1 && b.y1 >= area.y1 && b.x2 <= area.x2 && b.y2 <= area.y2) near.push(other);
      }
    }
    for (const other of near) {
      if (found.has(other) || other.locked) continue;
      found.add(other);
      visit(other);
    }
  };
  visit(element);
  return [...found];
}

const TEXT_FIELDS = ["fontSize", "fontFamily", "fontWeight", "textAlign", "lineHeight", "letterSpacing"] as const;
const SHAPE_STYLE = ["strokeColor", "backgroundColor", "fillStyle", "strokeWidth", "strokeStyle", "roughness", "opacity"] as const;

export function applyUpdates(elements: AxElement[], updates: readonly UpdateSpec[], ids: IdSource): EditResult & { undo: UpdateSpec[]; added: AxElement[] } {
  const canvas = new Canvas(elements);
  const missing = updates.filter((update) => !canvas.byId.has(update.id)).map((update) => update.id);
  if (missing.length) throw unknown(missing);
  const once = new Set<string>();
  for (const update of updates) {
    if (once.has(update.id)) throw new ToolError("INVALID_INPUT", `"${update.id}" appears twice in updates. Put all its changes in one entry.`);
    once.add(update.id);
    const element = canvas.byId.get(update.id)!;
    if (element.locked && update.locked !== false) {
      throw new ToolError("LOCKED", `${update.id} is locked on the canvas. Nothing was changed. If the user agrees, include "locked": false in its update.`);
    }
    if (Object.keys(update).length < 2) throw new ToolError("INVALID_INPUT", `The update for ${update.id} changes nothing.`);
    if ((update.x !== undefined && update.dx !== undefined) || (update.y !== undefined && update.dy !== undefined)) {
      throw new ToolError("INVALID_INPUT", `${update.id}: give either x/y or dx/dy, not both.`);
    }
  }

  const before = new Map(canvas.elements.map((element) => [element.id, element.version]));
  const heights = new Map(canvas.elements.map((element) => [element.id, element.height]));
  const added: AxElement[] = [];
  const undo: UpdateSpec[] = [];
  const warnings: string[] = [];
  const wires = canvas.elements.filter(isConnector);
  // Where captions sit on their connector, before anything moves.
  const captions = wires.flatMap((line) => canvas.tagsOn(line).map((tag) => ({ line, tag, at: along(pathOf(line), middle(tag)).at })));
  const courses = new Map(wires.map((line) => [line.id, pathOf(line)]));
  const spots = new Map(captions.map(({ tag }) => [tag.id, getElementBounds(tag)]));
  const moved = new Map<string, Point>();
  const reshaped = new Set<string>();
  const steered = new Set<string>();
  const reworded = new Set<string>();

  const heightsAsked = new Map<AxElement, number>();
  const extra: UpdateSpec[] = [];
  // What belongs to what is settled before anything changes size.
  const partsOf = new Map(updates.map(({ id }) => [id, canvas.parts(canvas.byId.get(id)!)]));

  for (const update of updates) {
    const element = canvas.byId.get(update.id)!;
    const back: UpdateSpec = { id: element.id };
    const words = partsOf.get(element.id)!.filter((part): part is TextElement => part.type === "text" && !part.containerId).sort((a, b) => a.y - b.y);
    const refuse = (problem: string): never => {
      throw new ToolError("INVALID_INPUT", `${element.id} (${element.type}): ${problem} Nothing was changed.`);
    };
    const connector = isConnector(element);
    const label = element.type === "text" ? element : canvas.boundLabel(element);
    const isLabel = element.type === "text" && element.containerId !== null && canvas.byId.has(element.containerId);

    // Position.
    const dx = update.dx ?? (update.x !== undefined ? update.x - getElementBounds(element).x1 : 0);
    const dy = update.dy ?? (update.y !== undefined ? update.y - getElementBounds(element).y1 : 0);
    if (dx || dy) {
      if (isLabel) refuse("this text is attached to a shape. Move the shape instead.");
      for (const other of company(canvas, element)) {
        if (moved.has(other.id) || (other !== element && once.has(other.id) && hasMove(updates, other.id))) continue;
        moved.set(other.id, { x: dx, y: dy });
      }
      back.dx = -dx;
      back.dy = -dy;
    }

    // Size and rotation.
    if (update.width !== undefined || update.height !== undefined) {
      if (isLabel) refuse("this text is attached to a shape. Resize the shape instead.");
      if (element.type === "text") {
        if (update.height !== undefined) refuse("the height of a text follows from its content; set width to wrap it.");
        // The way back is the old line breaks, not the old width.
        back.text = element.text;
        layoutText(element, element.originalText, update.width);
      } else {
        const next = { width: update.width ?? element.width, height: update.height ?? element.height };
        if (update.width !== undefined) back.width = Math.max(1, element.width);
        if (update.height !== undefined) back.height = Math.max(1, element.height);
        if (connector || element.type === "freedraw") {
          const drawn = element as LinearElement | FreedrawElement;
          const [sx, sy] = [element.width ? next.width / element.width : 1, element.height ? next.height / element.height : 1];
          mutateElement(drawn, { points: drawn.points.map(([x, y]) => [x * sx, y * sy]) } as Partial<LinearElement & FreedrawElement>);
          normalizePoints(drawn);
        } else {
          const narrower = next.width < element.width;
          mutateElement(element, next);
          if (update.height !== undefined) heightsAsked.set(element, next.height);
          if (narrower && element.type !== "frame") {
            for (const text of words) {
              if (once.has(text.id) || text.x + text.width <= element.x + element.width - 4) continue;
              extra.push({ id: text.id, text: text.originalText });
              rewordCard(canvas, element, text, text.originalText);
              reworded.add(element.id);
            }
          }
        }
      }
      reshaped.add(element.id);
    }
    if (update.path !== undefined) {
      if (!connector) refuse("only arrows and lines have a path.");
      if (dx || dy || back.width !== undefined || back.height !== undefined) refuse("path cannot be combined with moving or resizing it.");
      back.path = coursePath(courses.get(element.id)!);
      setPath(element as LinearElement, update.path.map(([x, y]) => ({ x, y })));
      mutateElement(element, {});
      steered.add(element.id);
    }
    if (update.angle !== undefined) {
      back.angle = element.angle;
      mutateElement(element, { angle: update.angle });
      reshaped.add(element.id);
    }

    // Words.
    if (update.text !== undefined) {
      if (connector || element.type === "freedraw" || element.type === "image") refuse("it has no text of its own.");
      if (element.type === "frame") refuse("use name for the title of a frame.");
      const value = update.text.trim() ? update.text : "";
      if (!value) refuse("text cannot be empty; delete the object instead.");
      const card = label ? cardOf(canvas, label) : element;
      const title = label ?? words[0];
      if (title) back.text = title.originalText;
      if (title && card && !title.containerId) {
        rewordCard(canvas, card, title, value);
        reworded.add(card.id);
        reshaped.add(card.id);
      } else if (label) {
        if (isLabel || element.type !== "text") mutateElement(label, { originalText: value, text: value });
        else layoutText(element as TextElement, value, update.width);
      } else {
        const sketch = new Sketch(ids);
        const created = sketch.label(element, value, { fontSize: update.fontSize ?? 20, fontFamily: update.fontFamily ?? "hand", ...(update.textColor ? { color: update.textColor } : {}) });
        mutateElement(element, {});
        added.push(created);
        warnings.push(`${element.id} had no label; a new one was attached (${created.id}).`);
      }
    }
    if (update.name !== undefined) {
      if (element.type !== "frame") refuse("only frames have a name.");
      const frame = element as Extract<AxElement, { type: "frame" }>;
      back.name = frame.name ?? "";
      mutateElement(frame, { name: update.name || null });
    }

    // Look.
    const textChanges: Partial<TextElement> = {};
    for (const field of TEXT_FIELDS) {
      const value = update[field];
      if (value === undefined) continue;
      if (!label && !added.some((text) => (text as TextElement).containerId === element.id)) refuse(`${field} needs an object with text.`);
      if (!label) continue;
      Object.assign(back, { [field]: label[field] ?? (field === "fontWeight" ? 400 : 0) });
      Object.assign(textChanges, { [field]: value });
    }
    if (update.textColor !== undefined && label) {
      back.textColor = label.strokeColor;
      textChanges.strokeColor = update.textColor;
    } else if (update.textColor !== undefined && !added.length) refuse("textColor needs an object with text.");
    const look: Partial<AxElement> = {};
    for (const field of SHAPE_STYLE) {
      const value = update[field];
      if (value === undefined) continue;
      if (element.type === "text" && field !== "strokeColor" && field !== "opacity") refuse(`${field} does not apply to text.`);
      Object.assign(back, { [field]: element[field] });
      Object.assign(look, { [field]: value });
    }
    if (update.rounded !== undefined) {
      back.rounded = element.roundness?.type === "round";
      look.roundness = update.rounded ? { type: "round" } : null;
    }
    if (update.startArrowhead !== undefined || update.endArrowhead !== undefined) {
      if (!connector) refuse("only arrows and lines have arrowheads.");
      const line = element as LinearElement;
      if (update.startArrowhead !== undefined) {
        back.startArrowhead = line.startArrowhead;
        Object.assign(look, { startArrowhead: update.startArrowhead });
      }
      if (update.endArrowhead !== undefined) {
        back.endArrowhead = line.endArrowhead;
        Object.assign(look, { endArrowhead: update.endArrowhead });
      }
    }
    if (update.locked !== undefined) {
      back.locked = element.locked;
      look.locked = update.locked;
    }
    if (Object.keys(look).length) mutateElement(element, look);
    if (label && label !== element && update.opacity !== undefined) textChanges.opacity = update.opacity;
    if (label && Object.keys(textChanges).length) {
      mutateElement(label, textChanges);
      if (label === element && !isLabel) layoutText(label, label.originalText);
    }
    undo.push(back);
  }
  for (const entry of extra) {
    const back = undo.find((other) => other.id === entry.id);
    if (back) back.text ??= entry.text;
    else undo.push(entry);
  }
  for (const [element, height] of heightsAsked) if (reworded.has(element.id)) mutateElement(element, { height });

  for (const [id, by] of moved) {
    const element = canvas.byId.get(id)!;
    mutateElement(element, { x: element.x + by.x, y: element.y + by.y });
  }

  // Labels follow their shape's new size, place and rotation.
  const now = [...elements, ...added];
  for (const element of canvas.elements) {
    const label = canvas.boundLabel(element);
    if (label && (reshaped.has(element.id) || label.version !== before.get(label.id))) layoutLabel(element, label);
    // A shape that grew to hold longer words has to shrink back on undo.
    const height = heights.get(element.id)!;
    if (element.height !== height && !reworded.has(element.id) && element.type !== "text" && !isConnector(element) && element.type !== "freedraw") {
      reshaped.add(element.id);
      const back = undo.find((entry) => entry.id === element.id);
      if (!back) undo.push({ id: element.id, height });
      else back.height ??= height;
    }
  }

  const followed = followConnectors(now, wires, moved, reshaped, steered, captions, warnings);
  // Ways are found anew on every move, so going back needs the old ones spelled out.
  for (const element of followed) {
    const back = undo.find((entry) => entry.id === element.id) ?? undo[undo.push({ id: element.id }) - 1];
    if (isConnector(element)) back.path = coursePath(courses.get(element.id)!);
    else {
      const spot = spots.get(element.id)!;
      delete back.dx;
      delete back.dy;
      back.x = round(spot.x1);
      back.y = round(spot.y1);
    }
  }

  const changed = [...canvas.elements.filter((element) => element.version !== before.get(element.id)), ...added];
  checkBounds(changed);
  const after = new Canvas(now);
  const objects = updates.map((update) => {
    const element = after.byId.get(update.id)!;
    return objectOf(element, { label: after.wording(element).label, parts: after.parts(element).map((part) => part.id) });
  });
  return { changed, objects, warnings, undo, added };
}

const round = (value: number) => Math.round(value * 100) / 100;

function coursePath(path: readonly Point[]): number[][] {
  return path.map((point) => [round(point.x), round(point.y)]);
}

function hasMove(updates: readonly UpdateSpec[], id: string): boolean {
  const update = updates.find((entry) => entry.id === id);
  return update !== undefined && (update.x !== undefined || update.y !== undefined || update.dx !== undefined || update.dy !== undefined);
}

function middle(element: AxElement): Point {
  const b = getElementBounds(element);
  return { x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 };
}

function checkBounds(elements: readonly AxElement[]): void {
  for (const element of elements) {
    if (Math.abs(element.x) > LIMITS.coordinate * 2 || Math.abs(element.y) > LIMITS.coordinate * 2) {
      throw new ToolError("INVALID_INPUT", `That would move ${element.id} off the usable canvas (±${LIMITS.coordinate}). Nothing was changed.`);
    }
  }
}

/** The app re-aims connectors only for its own drags, so a remote move has to do it here. */
function followConnectors(
  elements: readonly AxElement[],
  wires: readonly LinearElement[],
  moved: ReadonlyMap<string, Point>,
  reshaped: ReadonlySet<string>,
  steered: ReadonlySet<string>,
  captions: readonly { line: LinearElement; tag: AxElement; at: number }[],
  warnings: string[],
): AxElement[] {
  const byId = new Map(elements.map((element) => [element.id, element]));
  const touched = (id: string | undefined) => id !== undefined && (moved.has(id) || reshaped.has(id));
  const reroute: { line: LinearElement; from: AxElement; to: AxElement }[] = [];
  const followed = new Set<AxElement>();
  for (const line of wires) {
    if (steered.has(line.id)) continue;
    const [a, b] = [line.startBinding?.elementId, line.endBinding?.elementId];
    if (!touched(a) && !touched(b)) continue;
    const [da, db] = [a && moved.get(a), b && moved.get(b)];
    const own = moved.get(line.id);
    const steady = !(a && reshaped.has(a)) && !(b && reshaped.has(b));
    if (steady && da && db && da.x === db.x && da.y === db.y) {
      // Both ends went the same way: so does the line, bends and all.
      if (!own) {
        mutateElement(line, { x: line.x + da.x, y: line.y + da.y });
        followed.add(line);
      }
      continue;
    }
    followed.add(line);
    const [from, to] = [a ? byId.get(a) : undefined, b ? byId.get(b) : undefined];
    if (line.elbowed && from && to && !from.isDeleted && !to.isDeleted) reroute.push({ line, from, to });
    else refreshArrowBindings([line], elements);
  }
  if (reroute.length) {
    const router = new Router(obstacles(elements, reroute.flatMap(({ from, to }) => [from, to])), null);
    const again = new Set<AxElement>(reroute.map(({ line }) => line));
    for (const element of elements) if (!element.isDeleted && isConnector(element) && !again.has(element)) router.occupy(pathOf(element));
    for (const { line, from, to } of reroute) {
      const path = router.route(from.id, to.id, { both: line.startArrowhead !== "none" && line.endArrowhead !== "none" });
      if (path) {
        setPath(line, path);
        mutateElement(line, {});
      } else {
        refreshArrowBindings([line], elements);
        warnings.push(`No clear way was found for connector ${line.id}; check how it runs.`);
      }
    }
  }
  const carried: AxElement[] = [];
  for (const { line, tag, at } of captions) {
    if (!(followed.has(line) || steered.has(line.id)) || moved.has(tag.id)) continue;
    const spot = pointAlong(pathOf(line), at);
    const was = middle(tag);
    const by = { x: spot.x - was.x, y: spot.y - was.y };
    if (Math.abs(by.x) < 0.5 && Math.abs(by.y) < 0.5) continue;
    carried.push(tag);
    for (const element of [tag, ...elements.filter((other) => other.type === "text" && other.containerId === tag.id && !other.isDeleted)]) {
      mutateElement(element, { x: element.x + by.x, y: element.y + by.y });
    }
  }
  return [...followed, ...carried];
}

export interface DeleteResult extends EditResult {
  deleted: string[];
  loose: string[];
}

/** Tombstones, like the app's own delete, so other people's copies lose to it. */
export function deleteElements(elements: AxElement[], ids: readonly string[]): DeleteResult {
  const canvas = new Canvas(elements);
  const missing = ids.filter((id) => !canvas.byId.has(id));
  if (missing.length) throw unknown(missing);
  const doomed = new Set<AxElement>();
  for (const id of ids) {
    const element = canvas.byId.get(id)!;
    doomed.add(element);
    for (const part of canvas.parts(element)) doomed.add(part);
  }
  const locked = [...doomed].filter((element) => element.locked);
  if (locked.length) {
    throw new ToolError("LOCKED", `${locked[0].id} is locked on the canvas. Nothing was deleted. If the user agrees, unlock it first with axdraw_update_live ("locked": false).`);
  }
  const loose = canvas.elements
    .filter((element) => isConnector(element) && !doomed.has(element))
    .filter((line) => [(line as LinearElement).startBinding, (line as LinearElement).endBinding].some((binding) => binding && doomed.has(canvas.byId.get(binding.elementId)!)));
  const changed: AxElement[] = [];
  const objects = ids.map((id) => {
    const element = canvas.byId.get(id)!;
    return objectOf(element, { label: canvas.wording(element).label });
  });
  for (const element of doomed) {
    // A shape that keeps living must forget a label that is gone, or the app
    // would try to edit the erased one.
    const container = element.type === "text" && element.containerId ? canvas.byId.get(element.containerId) : undefined;
    if (container && !doomed.has(container)) {
      mutateElement(container, { boundElements: (container.boundElements ?? []).filter((entry) => entry.id !== element.id) });
      changed.push(container);
    }
    changed.push(mutateElement(element, { isDeleted: true }));
  }
  return { changed, objects, warnings: [], deleted: [...doomed].map((element) => element.id), loose: loose.map((line) => line.id) };
}

export function restoreElements(elements: AxElement[], ids: readonly string[]): EditResult & { restored: string[] } {
  const byId = new Map(elements.map((element) => [element.id, element]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) {
    throw new ToolError("UNKNOWN_IDS", `Cannot be restored, no longer kept by this canvas: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ", …" : ""}. Nothing was changed.`);
  }
  const changed: AxElement[] = [];
  const restored: string[] = [];
  for (const id of new Set(ids)) {
    const element = byId.get(id)!;
    if (!element.isDeleted) continue;
    changed.push(mutateElement(element, { isDeleted: false }));
    restored.push(id);
    const container = element.type === "text" && element.containerId ? byId.get(element.containerId) : undefined;
    if (container && !container.boundElements?.some((entry) => entry.id === id)) {
      mutateElement(container, { boundElements: [...(container.boundElements ?? []), { id, type: "text" }] });
      if (!changed.includes(container)) changed.push(container);
    }
  }
  const canvas = new Canvas(elements);
  const objects = restored
    .map((id) => byId.get(id)!)
    .filter((element) => !(element.type === "text" && element.containerId))
    .map((element) => objectOf(element, { label: canvas.wording(element).label }));
  return { changed, objects, warnings: [], restored };
}
