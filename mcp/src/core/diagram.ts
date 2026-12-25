/** Turns nodes and edges into a laid-out, styled drawing. */

import type { AxElement, FontFamily, Point } from "../../../src/types";
import { INK, INK_SOFT, paintFor, PAPER, readableOn, type Hue, type Paint, type ThemeName } from "./colors";
import { bend, HEAD, headAreas } from "./connect";
import { ToolError } from "./errors";
import { layeredLayout } from "./layered";
import { Router, type Box, type Flow } from "./route";
import type { DiagramEdge, DiagramNode, DiagramSpec } from "./schema";
import { fitStyle, objectOf, Sketch, tagSize, type Look, type TextLook } from "./sketch";
import { fitText, shapeSizeForLabel, type FittedText } from "./textfit";

/** Even sizes put every centre on a whole pixel, so connectors run dead straight. */
function even(size: { width: number; height: number }, least = 0): { width: number; height: number } {
  return { width: Math.ceil(size.width / 2) * 2, height: Math.ceil(Math.max(size.height, least) / 2) * 2 };
}

/** A label on one line would squash a diamond into a needle. */
function shapeFor(shape: "rectangle" | "ellipse" | "diamond", label: FittedText): { width: number; height: number } {
  const size = shapeSizeForLabel(shape, label, { x: PAD_X, y: PAD_Y });
  const flattest = shape === "diamond" ? 0.46 : shape === "ellipse" ? 0.34 : 0;
  return even(size, Math.max(48, size.width * flattest));
}

interface Settings {
  theme: ThemeName;
  font: FontFamily;
  size: number;
  roughness: number;
  fillStyle: NonNullable<Look["fillStyle"]>;
  strokeWidth: number;
  connectors: "elbow" | "straight" | "curve";
  scale: number;
  accent?: string;
}

type Role = NonNullable<DiagramNode["role"]>;

/** A node measured and dressed, waiting for a position. */
interface Visual {
  node: DiagramNode;
  shape: "rectangle" | "ellipse" | "diamond";
  paint: Paint;
  title: FittedText;
  titleLook: TextLook;
  detail: FittedText | null;
  detailLook: TextLook;
  /** Step number, process maps only. */
  badge: string | null;
  dashed: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  element?: AxElement;
}

const ROLE_HUE: Record<Role, Hue> = {
  start: "green",
  end: "grey",
  step: "blue",
  decision: "yellow",
  data: "teal",
  ai: "violet",
  external: "grey",
  user: "orange",
  note: "yellow",
};
const GROUP_HUES: Hue[] = ["indigo", "violet", "teal", "orange", "pink", "cyan", "green", "grape"];
const BRANCH_HUES: Hue[] = ["blue", "orange", "green", "grape", "cyan", "pink", "yellow", "indigo", "teal", "red"];
const STEP_HUES: Hue[] = ["violet", "indigo", "blue", "cyan", "teal", "green", "lime", "yellow", "orange", "red"];

const PAD_X = 18;
const PAD_Y = 14;
const CARD_PAD = 16;

function settingsFor(spec: DiagramSpec): Settings {
  const style = spec.style ?? {};
  const sketch = style.sketch ?? "sketchy";
  return {
    theme: style.theme ?? "pastel",
    font: style.font ?? "pretendard",
    size: style.font_size ?? 18,
    roughness: sketch === "clean" ? 0 : sketch === "rough" ? 2 : 1,
    fillStyle: style.fill_style ?? "solid",
    strokeWidth: style.stroke_width ?? (sketch === "clean" ? 2 : 1.5),
    connectors: style.connectors ?? (spec.kind === "mindmap" ? "curve" : "elbow"),
    scale: style.spacing === "compact" ? 0.75 : style.spacing === "wide" ? 1.4 : 1,
    ...(style.color ? { accent: style.color } : {}),
  };
}

/* ------------------------------------------------------------------ *
 * Checking the graph
 * ------------------------------------------------------------------ */

function checkGraph(spec: DiagramSpec): { nodes: DiagramNode[]; edges: DiagramEdge[] } {
  const ids = new Set<string>();
  for (const node of spec.nodes) {
    if (ids.has(node.id)) throw new ToolError("INVALID_INPUT", `Two nodes are both called "${node.id}". Node ids must be different.`);
    ids.add(node.id);
  }
  const groups = new Set((spec.groups ?? []).map((group) => group.id));
  for (const node of spec.nodes) {
    if (node.group && !groups.has(node.group)) throw new ToolError("INVALID_INPUT", `Node "${node.id}" is in group "${node.group}", which is not listed in groups.`);
    if (node.parent && !ids.has(node.parent)) throw new ToolError("INVALID_INPUT", `Node "${node.id}" has the unknown parent "${node.parent}".`);
    if (node.parent === node.id) throw new ToolError("INVALID_INPUT", `Node "${node.id}" is its own parent.`);
  }
  const edges = [...(spec.edges ?? [])];
  for (const edge of edges) {
    for (const end of [edge.from, edge.to]) {
      if (!ids.has(end)) throw new ToolError("INVALID_INPUT", `An edge refers to "${end}", which is not one of the nodes.`);
    }
    if (edge.from === edge.to) throw new ToolError("INVALID_INPUT", `Edge "${edge.from}" → itself is not supported. Describe the repetition in the node's detail instead.`);
  }
  if (spec.kind !== "mindmap") {
    // parent is a mind-map word, but its meaning is clear anywhere.
    for (const node of spec.nodes) {
      if (node.parent && !edges.some((edge) => edge.from === node.parent && edge.to === node.id)) edges.push({ from: node.parent, to: node.id });
    }
  }
  if (spec.kind === "process" && !edges.length) {
    for (let i = 1; i < spec.nodes.length; i++) edges.push({ from: spec.nodes[i - 1].id, to: spec.nodes[i].id });
  }
  return { nodes: spec.nodes, edges };
}

