/** Draws the elements a caller placed by hand. */

import type { AxElement, Bounds, FontFamily, Point } from "../../../src/types";
import { getElementBounds, normalizePoints } from "../../../src/element/bounds";
import { isBindableElement } from "../../../src/element/binding";
import { getContainerTextWidth } from "../../../src/element/text";
import { readableOn } from "./colors";
import { bend } from "./connect";
import { ToolError } from "./errors";
import { isConnector, pathOf, pointAlong } from "./inspect";
import { LIMITS } from "./limits";
import { Router, type Box } from "./route";
import type { ElementSpec } from "./schema";
import { boundsOf, fitStyle, objectOf, Sketch, tagSize, type Look, type TextLook } from "./sketch";
import { fitText, shapeSizeForLabel } from "./textfit";

type Linear = Extract<AxElement, { type: "arrow" | "line" }>;

const ROUTER_BOXES = 60;

function lookOf(spec: ElementSpec, sketch: Sketch): Look {
  return {
    ...(spec.strokeColor !== undefined ? { strokeColor: spec.strokeColor } : {}),
    ...(spec.backgroundColor !== undefined ? { backgroundColor: spec.backgroundColor } : {}),
    ...(spec.fillStyle ? { fillStyle: spec.fillStyle } : {}),
    ...(spec.strokeWidth !== undefined ? { strokeWidth: spec.strokeWidth } : {}),
    ...(spec.strokeStyle ? { strokeStyle: spec.strokeStyle } : {}),
    ...(spec.roughness !== undefined ? { roughness: spec.roughness } : {}),
    ...(spec.opacity !== undefined ? { opacity: spec.opacity } : {}),
    // Rectangles have always been rounded unless told otherwise.
    rounded: spec.rounded ?? spec.type === "rectangle",
    angle: spec.angle ?? 0,
    locked: spec.locked ?? false,
    groupIds: spec.group ? [sketch.groupId(`group:${spec.group}`)] : [],
  };
}

function textLookOf(spec: ElementSpec, color: string | undefined, font: FontFamily): TextLook {
  return {
    fontSize: spec.fontSize ?? 20,
    fontFamily: spec.fontFamily ?? font,
    fontWeight: spec.fontWeight ?? 400,
    lineHeight: spec.lineHeight ?? 1.25,
    letterSpacing: spec.letterSpacing ?? 0,
    ...(color ? { color } : {}),
    ...(spec.textAlign ? { align: spec.textAlign } : {}),
  };
}

function name(spec: ElementSpec, index: number): string {
  return spec.id ? `"${spec.id}"` : `elements[${index}] (${spec.type})`;
}

function refuse(spec: ElementSpec, index: number, problem: string): never {
  throw new ToolError("INVALID_INPUT", `${name(spec, index)}: ${problem}`);
}

/** Fields that mean nothing for this type are refused, not silently dropped. */
function checkFields(spec: ElementSpec, index: number): void {
  const linear = spec.type === "arrow" || spec.type === "line";
  if ((spec.from || spec.to || spec.route) && !linear) refuse(spec, index, "from, to and route only apply to arrow and line.");
  if (spec.points && !linear && spec.type !== "freedraw") refuse(spec, index, "points only apply to arrow, line and freedraw.");
  if (spec.name !== undefined && spec.type !== "frame") refuse(spec, index, "name only applies to frame. Use label for text inside a shape.");
  if (spec.text !== undefined && spec.type !== "text") refuse(spec, index, "text only applies to type text. Use label for text inside a shape.");
  if (spec.label !== undefined && (spec.type === "text" || spec.type === "freedraw" || spec.type === "frame")) {
    refuse(spec, index, `label does not apply to ${spec.type}.`);
  }
}

function position(spec: ElementSpec, index: number): Point {
  if (spec.x === undefined || spec.y === undefined) refuse(spec, index, "x and y are required.");
  return { x: spec.x, y: spec.y };
}

export interface BuildOptions {
  /** Font for elements that don't name one. */
  font: FontFamily;
  /** Canvas colour, so connector labels blend into it. */
  background: string;
}

