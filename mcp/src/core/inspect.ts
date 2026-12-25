/**
 * Reading a canvas: which elements belong together, what they say and how
 * they are connected. Works on drawings made here and by hand.
 */

import { getElementBounds } from "../../../src/element/bounds";
import { isBindableElement } from "../../../src/element/binding";
import type { AxElement, Bounds, LinearElement, Point, TextElement } from "../../../src/types";
import { boundsOf } from "./sketch";

const TEXT_SHOWN = 400;

export function isConnector(element: AxElement): element is LinearElement {
  return element.type === "arrow" || element.type === "line";
}

export function live(elements: readonly AxElement[]): AxElement[] {
  return elements.filter((element) => !element.isDeleted);
}

function inside(inner: Bounds, outer: Bounds, slack = 2): boolean {
  return inner.x1 >= outer.x1 - slack && inner.y1 >= outer.y1 - slack && inner.x2 <= outer.x2 + slack && inner.y2 <= outer.y2 + slack;
}

export function pathOf(line: LinearElement): Point[] {
  return line.points.map(([x, y]) => ({ x: line.x + x, y: line.y + y }));
}

/** Distance from a point to a path, and how far along (0–1) the nearest spot is. */
export function along(path: readonly Point[], p: Point): { distance: number; at: number } {
  const lengths = path.slice(1).map((point, i) => Math.hypot(point.x - path[i].x, point.y - path[i].y));
  const total = lengths.reduce((sum, length) => sum + length, 0) || 1;
  let best = { distance: Infinity, at: 0 };
  let walked = 0;
  lengths.forEach((length, i) => {
    const [a, b] = [path[i], path[i + 1]];
    const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / length ** 2)) : 0;
    const distance = Math.hypot(p.x - a.x - (b.x - a.x) * t, p.y - a.y - (b.y - a.y) * t);
    if (distance < best.distance) best = { distance, at: (walked + length * t) / total };
    walked += length;
  });
  return best;
}

export function pointAlong(path: readonly Point[], at: number): Point {
  const lengths = path.slice(1).map((point, i) => Math.hypot(point.x - path[i].x, point.y - path[i].y));
  let left = lengths.reduce((sum, length) => sum + length, 0) * at;
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i] >= left && lengths[i] > 0) {
      const t = left / lengths[i];
      return { x: path[i].x + (path[i + 1].x - path[i].x) * t, y: path[i].y + (path[i + 1].y - path[i].y) * t };
    }
    left -= lengths[i];
  }
  return path[path.length - 1];
}

export class Canvas {
  readonly elements: AxElement[];
  readonly byId: Map<string, AxElement>;
  private readonly bounds = new Map<string, Bounds>();
  private readonly labels = new Map<string, TextElement>();
  private readonly members = new Map<string, AxElement[]>();
  private readonly endpoints = new Set<string>();
  private tags: Map<string, AxElement[]> | null = null;

  constructor(all: readonly AxElement[]) {
    this.elements = live(all);
    this.byId = new Map(this.elements.map((element) => [element.id, element]));
    for (const element of this.elements) {
      if (element.type === "text" && element.containerId && this.byId.has(element.containerId)) this.labels.set(element.containerId, element);
      for (const group of element.groupIds) {
        const list = this.members.get(group);
        if (list) list.push(element);
        else this.members.set(group, [element]);
      }
      if (isConnector(element)) for (const binding of [element.startBinding, element.endBinding]) if (binding) this.endpoints.add(binding.elementId);
    }
  }

  boundsOf(element: AxElement): Bounds {
    let bounds = this.bounds.get(element.id);
    if (!bounds) this.bounds.set(element.id, (bounds = getElementBounds(element)));
    return bounds;
  }

  boundLabel(element: AxElement): TextElement | null {
    return this.labels.get(element.id) ?? null;
  }

  inGroup(group: string): readonly AxElement[] {
    return this.members.get(group) ?? [];
  }