const START_WORDS = /^(시작|start|begin)/i;
const END_WORDS = /^(종료|끝|완료|end|finish|done)/i;

function roleOf(node: DiagramNode, edges: readonly DiagramEdge[], kind: DiagramSpec["kind"]): Role {
  if (node.role) return node.role;
  if (kind === "flowchart") {
    const out = edges.filter((edge) => edge.from === node.id);
    if (/[?？]\s*$/.test(node.label) || out.filter((edge) => edge.label).length > 1) return "decision";
    if (START_WORDS.test(node.label.trim())) return "start";
    if (END_WORDS.test(node.label.trim()) && !out.length) return "end";
  }
  return "step";
}

/* ------------------------------------------------------------------ *
 * Measuring
 * ------------------------------------------------------------------ */

function visualFor(
  node: DiagramNode,
  role: Role,
  hue: Hue | string,
  settings: Settings,
  options: { maxText?: number; badge?: string } = {},
): Visual {
  const own = node.color ?? settings.accent;
  const paint = { ...paintFor(own ?? hue, settings.theme) };
  if (node.fill) {
    paint.fill = node.fill;
    paint.text = readableOn(node.fill);
    paint.soft = paint.text === PAPER ? "#f1f3f5" : INK_SOFT;
  }
  if (node.stroke) paint.stroke = node.stroke;
  if (node.text_color) paint.text = paint.soft = node.text_color;
  const shape = node.shape ?? (role === "decision" ? "diamond" : role === "start" || role === "end" ? "ellipse" : "rectangle");
  const maxText = (options.maxText ?? (shape === "rectangle" ? 210 : shape === "diamond" ? 118 : 150)) * (settings.size / 18);
  const titleLook: TextLook = { fontSize: settings.size, fontFamily: settings.font, fontWeight: 700, color: paint.text };
  const detailLook: TextLook = { fontSize: Math.max(12, Math.round(settings.size * 0.78)), fontFamily: settings.font, fontWeight: 400, color: paint.soft, lineHeight: 1.35 };
  const card = shape === "rectangle" && Boolean(node.detail || options.badge);
  if (!card && node.detail) {
    // Diamonds and ellipses have one label; the detail joins it.
    const title = fitText(`${node.label}\n${node.detail}`, fitStyle({ ...titleLook, fontWeight: 500 }), maxText);
    const size = shapeFor(shape, title);
    return { node, shape, paint, title, titleLook: { ...titleLook, fontWeight: 500 }, detail: null, detailLook, badge: null, dashed: role === "note", x: 0, y: 0, ...size };
  }
  const title = fitText(node.label, fitStyle(titleLook), maxText);
  const detail = node.detail ? fitText(node.detail, fitStyle(detailLook), maxText) : null;
  const size = card
    ? even({
        width: Math.max(title.width, detail?.width ?? 0) + CARD_PAD * 2,
        height: title.height + (detail ? detail.height + 6 : 0) + CARD_PAD * 2 + (options.badge ? 10 : 0),
      })
    : shapeFor(shape, title);
  return {
    node,
    shape,
    paint,
    title,
    titleLook,
    detail,
    detailLook,
    badge: options.badge ?? null,
    dashed: role === "note" || role === "external",
    x: 0,
    y: 0,
    width: size.width,
    height: size.height,
  };
}

/** Boxes of one kind the same width line up into columns instead of a ragged pile. */
function evenWidths(visuals: readonly Visual[], least: number): void {
  const boxes = visuals.filter((visual) => visual.shape === "rectangle");
  if (!boxes.length) return;
  const width = Math.max(least, ...boxes.map((visual) => visual.width));
  for (const visual of boxes) visual.width = width;
}

/* ------------------------------------------------------------------ *
 * Drawing nodes and connectors
 * ------------------------------------------------------------------ */