export function drawElements(sketch: Sketch, specs: readonly ElementSpec[], options: BuildOptions): void {
  let points = 0;
  let chars = 0;
  for (const spec of specs) {
    points += spec.points?.length ?? 0;
    chars += (spec.text?.length ?? 0) + (spec.label?.length ?? 0);
  }
  if (points > LIMITS.pointsPerCall) throw new ToolError("TOO_LARGE", `One call may carry ${LIMITS.pointsPerCall} points in total; this one has ${points}.`);
  if (chars > LIMITS.textCharsPerCall) throw new ToolError("TOO_LARGE", `One call may carry ${LIMITS.textCharsPerCall} characters in total; this one has ${chars}.`);

  const made: { spec: ElementSpec; element: AxElement; parts: string[] }[] = [];
  const joined: { spec: ElementSpec; index: number; arrow: Linear }[] = [];
  let empty = 0;
  specs.forEach((spec, index) => {
    checkFields(spec, index);
    const look = lookOf(spec, sketch);
    const parts: string[] = [];
    let element: AxElement;
    switch (spec.type) {
      case "rectangle":
      case "ellipse":
      case "diamond": {
        const at = position(spec, index);
        if ((spec.width ?? 1) < 1 || (spec.height ?? 1) < 1) refuse(spec, index, "width and height of a shape must be at least 1.");
        const text = textLookOf(spec, spec.textColor ?? (spec.strokeColor && spec.strokeColor !== "transparent" && !spec.backgroundColor ? spec.strokeColor : undefined), options.font);
        const label = spec.label?.trim() ? spec.label : null;
        const box = { ...at, width: spec.width ?? 160, height: spec.height ?? 90 };
        if (label && (spec.width === undefined || spec.height === undefined)) {
          const limit = spec.width === undefined ? 260 : getContainerTextWidth({ type: spec.type, width: spec.width } as AxElement);
          const size = shapeSizeForLabel(spec.type, fitText(label, fitStyle(text), Math.max(8, limit)), { x: 18, y: 14 });
          box.width = spec.width ?? size.width;
          box.height = spec.height ?? size.height;
        }
        element = sketch.shape(spec.type, box, look);
        if (label) {
          parts.push(sketch.label(element, label, { ...text, color: text.color ?? readableOn(look.backgroundColor ?? "transparent") }).id);
          if (spec.height !== undefined && element.height > spec.height + 1) {
            sketch.warnings.push(`${name(spec, index)} was made ${Math.round(element.height - spec.height)} px taller to hold its label.`);
          }
        }
        break;
      }
      case "text": {
        const at = position(spec, index);
        if (!spec.text?.trim()) {
          empty++;
          return;
        }
        if ((spec.width ?? 1) < 1) refuse(spec, index, "width must be at least 1.");
        element = sketch.text(at, spec.text, textLookOf(spec, spec.strokeColor ?? spec.textColor, options.font), {
          ...(spec.width !== undefined ? { width: spec.width } : {}),
          angle: look.angle ?? 0,
          opacity: look.opacity ?? 100,
          groupIds: look.groupIds ?? [],
          locked: look.locked ?? false,
        });
        break;
      }
      case "frame": {
        const at = position(spec, index);
        if (!spec.width || !spec.height || spec.width < 1 || spec.height < 1) refuse(spec, index, "a frame needs width and height.");
        element = sketch.frame({ ...at, width: spec.width, height: spec.height }, spec.name ?? null, look);
        break;
      }
      case "freedraw": {
        const at = position(spec, index);
        if (!spec.points) refuse(spec, index, "a freedraw needs points.");
        element = sketch.freedraw(spec.points.map(([x, y]) => ({ x: at.x + x, y: at.y + y })), look);
        break;
      }
      default: {
        const both = Boolean(spec.from && spec.to);
        const placed = spec.points !== undefined || spec.width !== undefined || spec.height !== undefined;
        if (!both && !placed && (spec.from || spec.to)) refuse(spec, index, "give both from and to, or points for the loose end.");
        if (spec.from && spec.from === spec.to) refuse(spec, index, "from and to are the same element.");
        if (spec.type === "line" && (spec.from || spec.to)) {
          // The app binds only arrows; one without a head looks like a line.
          spec = { ...spec, type: "arrow", endArrowhead: spec.endArrowhead ?? "none" };
        }
        let line: Point[] = [{ x: 0, y: 0 }, { x: 1, y: 0 }];
        if (!both || placed) {
          const at = position(spec, index);
          line = (spec.points ?? [[0, 0], [spec.width ?? (spec.height === undefined ? 100 : 0), spec.height ?? 0]]).map(([x, y]) => ({ x: at.x + x, y: at.y + y }));
          if (line.every((p) => p.x === line[0].x && p.y === line[0].y)) refuse(spec, index, "all points are the same.");
        }
        const arrow = sketch.path(spec.type as "arrow" | "line", line, { ...look, rounded: spec.rounded ?? spec.route === "curve" }, {
          start: spec.startArrowhead ?? "none",
          end: spec.endArrowhead ?? (spec.type === "arrow" ? "arrow" : "none"),
          elbowed: spec.route === "elbow",
        }) as Linear;
        if (spec.from || spec.to) joined.push({ spec, index, arrow });
        element = arrow;
      }
    }
    sketch.register(spec.id, element);
    made.push({ spec, element, parts });
  });
  if (empty) sketch.warnings.push(`${empty} text element(s) without text were skipped.`);
  if (!made.length) throw new ToolError("INVALID_INPUT", "There is nothing to draw: every element was empty.");

  connect(sketch, joined);
  const taken = sketch
    .scene()
    .filter((element) => !element.isDeleted && element.type !== "frame" && !isConnector(element) && !(element.type === "text" && element.containerId))
    .map((element) => getElementBounds(element));
  for (const entry of made) {
    const { spec, element } = entry;
    if (spec.label?.trim() && (element.type === "arrow" || element.type === "line")) {
      const look = textLookOf({ ...spec, fontSize: spec.fontSize ?? 16 }, spec.textColor, options.font);
      const size = tagSize(spec.label, look);
      const line = getElementBounds(element);
      // What the whole connector lies in is background, not something in the way.
      const spot = captionSpot(element, size, taken.filter((b) => !contains(b, line)));
      const { box, text } = sketch.tag(spot, spec.label, look, {
        strokeColor: "transparent",
        backgroundColor: options.background,
        roughness: 0,
        groupIds: element.groupIds,
      });
      taken.push(getElementBounds(box));
      entry.parts.push(box.id, text.id);
    }
    sketch.objects.push(objectOf(element, { ...(spec.id ? { key: spec.id } : {}), label: spec.label ?? spec.text ?? spec.name ?? "", parts: entry.parts }));
  }
  reportOverlaps(sketch, made.map((entry) => entry.element), made.map((entry, i) => entry.spec.id ?? `${entry.spec.type} ${i + 1}`));
}

