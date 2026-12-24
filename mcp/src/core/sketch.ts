/**
 * Collects the elements of one call. Everything is made by the app's own
 * factory and binding code, so what arrives on the canvas is what the app
 * would have produced itself: labels attached to their shape, connectors that
 * follow the shapes they join.
 */

import "./measure";
import { getElementBounds, normalizePoints } from "../../../src/element/bounds";
import { isBindableElement, refreshArrowBindings } from "../../../src/element/binding";
import {
  mutateElement,
  newFrameElement,
  newFreedrawElement,
  newLinearElement,
  newShapeElement,
  newTextElement,
} from "../../../src/element/factory";
import { getContainerTextWidth } from "../../../src/element/text";
import type {
  Arrowhead,
  AxElement,
  Bounds,
  FillStyle,
  FontFamily,
  ItemStyle,
  LinearElement,
  Point,
  StrokeStyle,
  TextAlign,
  TextElement,
} from "../../../src/types";
import { INK, PAPER, readableOn } from "./colors";
import { ToolError } from "./errors";
import type { IdSource } from "./ids";
import { fitText, WIDTH_SLACK, type TextStyle } from "./textfit";

export interface DrawnObject {
  id: string;
  /** The caller's own name for it, when one was given. */
  key?: string;
  type: AxElement["type"];
  label?: string;
  /** Other elements that belong to it: label text, card title, number badge. */
  part_ids?: string[];
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Look {
  strokeColor?: string;
  backgroundColor?: string;
  fillStyle?: FillStyle;
  strokeWidth?: number;
  strokeStyle?: StrokeStyle;
  roughness?: number;
  opacity?: number;
  rounded?: boolean;
  angle?: number;
  locked?: boolean;
  groupIds?: string[];
}

export interface TextLook {
  fontSize: number;
  fontFamily: FontFamily;
  fontWeight?: number;
  lineHeight?: number;
  letterSpacing?: number;
  color?: string;
  align?: TextAlign;
}

const BINDING_GAP = 6;

export function itemStyle(look: Look, text?: TextLook): ItemStyle {
  return {
    strokeColor: look.strokeColor ?? INK,
    backgroundColor: look.backgroundColor ?? "transparent",
    fillStyle: look.fillStyle ?? "solid",
    strokeWidth: look.strokeWidth ?? 2,
    strokeStyle: look.strokeStyle ?? "solid",
    roughness: look.roughness ?? 1,
    opacity: look.opacity ?? 100,
    roundness: look.rounded ? { type: "round" } : null,
    fontSize: text?.fontSize ?? 20,
    fontFamily: text?.fontFamily ?? "hand",
    fontWeight: text?.fontWeight ?? 400,
    textAlign: text?.align ?? "left",
    lineHeight: text?.lineHeight ?? 1.25,
    letterSpacing: text?.letterSpacing ?? 0,
    startArrowhead: "none",
    endArrowhead: "arrow",
    elbowed: false,
  };
}

export function fitStyle(text: TextLook): TextStyle {
  return {
    fontSize: text.fontSize,
    fontFamily: text.fontFamily,
    fontWeight: text.fontWeight ?? 400,
    lineHeight: text.lineHeight ?? 1.25,
    letterSpacing: text.letterSpacing ?? 0,
  };
}

/** The wobble of a shape should not change when a request is repeated. */
function seedFrom(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return (hash >>> 0) % (2 ** 31 - 1);
}

export function objectOf(element: AxElement, extra: { key?: string; label?: string; parts?: string[] } = {}): DrawnObject {
  const bounds = getElementBounds(element);
  return {
    id: element.id,
    ...(extra.key ? { key: extra.key } : {}),
    type: element.type,
    ...(extra.label ? { label: extra.label } : {}),
    ...(extra.parts?.length ? { part_ids: extra.parts } : {}),
    x: Math.round(bounds.x1),
    y: Math.round(bounds.y1),
    width: Math.round(bounds.x2 - bounds.x1),
    height: Math.round(bounds.y2 - bounds.y1),
  };
}

export class Sketch {
  readonly elements: AxElement[] = [];
  readonly objects: DrawnObject[] = [];
  readonly warnings: string[] = [];
  /** Existing elements that had to learn about a new connector. */
  readonly touched = new Map<string, AxElement>();
  readonly keys = new Map<string, AxElement>();
  private readonly groups = new Map<string, string>();
  private readonly existing: Map<string, AxElement>;
  readonly ids: IdSource;

  constructor(ids: IdSource, existing: readonly AxElement[] = []) {
    this.ids = ids;
    this.existing = new Map(existing.filter((element) => !element.isDeleted).map((element) => [element.id, element]));
  }