function drawNode(sketch: Sketch, visual: Visual, settings: Settings, look: Look = {}): void {
  const { node, paint, title, detail, titleLook, detailLook } = visual;
  const card = visual.shape === "rectangle" && (detail !== null || visual.badge !== null);
  const groupIds = card ? [sketch.groupId(`node:${node.id}`)] : [];
  const element = sketch.shape(visual.shape, visual, {
    strokeColor: paint.stroke,
    backgroundColor: paint.fill,
    fillStyle: settings.fillStyle,
    strokeWidth: settings.strokeWidth,
    strokeStyle: visual.dashed ? "dashed" : "solid",
    roughness: settings.roughness,
    rounded: visual.shape === "rectangle",
    groupIds,
    ...look,
  });
  visual.element = element;
  sketch.register(node.id, element);
  const parts: string[] = [];
  if (!card) {
    parts.push(sketch.label(element, title.text, titleLook, { wrapped: true }).id);
  } else {
    const top = visual.badge ? 10 : 0;
    const block = title.height + (detail ? detail.height + 6 : 0);
    // Numbered cards stand in a row: their titles share a line, whatever the detail's length.
    let y = visual.badge ? visual.y + top + CARD_PAD : visual.y + (visual.height - block) / 2;
    const x = visual.x + CARD_PAD;
    parts.push(sketch.text({ x, y }, title.text, titleLook, { groupIds }).id);
    y += title.height + 6;
    if (detail) parts.push(sketch.text({ x, y }, detail.text, detailLook, { groupIds }).id);
    if (visual.badge) {
      const side = Math.round(settings.size * 1.9);
      const badge = sketch.shape(
        "ellipse",
        { x: visual.x + CARD_PAD - 4, y: visual.y - side / 2, width: side, height: side },
        { strokeColor: paint.strong, backgroundColor: paint.strong, roughness: Math.min(settings.roughness, 1), strokeWidth: 1, groupIds },
      );
      parts.push(badge.id, sketch.label(badge, visual.badge, { ...titleLook, fontSize: Math.round(settings.size * 0.85), color: PAPER }, { wrapped: true }).id);
    }
  }
  sketch.objects.push(objectOf(element, { key: node.id, label: node.label, parts }));
}

interface Wire {
  edge: DiagramEdge;
  points: Point[];
  /** Where its arrowheads are drawn. */
  heads: Region[];
}

const EDGE_COLOR = "#495057";

function drawConnectors(
  sketch: Sketch,
  visuals: ReadonlyMap<string, Visual>,
  edges: readonly DiagramEdge[],
  settings: Settings,
  flow: Flow,
  blocks: readonly { id: string; x: number; y: number; width: number; height: number }[] = [],
): void {
  const boxes: Box[] = [...visuals.values()].map((visual) => ({ id: visual.node.id, x: visual.x, y: visual.y, width: visual.width, height: visual.height, shape: visual.shape }));
  // Number badges stick out above their card.
  const extra = [...visuals.values()].filter((visual) => visual.badge).map((visual) => ({
    id: `${visual.node.id}#badge`,
    x: visual.x + CARD_PAD - 4,
    y: visual.y - settings.size,
    width: settings.size * 1.9,
    height: settings.size,
  }));
  const decisions = new Set([...visuals.values()].filter((visual) => visual.shape === "diamond").map((visual) => visual.node.id));
  const router = settings.connectors === "elbow" ? new Router(boxes, flow, { blocks: [...blocks, ...extra], decisions }) : null;
  const reach = (edge: DiagramEdge) => {
    const a = visuals.get(edge.from)!;
    const b = visuals.get(edge.to)!;
    return Math.abs(a.x + a.width / 2 - b.x - b.width / 2) + Math.abs(a.y + a.height / 2 - b.y - b.height / 2);
  };
  const wires: Wire[] = [];
  // Short hops first: they take the direct way and the long ones go around.
  const order = [...edges].sort((p, q) => reach(p) - reach(q));
  const drawn = new Map<DiagramEdge, AxElement>();
  let blocked = 0;
  for (const edge of order) {
    const from = visuals.get(edge.from)!;
    const to = visuals.get(edge.to)!;
    const color = edge.color ?? (settings.theme === "mono" ? "#343a40" : EDGE_COLOR);
    const look: Look = { strokeColor: color, strokeWidth: settings.strokeWidth + 0.25, strokeStyle: edge.line ?? "solid", roughness: Math.min(settings.roughness, 1) };
    const heads = { start: edge.arrows === "both" ? "arrow" : "none", end: edge.arrows === "none" ? "none" : "arrow" } as const;
    const points = router?.route(edge.from, edge.to, { labelled: Boolean(edge.label?.trim()), both: edge.arrows === "both" }) ?? null;
    if (router && !points) blocked++;
    const a = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
    const b = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
    const arrow = sketch.path("arrow", points ?? [a, b], look, { ...heads, elbowed: Boolean(points && points.length > 2) });
    sketch.bind(arrow, from.element!, to.element!, points !== null);
    if (settings.connectors === "curve") bend(arrow);
    drawn.set(edge, arrow);
    const path = arrow.points.map(([x, y]) => ({ x: arrow.x + x, y: arrow.y + y }));
    const areas = headAreas(path, heads.start, heads.end, arrow.strokeWidth);
    wires.push({ edge, points: path, heads: areas.map(({ x1, y1, x2, y2 }) => ({ x: x1, y: y1, width: x2 - x1, height: y2 - y1 })) });
  }
  if (blocked) sketch.warnings.push(`${blocked} connector(s) found no clear way around the shapes and run straight.`);
  drawTags(sketch, visuals, wires, settings, blocks);
  for (const edge of edges) {
    const arrow = drawn.get(edge)!;
    sketch.objects.push(objectOf(arrow, { key: `${edge.from}->${edge.to}`, ...(edge.label ? { label: edge.label } : {}) }));
  }
}

interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

function overlapArea(a: Region, b: Region): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function segmentHits(p: Point, q: Point, r: Region): boolean {
  return Math.max(p.x, q.x) > r.x && Math.min(p.x, q.x) < r.x + r.width && Math.max(p.y, q.y) > r.y && Math.min(p.y, q.y) < r.y + r.height;
}