  /**
   * What makes up one visual object besides the shape itself: its attached
   * label; for a card, the texts and badge grouped with it; for a connector,
   * the tag sitting on it; for a zone, its background and title.
   */
  parts(element: AxElement): AxElement[] {
    const parts: AxElement[] = [];
    const add = (part: AxElement | null) => {
      if (!part || part.id === element.id || parts.includes(part)) return;
      parts.push(part);
      add(this.boundLabel(part));
    };
    add(this.boundLabel(element));
    if (isConnector(element)) {
      for (const tag of this.tagsOn(element)) add(tag);
      return parts;
    }
    if (element.type === "text" || !element.groupIds.length) return parts;
    const own = this.boundsOf(element);
    const room = element.type === "frame" ? 2 : 24;
    const area = (b: Bounds) => (b.x2 - b.x1) * (b.y2 - b.y1);
    const mates = this.inGroup(element.groupIds[0]).filter(
      (other) => other !== element && !isConnector(other) && other.groupIds.length === element.groupIds.length && !this.endpoints.has(other.id),
    );
    const held = (other: AxElement) => {
      const b = this.boundsOf(other);
      return (area(b) < area(own) || element.type === "frame") && inside(b, own, room);
    };
    // One shape and its texts: a card, even where the words have outgrown it.
    const card = element.type !== "frame" && mates.every((other) => other.type === "text" || held(other));
    for (const other of mates) if ((card && other.type === "text") || held(other)) add(other);
    return parts;
  }

  /** Small labelled boxes and texts sitting on a connector: its captions. */
  tagsOn(line: LinearElement): AxElement[] {
    if (!this.tags) {
      this.tags = new Map();
      const lines = this.elements.filter(isConnector).map((element) => ({ element, path: pathOf(element) }));
      for (const element of this.elements) {
        if (this.endpoints.has(element.id) || element.locked) continue;
        const labelled = element.type === "text" ? !element.containerId : element.type === "rectangle" && this.boundLabel(element) !== null;
        const b = this.boundsOf(element);
        if (!labelled || b.y2 - b.y1 > 70 || b.x2 - b.x1 > 240) continue;
        const centre = { x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 };
        let best: { id: string; distance: number } | null = null;
        for (const { element: candidate, path } of lines) {
          const { distance } = along(path, centre);
          if (distance <= (element.type === "text" ? 18 : 6) && (!best || distance < best.distance)) best = { id: candidate.id, distance };
        }
        if (!best) continue;
        const list = this.tags.get(best.id);
        if (list) list.push(element);
        else this.tags.set(best.id, [element]);
      }
    }
    return this.tags.get(line.id) ?? [];
  }

  /** The words of an object: a title and, for cards, the smaller text below it. */
  wording(element: AxElement): { label: string; detail?: string } {
    if (element.type === "text") return { label: flat(element) };
    const own = this.boundLabel(element);
    if (own) return { label: flat(own) };
    if (isConnector(element)) {
      const words = this.tagsOn(element).map((tag) => (tag.type === "text" ? flat(tag) : flat(this.boundLabel(tag)!)));
      return { label: words.join(" / ") };
    }
    const named = element.type === "frame" ? (element.name ?? "").trim() : "";
    if (named) return { label: named };
    let texts = this.parts(element).filter((part): part is TextElement => part.type === "text" && !part.containerId);
    if (!texts.length && element.type !== "frame") {
      // Drawn by hand: text simply placed on top of a shape.
      const area = this.boundsOf(element);
      texts = this.elements.filter((other): other is TextElement => other.type === "text" && !other.containerId && inside(this.boundsOf(other), area));
      const others = this.elements.filter((other) => other !== element && other.type !== "text" && isBindableElement(other) && inside(this.boundsOf(other), area));
      texts = texts.filter((text) => !others.some((other) => inside(this.boundsOf(text), this.boundsOf(other))));
      if (others.length > 1) texts = texts.slice(0, 1);
    }
    if (!texts.length) return { label: "" };
    texts.sort((a, b) => a.y - b.y);
    const [first, ...rest] = texts;
    return { label: flat(first), ...(rest.length ? { detail: rest.map(flat).join(" ") } : {}) };
  }