  adopt<T extends AxElement>(element: T): T {
    element.id = this.ids.next();
    element.seed = seedFrom(element.id);
    this.elements.push(element);
    return element;
  }

  groupId(name: string): string {
    let id = this.groups.get(name);
    if (!id) this.groups.set(name, (id = this.ids.next()));
    return id;
  }

  register(key: string | undefined, element: AxElement): void {
    if (!key) return;
    if (this.keys.has(key)) throw new ToolError("INVALID_INPUT", `Two elements are both called "${key}". Every id in a call must be different.`);
    this.keys.set(key, element);
  }

  /** An element by the caller's own name, or an existing object by its ID. */
  find(name: string): AxElement {
    const own = this.keys.get(name);
    if (own) return own;
    const touched = this.touched.get(name);
    if (touched) return touched;
    const existing = this.existing.get(name);
    if (!existing) {
      throw new ToolError("UNKNOWN_IDS", `Nothing is called "${name}": it is neither an id in this call nor an object on the canvas.`);
    }
    return existing;
  }

  /** Everything on the canvas once this call is applied. */
  scene(): AxElement[] {
    return [...[...this.existing.values()].map((element) => this.touched.get(element.id) ?? element), ...this.elements];
  }

  /** For changing an existing element: works on a copy, remembered as touched. */
  private editable(element: AxElement): AxElement {
    if (!this.existing.has(element.id) || this.touched.has(element.id)) return element;
    const copy = structuredClone(element);
    this.touched.set(copy.id, copy);
    return copy;
  }

  shape(type: "rectangle" | "ellipse" | "diamond", box: { x: number; y: number; width: number; height: number }, look: Look): AxElement {
    const element = newShapeElement(type, { ...box, style: itemStyle(look), angle: look.angle ?? 0, groupIds: look.groupIds ?? [] });
    element.locked = look.locked ?? false;
    return this.adopt(element);
  }

  frame(box: { x: number; y: number; width: number; height: number }, name: string | null, look: Look = {}): AxElement {
    const element = newFrameElement({ ...box, style: itemStyle(look), angle: look.angle ?? 0, groupIds: look.groupIds ?? [] });
    element.name = name;
    element.locked = look.locked ?? false;
    return this.adopt(element);
  }

  /** Text centred in a shape and attached to it, as if typed there. */
  label(container: AxElement, value: string, text: TextLook, options: { wrapped?: boolean } = {}): TextElement {
    // In the app a click on a label takes hold of the words alone, and a drag
    // would pull them out of their shape. Grouped, the two stay together.
    if (!container.groupIds.length) container.groupIds = [this.ids.next()];
    const width = getContainerTextWidth(container);
    const fitted = options.wrapped ? null : fitText(value, fitStyle(text), Math.max(8, width));
    const content = fitted ? fitted.text : value;
    const lines = content.split("\n").length;
    const height = lines * text.fontSize * (text.lineHeight ?? 1.25);
    if (container.height < height + 10) {
      // The app would grow the shape the moment it loads; do it now so that
      // nothing below it is overlapped unexpectedly.
      container.height = Math.ceil(height + 10);
    }
    const element = newTextElement({
      x: container.x + (container.width - width) / 2,
      y: container.y + (container.height - height) / 2,
      width,
      height,
      style: itemStyle(
        { strokeColor: text.color ?? readableOn(container.backgroundColor), opacity: container.opacity, groupIds: container.groupIds },
        { ...text, align: text.align ?? "center" },
      ),
      angle: container.angle,
      groupIds: [...container.groupIds],
      text: content,
      containerId: container.id,
      verticalAlign: "middle",
      autoResize: false,
    });
    element.roundness = null;
    element.locked = container.locked;
    container.boundElements = [...(container.boundElements ?? []), { id: "", type: "text" }];
    this.adopt(element);
    container.boundElements[container.boundElements.length - 1].id = element.id;
    return element;
  }

  /** Free text. `x` is the left edge of the box it is aligned in. */
  text(at: Point, value: string, text: TextLook, options: { width?: number; angle?: number; opacity?: number; groupIds?: string[]; locked?: boolean } = {}): TextElement {
    const fitted = fitText(value, fitStyle(text), options.width ?? Infinity);
    // The app sizes free text to its content, so alignment inside a wider box
    // has to be turned into a position. Its own measure has no slack in it.
    const natural = fitted.width / WIDTH_SLACK;
    const room = options.width ? options.width - natural : 0;
    const shift = text.align === "center" ? room / 2 : text.align === "right" ? room : 0;
    const element = newTextElement({
      x: at.x + shift,
      y: at.y,
      width: natural,
      height: fitted.height,
      style: itemStyle({ strokeColor: text.color ?? INK, opacity: options.opacity ?? 100 }, text),
      angle: options.angle ?? 0,
      groupIds: options.groupIds ?? [],
      text: fitted.text,
    });
    element.roundness = null;
    element.locked = options.locked ?? false;
    return this.adopt(element);
  }