/** Puts each edge label where it covers nothing else and is clearly on its own line. */
function drawTags(sketch: Sketch, visuals: ReadonlyMap<string, Visual>, wires: readonly Wire[], settings: Settings, blocks: readonly Region[]): void {
  const look: TextLook = { fontSize: Math.max(12, Math.round(settings.size * 0.75)), fontFamily: settings.font, fontWeight: 500, color: INK };
  const taken: Region[] = [...visuals.values(), ...blocks];
  for (const wire of wires) {
    const { label } = wire.edge;
    if (!label?.trim()) continue;
    const size = tagSize(label, look);
    let best: { at: Point; cost: number } | null = null;
    let walked = 0;
    const total = wire.points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point.x - wire.points[i].x, point.y - wire.points[i].y), 0);
    for (let i = 1; i < wire.points.length; i++) {
      const p = wire.points[i - 1];
      const q = wire.points[i];
      const length = Math.hypot(q.x - p.x, q.y - p.y);
      const extent = Math.abs(q.x - p.x) >= Math.abs(q.y - p.y) ? size.width : size.height;
      const near = (room: number) => Math.min(0.5, (extent / 2 + room) / Math.max(length, 1));
      for (const t of [0.5, 0.3, 0.7, near(12), near(HEAD + 12), 1 - near(HEAD + 12)]) {
        const at = { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t };
        const region = { x: at.x - size.width / 2 - 8, y: at.y - size.height / 2 - 8, width: size.width + 16, height: size.height + 16 };
        let cost = (walked + length * t) * 0.15 + Math.abs(walked + length * t - total / 2) * 0.1;
        cost += Math.max(0, extent + 34 - length) * 4;
        for (const other of taken) cost += overlapArea(region, other) > 0 ? 1500 + overlapArea(region, other) : 0;
        const tag = { x: at.x - size.width / 2, y: at.y - size.height / 2, ...size };
        for (const other of wires) {
          for (const head of other.heads) cost += (overlapArea(tag, head) / (head.width * head.height)) * 1200;
          if (other === wire) continue;
          for (let k = 1; k < other.points.length; k++) if (segmentHits(other.points[k - 1], other.points[k], region)) cost += 260;
        }
        if (!best || cost < best.cost) best = { at, cost };
      }
      walked += length;
    }
    if (!best) continue;
    const { box } = sketch.tag(best.at, label, look, { strokeColor: "#ced4da", roughness: Math.min(settings.roughness, 1) });
    taken.push(box);
  }
}

function drawTitle(sketch: Sketch, spec: DiagramSpec, settings: Settings, left: number, top: number): void {
  if (!spec.title && !spec.subtitle) return;
  const look: TextLook = { fontSize: Math.round(settings.size * 1.65), fontFamily: settings.font, fontWeight: 700 };
  const small: TextLook = { fontSize: Math.round(settings.size * 0.9), fontFamily: settings.font, color: INK_SOFT };
  const title = spec.title ? fitText(spec.title, fitStyle(look), 760) : null;
  const subtitle = spec.subtitle ? fitText(spec.subtitle, fitStyle(small), 760) : null;
  let y = top - 40 - (title?.height ?? 0) - (subtitle ? subtitle.height + 6 : 0);
  if (title) {
    const element = sketch.text({ x: left, y }, title.text, look);
    sketch.objects.push(objectOf(element, { key: "title", label: spec.title! }));
    y += title.height + 6;
  }
  if (subtitle) sketch.objects.push(objectOf(sketch.text({ x: left, y }, subtitle.text, small), { key: "subtitle", label: spec.subtitle! }));
}

/* ------------------------------------------------------------------ *
 * Flowchart
 * ------------------------------------------------------------------ */

function labelRoom(edges: readonly DiagramEdge[], settings: Settings, across: boolean): number {
  const look: TextLook = { fontSize: Math.max(12, Math.round(settings.size * 0.75)), fontFamily: settings.font, fontWeight: 500 };
  const sizes = edges.filter((edge) => edge.label?.trim()).map((edge) => tagSize(edge.label!, look));
  // A second arrowhead needs its own room beside the words.
  const second = edges.some((edge) => edge.label?.trim() && edge.arrows === "both") ? HEAD : 0;
  return Math.max(0, ...sizes.map((size) => (across ? size.width : size.height) + second));
}

/** A gap that follows the chosen spacing, except that words and arrowheads never get smaller. */
function gapFor(base: number, words: number, settings: Settings): number {
  return Math.round(base * settings.scale + words * Math.max(1, settings.scale));
}

function flowchart(sketch: Sketch, spec: DiagramSpec, nodes: DiagramNode[], edges: DiagramEdge[], settings: Settings): void {
  const direction = spec.direction ?? "down";
  const visuals = nodes.map((node) => {
    const role = roleOf(node, edges, spec.kind);
    return visualFor(node, role, ROLE_HUE[role], settings);
  });
  evenWidths(visuals, 150);
  const tags = labelRoom(edges, settings, direction === "right");
  const placed = layeredLayout(visuals.map((v) => ({ id: v.node.id, width: v.width, height: v.height })), edges, {
    direction,
    layerGap: gapFor(62, tags ? tags + (direction === "right" ? 10 : 4) : 0, settings),
    nodeGap: Math.round((direction === "down" ? 64 : 48) * settings.scale),
  });
  for (const visual of visuals) Object.assign(visual, placed.get(visual.node.id));
  finish(sketch, spec, visuals, edges, settings, direction);
}