  /** The shape a connector starts or ends at; for loose ends, the one it touches. */
  end(line: LinearElement, which: "start" | "end"): { element: AxElement; guessed: boolean } | null {
    const binding = which === "start" ? line.startBinding : line.endBinding;
    const bound = binding && this.byId.get(binding.elementId);
    if (bound) return { element: this.whole(bound), guessed: false };
    const path = pathOf(line);
    const tip = which === "start" ? path[0] : path[path.length - 1];
    let best: { element: AxElement; area: number } | null = null;
    for (const element of this.elements) {
      if (!isBindableElement(element) || element.type === "frame" || (element.type === "text" && element.containerId)) continue;
      const b = this.boundsOf(element);
      const reach = 22;
      if (tip.x < b.x1 - reach || tip.x > b.x2 + reach || tip.y < b.y1 - reach || tip.y > b.y2 + reach) continue;
      const area = (b.x2 - b.x1) * (b.y2 - b.y1);
      if (!best || area < best.area) best = { element, area };
    }
    return best ? { element: this.whole(best.element), guessed: true } : null;
  }

  /** The object a part belongs to, or the element itself. */
  whole(element: AxElement): AxElement {
    if (element.type === "text" && element.containerId) {
      const container = this.byId.get(element.containerId);
      if (container) return this.whole(container);
    }
    if (element.groupIds.length) {
      for (const other of this.inGroup(element.groupIds[0])) if (other !== element && other.type !== "text" && this.parts(other).includes(element)) return other;
    }
    return element;
  }
}

function flat(text: TextElement): string {
  const words = text.originalText || text.text;
  return words.replace(/\s*\n\s*/g, " ").trim().slice(0, TEXT_SHOWN);
}

export interface SeenObject {
  id: string;
  type: AxElement["type"];
  label?: string;
  detail?: string;
  part_ids?: string[];
  from?: string;
  to?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  group_ids?: string[];
  locked?: boolean;
  stroke?: string;
  fill?: string;
}

export interface Graph {
  nodes: { id: string; label: string; detail?: string; shape: string; zone?: string }[];
  edges: { from: string; to: string; label?: string; guessed?: boolean }[];
  zones: { id: string; label: string }[];
}

export interface Reading {
  total: number;
  bounds: Bounds;
  objects: SeenObject[];
  graph: Graph;
  more: number;
}

export interface ReadOptions {
  limit: number;
  offset: number;
  within?: Bounds;
  ids?: readonly string[];
}