  path(
    type: "line" | "arrow",
    points: readonly Point[],
    look: Look,
    options: { start?: Arrowhead; end?: Arrowhead; elbowed?: boolean } = {},
  ): LinearElement {
    const [first] = points;
    const element = newLinearElement(type, {
      x: first.x,
      y: first.y,
      style: itemStyle(look),
      angle: look.angle ?? 0,
      groupIds: look.groupIds ?? [],
      points: points.map((point) => [point.x - first.x, point.y - first.y]),
    });
    element.startArrowhead = options.start ?? "none";
    element.endArrowhead = options.end ?? (type === "arrow" ? "arrow" : "none");
    element.elbowed = options.elbowed ?? false;
    element.locked = look.locked ?? false;
    normalizePoints(element);
    return this.adopt(element);
  }

  freedraw(points: readonly Point[], look: Look): AxElement {
    const [first] = points;
    const element = newFreedrawElement({ x: first.x, y: first.y, style: itemStyle(look), angle: look.angle ?? 0, groupIds: look.groupIds ?? [], simulatePressure: true });
    element.points = points.map((point) => [point.x - first.x, point.y - first.y]);
    element.backgroundColor = look.backgroundColor ?? "transparent";
    element.locked = look.locked ?? false;
    normalizePoints(element);
    return this.adopt(element);
  }

  /** Attaches a connector to shapes. Without `routed`, the app's own aiming places the ends. */
  bind(arrow: LinearElement, from: AxElement | null, to: AxElement | null, routed: boolean): void {
    for (const [end, target] of [["start", from], ["end", to]] as const) {
      if (!target) continue;
      if (!isBindableElement(target)) {
        throw new ToolError("INVALID_INPUT", `A connector can attach to shapes, text, images and frames, not to a ${target.type}.`);
      }
      const shape = this.editable(target);
      const binding = { elementId: shape.id, focus: 0, gap: BINDING_GAP };
      if (end === "start") arrow.startBinding = binding;
      else arrow.endBinding = binding;
      const bound = shape.boundElements ?? [];
      if (!bound.some((entry) => entry.id === arrow.id)) {
        const next = [...bound, { id: arrow.id, type: "arrow" as const }];
        if (this.touched.has(shape.id)) mutateElement(shape, { boundElements: next });
        else shape.boundElements = next;
      }
    }
    if (!routed) refreshArrowBindings([arrow], [from, to].filter((element): element is AxElement => element !== null));
  }

  /** A small tag on a connector; its own fill keeps the line from running through the words. */
  tag(center: Point, value: string, text: TextLook, look: Look): { box: AxElement; text: TextElement } {
    const size = tagSize(value, text);
    const box = this.shape(
      "rectangle",
      { x: Math.round(center.x - size.width / 2), y: Math.round(center.y - size.height / 2), width: size.width, height: size.height },
      { strokeWidth: 1, backgroundColor: PAPER, rounded: true, ...look },
    );
    return { box, text: this.label(box, value, text) };
  }

  /** Moves everything drawn in this call. */
  shift(dx: number, dy: number): void {
    if (!dx && !dy) return;
    for (const element of this.elements) {
      element.x += dx;
      element.y += dy;
    }
    for (const object of this.objects) {
      object.x += Math.round(dx);
      object.y += Math.round(dy);
    }
  }

  bounds(): Bounds {
    return boundsOf(this.elements);
  }
}

export function tagSize(value: string, text: TextLook): { width: number; height: number } {
  const fitted = fitText(value, fitStyle(text), 150);
  return { width: fitted.width + 22, height: Math.ceil(fitted.height + 10) };
}

export function boundsOf(elements: readonly AxElement[]): Bounds {
  let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const element of elements) {
    if (element.isDeleted) continue;
    const b = getElementBounds(element);
    x1 = Math.min(x1, b.x1);
    y1 = Math.min(y1, b.y1);
    x2 = Math.max(x2, b.x2);
    y2 = Math.max(y2, b.y2);
  }
  return x1 === Infinity ? { x1: 0, y1: 0, x2: 0, y2: 0 } : { x1, y1, x2, y2 };
}