function finish(sketch: Sketch, spec: DiagramSpec, visuals: Visual[], edges: DiagramEdge[], settings: Settings, flow: Flow, zones: Region[] = [], headers: Region[] = []): void {
  for (const visual of visuals) drawNode(sketch, visual, settings);
  drawConnectors(sketch, new Map(visuals.map((visual) => [visual.node.id, visual])), edges, settings, flow, headers.map((header, i) => ({ id: `header:${i}`, ...header })));
  const all = [...visuals, ...zones];
  drawTitle(sketch, spec, settings, Math.min(...all.map((r) => r.x)), Math.min(...all.map((r) => r.y)) - (visuals.some((v) => v.badge) ? 16 : 0));
}

/* ------------------------------------------------------------------ *
 * Architecture: zones laid out as one graph, nodes inside each zone
 * ------------------------------------------------------------------ */

const ZONE_PAD = 26;
const ZONE_HEAD = 50;

function architecture(sketch: Sketch, spec: DiagramSpec, nodes: DiagramNode[], edges: DiagramEdge[], settings: Settings): void {
  const direction = spec.direction ?? "down";
  const groups = spec.groups ?? [];
  const hueOf = new Map(groups.map((group, index) => [group.id, group.color ?? GROUP_HUES[index % GROUP_HUES.length]]));
  const visuals = new Map(
    nodes.map((node) => {
      const role = node.role ?? "step";
      const hue = node.role && !(node.group && node.role === "step") ? ROLE_HUE[role] : ((node.group && hueOf.get(node.group)) || "blue");
      return [node.id, visualFor(node, role, hue, settings, { maxText: 190 })];
    }),
  );
  const members = groups.map((group) => ({ id: `zone:${group.id}`, group, nodes: nodes.filter((node) => node.group === group.id) }));
  for (const { group, nodes: inside } of members) if (!inside.length) sketch.warnings.push(`Group "${group.id}" has no nodes and was left out.`);
  const zones = members.filter((member) => member.nodes.length);
  const loose = nodes.filter((node) => !node.group);
  const blockOf = new Map<string, string>();
  for (const zone of zones) for (const node of zone.nodes) blockOf.set(node.id, zone.id);
  for (const node of loose) blockOf.set(node.id, node.id);

  const inner = new Map<string, { width: number; height: number; at: Map<string, Point> }>();
  const arrange = (zone: (typeof zones)[number], order: readonly DiagramNode[]) => {
    const inside = order.map((node) => visuals.get(node.id)!);
    evenWidths(inside, 140);
    const links = edges.filter((edge) => blockOf.get(edge.from) === zone.id && blockOf.get(edge.to) === zone.id);
    let at: Map<string, Point>;
    if (links.length) {
      const tags = labelRoom(links, settings, direction === "down");
      at = layeredLayout(inside.map((v) => ({ id: v.node.id, width: v.width, height: v.height })), links, {
        direction: direction === "down" ? "right" : "down",
        layerGap: gapFor(48, tags ? tags + 16 : 0, settings),
        nodeGap: Math.round(30 * settings.scale),
      });
    } else {
      at = new Map();
      const perLine = inside.length <= 4 ? inside.length : Math.ceil(inside.length / Math.ceil(inside.length / 4));
      const gap = Math.round(32 * settings.scale);
      let main = 0;
      for (let start = 0; start < inside.length; start += perLine) {
        const line = inside.slice(start, start + perLine);
        const depth = Math.max(...line.map((v) => (direction === "down" ? v.height : v.width)));
        let cross = 0;
        for (const visual of line) {
          if (direction === "down") visual.height = visual.shape === "rectangle" ? depth : visual.height;
          at.set(visual.node.id, direction === "down" ? { x: cross, y: main + (depth - visual.height) / 2 } : { x: main + (depth - visual.width) / 2, y: cross });
          cross += (direction === "down" ? visual.width : visual.height) + gap;
        }
        main += depth + gap;
      }
    }
    const width = Math.max(...inside.map((v) => at.get(v.node.id)!.x + v.width));
    const height = Math.max(...inside.map((v) => at.get(v.node.id)!.y + v.height));
    const title = fitText(zone.group.label, fitStyle({ fontSize: settings.size, fontFamily: settings.font, fontWeight: 700 }), 10_000);
    inner.set(zone.id, { width: Math.max(width + ZONE_PAD * 2, title.width + ZONE_PAD * 2), height: height + ZONE_PAD + ZONE_HEAD, at });
  };
  evenWidths(loose.map((node) => visuals.get(node.id)!), 140);
  for (const zone of zones) arrange(zone, zone.nodes);

  const listed = [...new Set(nodes.map((node) => blockOf.get(node.id)!))];
  const outer = (order: readonly string[]) => {
    const links = edges.map((edge) => ({ from: blockOf.get(edge.from)!, to: blockOf.get(edge.to)! })).filter((edge) => edge.from !== edge.to);
    const tags = labelRoom(edges, settings, direction === "right");
    return layeredLayout(
      order.map((id) => {
        const zone = inner.get(id);
        const visual = visuals.get(id);
        return { id, width: zone?.width ?? visual!.width, height: zone?.height ?? visual!.height };
      }),
      links,
      { direction, layerGap: gapFor(70, tags ? tags + 8 : 0, settings), nodeGap: Math.round(56 * settings.scale) },
    );
  };
  const spread = (blocks: Map<string, Point>) => {
    for (const node of nodes) {
      const visual = visuals.get(node.id)!;
      const block = blocks.get(blockOf.get(node.id)!)!;
      const within = inner.get(blockOf.get(node.id)!);
      const at = within?.at.get(node.id);
      visual.x = block.x + (at ? at.x + ZONE_PAD : 0);
      visual.y = block.y + (at ? at.y + ZONE_HEAD : 0);
    }
  };
  // First in the order the caller listed things.
  spread(outer(listed));
  const middle = (v: Visual) => (direction === "down" ? v.x + v.width / 2 : v.y + v.height / 2);
  // Second look: inside a zone without its own flow, line nodes up with what they talk to.
  for (const zone of zones) {
    const own = edges.some((edge) => blockOf.get(edge.from) === zone.id && blockOf.get(edge.to) === zone.id);
    if (own || zone.nodes.length < 2) continue;
    const pull = new Map(
      zone.nodes.map((node, index) => {
        const near = edges.filter((edge) => edge.from === node.id || edge.to === node.id).map((edge) => visuals.get(edge.from === node.id ? edge.to : edge.from)!);
        return [node.id, near.length ? near.reduce((sum, v) => sum + middle(v), 0) / near.length : middle(visuals.get(node.id)!) + index * 0.01];
      }),
    );
    arrange(zone, [...zone.nodes].sort((a, b) => pull.get(a.id)! - pull.get(b.id)!));
  }
  // Zones side by side go in the order of the nodes they are wired to.
  const pulls = new Map(
    listed.map((id) => {
      const wired = edges.flatMap((edge) => {
        const [a, b] = [blockOf.get(edge.from)!, blockOf.get(edge.to)!];
        return a === b ? [] : a === id ? [middle(visuals.get(edge.to)!)] : b === id ? [middle(visuals.get(edge.from)!)] : [];
      });
      return [id, wired.length ? wired.reduce((sum, at) => sum + at, 0) / wired.length : 0];
    }),
  );
  const blocks = outer([...listed].sort((a, b) => pulls.get(a)! - pulls.get(b)!));
  // Zones in one row share their top and bottom edge.
  for (const zone of zones) {
    const at = blocks.get(zone.id)!;
    const size = inner.get(zone.id)!;
    const key = direction === "down" ? "height" : "width";
    const axis = direction === "down" ? "y" : "x";
    const row = zones.filter((other) => Math.abs(blocks.get(other.id)![axis] + inner.get(other.id)![key] / 2 - at[axis] - size[key] / 2) <= 1);
    const most = Math.max(...row.map((other) => inner.get(other.id)![key]));
    const start = Math.min(...row.map((other) => blocks.get(other.id)![axis]));
    for (const other of row) {
      inner.get(other.id)![key] = most;
      blocks.get(other.id)![axis] = start;
    }
  }
  spread(blocks);

  const regions: Region[] = [];
  const headers: Region[] = [];
  for (const zone of zones) {
    const at = blocks.get(zone.id)!;
    const size = inner.get(zone.id)!;
    const box = { x: at.x, y: at.y, width: size.width, height: size.height };
    const paint = paintFor(hueOf.get(zone.group.id)!, settings.theme === "solid" ? "pastel" : settings.theme);
    regions.push(box);
    // Background, frame and title are one group. The frame is what makes the
    // app carry the contents along when any part of the zone is dragged; its
    // own small grey caption is left blank in favour of the title.
    const groupIds = [sketch.groupId(`zone:${zone.group.id}`)];
    const back = sketch.shape("rectangle", box, { strokeColor: "transparent", backgroundColor: paint.wash, strokeWidth: 1, roughness: 0, groupIds });
    const frame = sketch.frame(box, " ", { groupIds });
    const look: TextLook = { fontSize: settings.size, fontFamily: settings.font, fontWeight: 700, color: paint.strong };
    const title = sketch.text({ x: at.x + ZONE_PAD, y: at.y + 16 }, zone.group.label, look, { groupIds });
    headers.push({ x: title.x, y: title.y, width: title.width, height: title.height });
    sketch.objects.push(objectOf(frame, { key: zone.group.id, label: zone.group.label, parts: [back.id, title.id] }));
  }
  finish(sketch, spec, [...visuals.values()], edges, settings, direction, regions, headers);
}