export function read(all: readonly AxElement[], options: ReadOptions): Reading {
  const canvas = new Canvas(all);
  const partOf = new Set<string>();
  const parts = new Map<string, AxElement[]>();
  for (const element of canvas.elements) {
    if (partOf.has(element.id) && element.type === "text") continue;
    const list = canvas.parts(element);
    parts.set(element.id, list);
    for (const part of list) partOf.add(part.id);
  }
  const wholes = canvas.elements.filter((element) => !partOf.has(element.id));

  const seen = new Map<string, SeenObject>();
  const graph: Graph = { nodes: [], edges: [], zones: [] };
  const linked = new Set<string>();
  const wires: { line: LinearElement; from: string; to: string; guessed: boolean; label: string }[] = [];
  for (const line of wholes.filter(isConnector)) {
    const [a, b] = [canvas.end(line, "start"), canvas.end(line, "end")];
    if (!a || !b || a.element === b.element) continue;
    linked.add(a.element.id).add(b.element.id);
    // An arrow with a head only at its start points the other way.
    const reversed = line.startArrowhead !== "none" && line.endArrowhead === "none";
    const [from, to] = reversed ? [b.element.id, a.element.id] : [a.element.id, b.element.id];
    wires.push({ line, from, to, guessed: a.guessed || b.guessed, label: canvas.wording(line).label });
  }
  const zones = wholes.filter((element) => {
    if (linked.has(element.id) || (element.type !== "frame" && element.type !== "rectangle")) return false;
    const area = canvas.boundsOf(element);
    return wholes.filter((other) => other !== element && !isConnector(other) && other.type !== "text" && inside(canvas.boundsOf(other), area)).length > (element.type === "frame" ? 0 : 1);
  });
  const zoneOf = (element: AxElement) =>
    zones
      .filter((zone) => zone !== element && inside(canvas.boundsOf(element), canvas.boundsOf(zone)))
      .sort((a, b) => a.width * a.height - b.width * b.height)[0];

  for (const element of wholes) {
    const words = canvas.wording(element);
    const b = canvas.boundsOf(element);
    // Groups that only hold an object and its own words say nothing.
    const own = new Set([element, ...parts.get(element.id)!]);
    const shared = element.groupIds.filter((group) => canvas.inGroup(group).some((other) => !own.has(other)));
    const wire = isConnector(element) ? wires.find((entry) => entry.line === element) : undefined;
    seen.set(element.id, {
      id: element.id,
      type: element.type,
      ...(words.label ? { label: words.label } : {}),
      ...(words.detail ? { detail: words.detail } : {}),
      ...(parts.get(element.id)?.length ? { part_ids: parts.get(element.id)!.map((part) => part.id) } : {}),
      ...(wire ? { from: wire.from, to: wire.to } : {}),
      x: Math.round(b.x1),
      y: Math.round(b.y1),
      width: Math.round(b.x2 - b.x1),
      height: Math.round(b.y2 - b.y1),
      ...(element.angle ? { angle: Math.round(element.angle * 1000) / 1000 } : {}),
      ...(shared.length ? { group_ids: shared } : {}),
      ...(element.locked ? { locked: true } : {}),
      stroke: element.strokeColor,
      ...(element.backgroundColor !== "transparent" ? { fill: element.backgroundColor } : {}),
    });
    if (zones.includes(element)) graph.zones.push({ id: element.id, label: words.label });
    else if (!isConnector(element) && element.type !== "freedraw" && (linked.has(element.id) || (words.label && element.type !== "text"))) {
      const zone = zoneOf(element);
      graph.nodes.push({ id: element.id, label: words.label, ...(words.detail ? { detail: words.detail } : {}), shape: element.type, ...(zone ? { zone: zone.id } : {}) });
    }
  }
  for (const { from, to, label, guessed } of wires) graph.edges.push({ from, to, ...(label ? { label } : {}), ...(guessed ? { guessed } : {}) });

  let chosen = [...seen.values()];
  if (options.ids) {
    const wanted = new Set(options.ids);
    chosen = chosen.filter((object) => wanted.has(object.id) || object.part_ids?.some((id) => wanted.has(id)));
  }
  if (options.within) {
    const { x1, y1, x2, y2 } = options.within;
    chosen = chosen.filter((object) => object.x < x2 && object.x + object.width > x1 && object.y < y2 && object.y + object.height > y1);
  }
  const page = chosen.slice(options.offset, options.offset + options.limit);
  const shown = new Set(page.map((object) => object.id));
  if (options.ids || options.within || page.length < chosen.length) {
    graph.nodes = graph.nodes.filter((node) => shown.has(node.id));
    graph.edges = graph.edges.filter((edge) => shown.has(edge.from) || shown.has(edge.to));
    graph.zones = graph.zones.filter((zone) => shown.has(zone.id) || graph.nodes.some((node) => node.zone === zone.id));
  }
  return { total: seen.size, bounds: boundsOf(canvas.elements), objects: page, graph, more: Math.max(0, chosen.length - options.offset - page.length) };
}