/** Halfway along a connector. */
export function middleOf(line: Linear): Point {
  const points = line.points.map(([x, y]) => ({ x: line.x + x, y: line.y + y }));
  let left = points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point.x - points[i].x, point.y - points[i].y), 0) / 2;
  for (let i = 1; i < points.length; i++) {
    const length = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    if (length >= left && length > 0) {
      const t = left / length;
      return { x: points[i - 1].x + (points[i].x - points[i - 1].x) * t, y: points[i - 1].y + (points[i].y - points[i - 1].y) * t };
    }
    left -= length;
  }
  return points[points.length - 1];
}

function boxOf(element: AxElement): Box {
  const b = getElementBounds(element);
  return {
    id: element.id,
    x: b.x1,
    y: b.y1,
    width: b.x2 - b.x1,
    height: b.y2 - b.y1,
    shape: !element.angle && (element.type === "ellipse" || element.type === "diamond") ? element.type : "rectangle",
  };
}

/** Shapes a connector has to go around; a box that holds others is background. */
export function obstacles(elements: readonly AxElement[], ends: readonly AxElement[]): Box[] {
  const solid = elements.filter(
    (element) => !element.isDeleted && element.type !== "frame" && isBindableElement(element) && !(element.type === "text" && element.containerId),
  );
  const boxes = solid.map(boxOf);
  const wanted = new Set(ends.map((element) => element.id));
  const area = boundsOf(ends);
  const cx = (area.x1 + area.x2) / 2;
  const cy = (area.y1 + area.y2) / 2;
  const holds = (outer: Box, inner: Box) =>
    outer !== inner && inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
  const near = boxes
    .map((box) => ({ box, distance: wanted.has(box.id) ? -1 : Math.max(Math.abs(box.x + box.width / 2 - cx) - (area.x2 - area.x1) / 2, Math.abs(box.y + box.height / 2 - cy) - (area.y2 - area.y1) / 2) }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, ROUTER_BOXES)
    .map((entry) => entry.box);
  return near.filter((box) => wanted.has(box.id) || !near.some((other) => holds(box, other))).filter(
    // Something lying inside an end point (its own label, an icon) blocks nothing.
    (box) => wanted.has(box.id) || !near.some((other) => wanted.has(other.id) && holds(other, box)),
  );
}

function connect(sketch: Sketch, joined: readonly { spec: ElementSpec; index: number; arrow: Linear }[]): void {
  const elbows = joined.filter(({ spec }) => spec.route === "elbow" && spec.from && spec.to && !spec.points);
  let router: Router | null = null;
  if (elbows.length) {
    const ends = [...new Set(elbows.flatMap(({ spec }) => [sketch.find(spec.from!), sketch.find(spec.to!)]))];
    router = new Router(obstacles(sketch.scene(), ends), null);
    const drawn = new Set<AxElement>(joined.map(({ arrow }) => arrow));
    for (const element of sketch.scene()) if (!element.isDeleted && isConnector(element) && !drawn.has(element)) router.occupy(pathOf(element));
  }
  // Straight and curved ones first: the ones that can go around have to know.
  const last = new Set(elbows);
  for (const { spec, arrow } of [...joined.filter((entry) => !last.has(entry)), ...elbows]) {
    const from = spec.from ? sketch.find(spec.from) : null;
    const to = spec.to ? sketch.find(spec.to) : null;
    const own = spec.points !== undefined;
    let routed = own;
    if (from && to && !own) {
      const path = spec.route === "elbow" && router ? router.route(from.id, to.id) : null;
      if (spec.route === "elbow" && !path) sketch.warnings.push(`No clear way was found from "${spec.from}" to "${spec.to}"; the connector runs straight.`);
      setPath(arrow, path ?? [centre(from), centre(to)]);
      routed = path !== null;
      arrow.elbowed = routed && arrow.points.length > 2;
    }
    sketch.bind(arrow, from, to, routed);
    if (spec.route === "curve" && !own) bend(arrow);
    if (router && !(spec.route === "elbow" && routed)) router.occupy(pathOf(arrow));
  }
}

/**
 * Where on a connector its words go: as near the middle as possible, clear of
 * the arrowheads, of other words and of the shapes around.
 */
function captionSpot(line: Linear, size: { width: number; height: number }, around: readonly Bounds[]): Point {
  const path = pathOf(line);
  const head = 34 + line.strokeWidth;
  const heads: Bounds[] = [];
  for (const [kind, tip, before] of [[line.startArrowhead, path[0], path[1]], [line.endArrowhead, path[path.length - 1], path[path.length - 2]]] as const) {
    if (kind === "none" || !kind) continue;
    const length = Math.hypot(before.x - tip.x, before.y - tip.y) || 1;
    const reach = Math.min(length / 2, head);
    const back = { x: tip.x + ((before.x - tip.x) / length) * reach, y: tip.y + ((before.y - tip.y) / length) * reach };
    heads.push({ x1: Math.min(tip.x, back.x) - 6, y1: Math.min(tip.y, back.y) - 6, x2: Math.max(tip.x, back.x) + 6, y2: Math.max(tip.y, back.y) + 6 });
  }
  const shared = (b: Bounds, x: number, y: number, slack: number) =>
    Math.max(0, Math.min(b.x2, x + size.width / 2 + slack) - Math.max(b.x1, x - size.width / 2 - slack)) *
    Math.max(0, Math.min(b.y2, y + size.height / 2 + slack) - Math.max(b.y1, y - size.height / 2 - slack));
  let best = { cost: Infinity, spot: middleOf(line) };
  for (let step = 0; step <= 40; step++) {
    const at = 0.5 + ((step % 2 ? 1 : -1) * Math.ceil(step / 2)) / 44;
    const spot = pointAlong(path, at);
    let cost = Math.abs(at - 0.5) * 100;
    for (const b of heads) cost += shared(b, spot.x, spot.y, 0);
    for (const b of around) cost += shared(b, spot.x, spot.y, 5);
    if (cost < best.cost) best = { cost, spot };
  }
  return best.spot;
}

function centre(element: AxElement): Point {
  return { x: element.x + element.width / 2, y: element.y + element.height / 2 };
}

export function setPath(arrow: Linear, points: readonly Point[]): void {
  arrow.x = points[0].x;
  arrow.y = points[0].y;
  arrow.points = points.map((point) => [point.x - points[0].x, point.y - points[0].y]);
  normalizePoints(arrow);
}

function overlaps(a: Bounds, b: Bounds): boolean {
  const slack = 2;
  return a.x1 + slack < b.x2 && b.x1 + slack < a.x2 && a.y1 + slack < b.y2 && b.y1 + slack < a.y2;
}

function contains(a: Bounds, b: Bounds): boolean {
  return a.x1 <= b.x1 && a.y1 <= b.y1 && a.x2 >= b.x2 && a.y2 >= b.y2;
}

/** Coordinates are the caller's choice; half-covered shapes rarely are. */
function reportOverlaps(sketch: Sketch, elements: readonly AxElement[], names: readonly string[]): void {
  const solid = elements
    .map((element, i) => ({ element, name: names[i], bounds: getElementBounds(element) }))
    .filter(({ element }) => element.type === "rectangle" || element.type === "ellipse" || element.type === "diamond" || element.type === "text");
  const found: string[] = [];
  for (let i = 0; i < solid.length && found.length < 6; i++) {
    for (let j = i + 1; j < solid.length && found.length < 6; j++) {
      const [a, b] = [solid[i], solid[j]];
      if (overlaps(a.bounds, b.bounds) && !contains(a.bounds, b.bounds) && !contains(b.bounds, a.bounds)) found.push(`${a.name} / ${b.name}`);
    }
  }
  if (found.length) sketch.warnings.push(`These overlap each other partly: ${found.slice(0, 5).join(", ")}${found.length > 5 ? ", …" : ""}. Move them apart if that was not intended.`);
}