/* ------------------------------------------------------------------ *
 * Process map: numbered cards
 * ------------------------------------------------------------------ */

function process(sketch: Sketch, spec: DiagramSpec, nodes: DiagramNode[], edges: DiagramEdge[], settings: Settings): void {
  const follow = edges.length === nodes.length - 1 && edges.every((edge, i) => edge.from === nodes[i].id && edge.to === nodes[i + 1].id);
  const count = nodes.length;
  const span = Math.min(STEP_HUES.length, Math.max(count, 5));
  const visuals = nodes.map((node, index) => {
    const role = node.role ?? "step";
    const hue = node.role && node.role !== "step" ? ROLE_HUE[role] : STEP_HUES[Math.min(STEP_HUES.length - 1, Math.round((index * (span - 1)) / Math.max(1, count - 1)))];
    return visualFor({ ...node, ...(role === "decision" ? {} : { shape: node.shape ?? "rectangle" }) }, role, hue, settings, { maxText: 168, badge: String(index + 1) });
  });
  evenWidths(visuals, 170);
  if (!follow) {
    // Branches or loops: numbered cards, but placed by the arrows.
    const direction = spec.direction ?? "right";
    const tags = labelRoom(edges, settings, direction === "right");
    const placed = layeredLayout(visuals.map((v) => ({ id: v.node.id, width: v.width, height: v.height })), edges, {
      direction,
      layerGap: gapFor(64, tags ? tags + 10 : 0, settings),
      nodeGap: Math.round(60 * settings.scale),
    });
    for (const visual of visuals) Object.assign(visual, placed.get(visual.node.id));
    finish(sketch, spec, visuals, edges, settings, direction);
    return;
  }
  const height = Math.max(...visuals.map((visual) => visual.height));
  for (const visual of visuals) if (visual.shape === "rectangle") visual.height = height;
  const width = Math.max(...visuals.map((visual) => visual.width));
  const down = spec.direction === "down";
  const tags = labelRoom(edges, settings, !down);
  const gapX = gapFor(58, tags && !down ? tags + 6 : 0, settings);
  const gapY = gapFor(66, tags ? (down ? tags : 28) : 0, settings);
  // One row while it stays readable on a screen; longer ones snake, so the
  // next step is always right beside or right below.
  const perRow = down ? 1 : count <= 5 ? count : Math.ceil(count / Math.ceil(count / 4));
  visuals.forEach((visual, index) => {
    const row = Math.floor(index / perRow);
    const column = row % 2 ? perRow - 1 - (index % perRow) : index % perRow;
    visual.x = column * (width + gapX) + (width - visual.width) / 2;
    visual.y = row * (height + gapY) + (height - visual.height) / 2;
  });
  finish(sketch, spec, visuals, edges, settings, null);
}

/* ------------------------------------------------------------------ *
 * Mind map
 * ------------------------------------------------------------------ */

interface Branch {
  node: DiagramNode;
  depth: number;
  children: Branch[];
  visual: Visual;
  hue: Hue | string;
  side: 1 | -1;
  /** Height of the whole subtree. */
  span: number;
}

function mindTree(nodes: readonly DiagramNode[], edges: readonly DiagramEdge[]): { root: string; children: Map<string, string[]>; extra: DiagramEdge[] } {
  const parent = new Map<string, string>();
  for (const node of nodes) if (node.parent) parent.set(node.id, node.parent);
  /** Whether going up from `above` arrives at `child`. */
  const loops = (child: string, above: string) => {
    for (let at: string | undefined = above, i = 0; at !== undefined && i <= nodes.length; at = parent.get(at), i++) if (at === child) return true;
    return false;
  };
  for (const [child, above] of parent) {
    if (loops(child, above)) throw new ToolError("INVALID_INPUT", `The parents of "${child}" go round in a circle. A mind map needs one root without a parent.`);
  }
  const extra: DiagramEdge[] = [];
  for (const edge of edges) {
    if (parent.get(edge.to) === edge.from) continue;
    if (!parent.has(edge.to) && !loops(edge.to, edge.from)) parent.set(edge.to, edge.from);
    else extra.push(edge);
  }
  const roots = nodes.filter((node) => !parent.has(node.id));
  const size = (id: string): number => 1 + nodes.filter((node) => parent.get(node.id) === id).reduce((sum, node) => sum + size(node.id), 0);
  // Several loose trees: the biggest is the subject, the others become branches of it.
  const root = roots.reduce((a, b) => (size(b.id) > size(a.id) ? b : a), roots[0]).id;
  for (const other of roots) if (other.id !== root) parent.set(other.id, root);
  const children = new Map<string, string[]>(nodes.map((node) => [node.id, []]));
  for (const node of nodes) if (parent.has(node.id)) children.get(parent.get(node.id)!)!.push(node.id);
  return { root, children, extra };
}

function mindmap(sketch: Sketch, spec: DiagramSpec, nodes: DiagramNode[], edges: DiagramEdge[], settings: Settings): void {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const { root: rootId, children, extra } = mindTree(nodes, edges);
  const vertical = (depth: number) => Math.round((depth === 1 ? 26 : 14) * settings.scale);
  const build = (id: string, depth: number, hue: Hue | string): Branch => {
    const node = byId.get(id)!;
    const own = node.color ?? hue;
    const sized: Settings = {
      ...settings,
      size: depth === 0 ? Math.round(settings.size * 1.35) : depth === 1 ? settings.size : Math.max(12, Math.round(settings.size * 0.86)),
      // The subject and its main branches carry the colour; leaves stay light.
      theme: settings.theme === "pastel" && depth <= 1 ? "solid" : settings.theme === "solid" && depth > 1 ? "pastel" : settings.theme,
    };
    const role = depth === 0 ? "start" : "step";
    const visual = visualFor({ ...node, shape: node.shape ?? (depth === 0 ? "ellipse" : "rectangle") }, role, own, sized, { maxText: depth === 0 ? 220 : 190 });
    if (depth > 1) visual.titleLook = { ...visual.titleLook, fontWeight: 500 };
    if (depth > 1 && !visual.detail) visual.height = Math.max(36, Math.ceil((visual.title.height + 16) / 2) * 2);
    const kids = (children.get(id) ?? []).map((child, index) => build(child, depth + 1, depth === 0 ? BRANCH_HUES[index % BRANCH_HUES.length] : own));
    const stacked = kids.reduce((sum, kid) => sum + kid.span, 0) + Math.max(0, kids.length - 1) * vertical(depth + 1);
    return { node, depth, children: kids, visual, hue: own, side: 1, span: Math.max(visual.height, stacked) };
  };
  const root = build(rootId, 0, spec.style?.color ?? "indigo");

  // Clockwise from the top right, the two sides about equally tall.
  const main = root.children;
  let right = main;
  let left: Branch[] = [];
  if (main.length > 2) {
    const total = main.reduce((sum, branch) => sum + branch.span, 0);
    let sum = 0;
    let cut = 0;
    while (cut < main.length - 1 && sum + main[cut].span / 2 < total / 2) sum += main[cut++].span;
    right = main.slice(0, Math.max(1, cut));
    left = main.slice(Math.max(1, cut));
  }
  const gapX = (depth: number) => Math.round((depth === 1 ? 84 : 52) * settings.scale);
  const lay = (branches: readonly Branch[], side: 1 | -1, edgeX: number, centreY: number, depth: number) => {
    const height = branches.reduce((sum, branch) => sum + branch.span, 0) + Math.max(0, branches.length - 1) * vertical(depth);
    let y = centreY - height / 2;
    for (const branch of branches) {
      const { visual } = branch;
      branch.side = side;
      visual.x = Math.round(side === 1 ? edgeX + gapX(depth) : edgeX - gapX(depth) - visual.width);
      visual.y = Math.round(y + (branch.span - visual.height) / 2);
      lay(branch.children, side, side === 1 ? visual.x + visual.width : visual.x, visual.y + visual.height / 2, depth + 1);
      y += branch.span + vertical(depth);
    }
  };
  root.visual.x = -root.visual.width / 2;
  root.visual.y = -root.visual.height / 2;
  lay(right, 1, root.visual.width / 2, 0, 1);
  lay(left, -1, -root.visual.width / 2, 0, 1);

  const all: Branch[] = [];
  const collect = (branch: Branch) => {
    all.push(branch);
    branch.children.forEach(collect);
  };
  collect(root);
  for (const branch of all) drawNode(sketch, branch.visual, settings, branch.depth === 0 ? {} : { strokeWidth: branch.depth === 1 ? settings.strokeWidth : 1 });

  const links: { from: Branch; to: Branch }[] = all.flatMap((branch) => branch.children.map((child) => ({ from: branch, to: child })));
  for (const { from, to } of links) {
    const paint = paintFor(to.hue, settings.theme === "mono" ? "mono" : "pastel");
    const a = from.visual;
    const b = to.visual;
    const side = to.side;
    // Leave the subject spread along its flank, so branches fan out.
    const lean = from.depth === 0 ? Math.max(-0.8, Math.min(0.8, (b.y + b.height / 2) / Math.max(1, root.span / 2))) : 0;
    const y1 = a.y + a.height / 2 + lean * (a.height / 2) * 0.8;
    const reach = from.depth === 0 ? (a.width / 2) * Math.sqrt(Math.max(0, 1 - (lean * 0.8) ** 2)) : a.width / 2;
    const start = { x: a.x + a.width / 2 + side * (reach + 2), y: y1 };
    const end = { x: side === 1 ? b.x - 2 : b.x + b.width + 2, y: b.y + b.height / 2 };
    const look: Look = { strokeColor: paint.strong, strokeWidth: from.depth === 0 ? 3 : 2, roughness: Math.min(settings.roughness, 1) };
    const line = sketch.path("arrow", [start, end], look, { start: "none", end: "none" });
    sketch.bind(line, a.element!, b.element!, true);
    if (settings.connectors === "curve") bend(line);
    const label = edges.find((edge) => edge.from === from.node.id && edge.to === to.node.id)?.label?.trim();
    const parts: string[] = [];
    if (label) {
      const look: TextLook = { fontSize: Math.max(12, Math.round(settings.size * 0.75)), fontFamily: settings.font, fontWeight: 500, color: INK };
      const { box, text } = sketch.tag({ x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }, label, look, { strokeColor: paint.strong, roughness: 0 });
      parts.push(box.id, text.id);
    }
    sketch.objects.push(objectOf(line, { key: `${from.node.id}->${to.node.id}`, ...(label ? { label } : {}), parts }));
  }
  // Links across the tree: dashed, so the tree still reads as a tree.
  const across = extra.map((edge) => ({ ...edge, line: edge.line ?? ("dashed" as const) }));
  if (across.length) {
    drawConnectors(sketch, new Map(all.map((branch) => [branch.node.id, branch.visual])), across, { ...settings, connectors: "elbow" }, null);
  }
  drawTitle(sketch, spec, settings, Math.min(...all.map((b) => b.visual.x)), Math.min(...all.map((b) => b.visual.y)));
}

/* ------------------------------------------------------------------ */

export function drawDiagram(sketch: Sketch, spec: DiagramSpec): void {
  const { nodes, edges } = checkGraph(spec);
  const settings = settingsFor(spec);
  switch (spec.kind) {
    case "flowchart":
      return flowchart(sketch, spec, nodes, edges, settings);
    case "architecture":
      return architecture(sketch, spec, nodes, edges, settings);
    case "process":
      return process(sketch, spec, nodes, edges, settings);
    case "mindmap":
      return mindmap(sketch, spec, nodes, edges, settings);
  }
}
