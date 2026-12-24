/** What the tools accept. Unknown fields are refused, so typos surface. */

import * as z from "zod/v4";
import { HUES, isColor, isHue } from "./colors";
import { LIMITS } from "./limits";

const coordinate = z.number().min(-LIMITS.coordinate).max(LIMITS.coordinate);
const size = z.number().min(1).max(LIMITS.size);
const extent = z.number().min(-LIMITS.size).max(LIMITS.size);
const color = z
  .string()
  .max(32)
  .refine(isColor, { message: "Use a hex colour (#1971c2), a CSS colour name, or transparent" });
const accent = z
  .string()
  .max(32)
  .refine((value) => isHue(value) || /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value), {
    message: `Use one of ${HUES.join(", ")} or a hex colour such as #1971c2`,
  });
const localId = z
  .string()
  .regex(/^[A-Za-z0-9_.:-]{1,64}$/, "Use 1-64 letters, digits, _ . : or -");
export const objectId = z.string().regex(/^[A-Za-z0-9_.:~-]{1,80}$/, "Not an object ID");
const point = z.array(coordinate).length(2);

export const FONT_FAMILIES = ["hand", "normal", "code", "pretendard", "noto", "serif"] as const;
const FONT_WEIGHTS = [300, 400, 500, 700, 900] as const;
const ARROWHEADS = ["none", "arrow", "triangle", "triangle-outline", "dot", "bar", "diamond"] as const;

/** Look of one element; shared by drawing and editing. */
const styleFields = {
  strokeColor: color.optional().describe("Outline / line / text colour, e.g. #1971c2"),
  backgroundColor: color.optional().describe("Fill colour, e.g. #a5d8ff, or transparent"),
  fillStyle: z.enum(["solid", "hachure", "cross-hatch", "zigzag"]).optional(),
  strokeWidth: z.number().min(0.5).max(20).optional(),
  strokeStyle: z.enum(["solid", "dashed", "dotted"]).optional(),
  roughness: z.number().min(0).max(2).optional().describe("0 clean, 1 hand-drawn, 2 very rough"),
  opacity: z.number().min(0).max(100).optional(),
  rounded: z.boolean().optional().describe("Rounded corners; for a line or arrow, a smooth curve"),
  fontSize: z.number().min(6).max(300).optional(),
  fontFamily: z.enum(FONT_FAMILIES).optional().describe("hand = handwriting; pretendard, noto = clean Korean/Latin sans; serif; code"),
  fontWeight: z.union(FONT_WEIGHTS.map((w) => z.literal(w))).optional(),
  textAlign: z.enum(["left", "center", "right"]).optional(),
  textColor: color.optional().describe("Colour of a shape's label"),
  lineHeight: z.number().min(0.8).max(3).optional(),
  letterSpacing: z.number().min(-5).max(50).optional(),
  startArrowhead: z.enum(ARROWHEADS).optional(),
  endArrowhead: z.enum(ARROWHEADS).optional(),
  locked: z.boolean().optional(),
};

export const elementSchema = z.strictObject({
  type: z.enum(["rectangle", "ellipse", "diamond", "text", "line", "arrow", "freedraw", "frame"]),
  id: localId.optional().describe("Your own name for this element, so arrows and groups in this call can refer to it"),
  x: coordinate.optional().describe("Left edge. Optional only for an arrow/line that has from and to"),
  y: coordinate.optional().describe("Top edge; y grows downward"),
  width: extent.optional().describe("Shapes are sized to their label when omitted. For text: wrap at this width. For a line/arrow without points: how far it runs, may be negative"),
  height: extent.optional(),
  angle: z.number().min(-7).max(7).optional().describe("Rotation in radians, clockwise"),
  text: z.string().max(LIMITS.textChars).optional().describe("Content of a text element"),
  label: z.string().max(LIMITS.labelChars).optional().describe("Text inside a shape, attached to it"),
  points: z
    .array(point)
    .min(2)
    .max(LIMITS.pointsPerElement)
    .optional()
    .describe("arrow/line/freedraw: points relative to (x,y), first [0,0]. A line that returns to its first point is a closed, fillable polygon"),
  from: objectId.optional().describe("arrow/line: attach the start to this element (an id in this call, or an existing object ID)"),
  to: objectId.optional().describe("arrow/line: attach the end to this element"),
  route: z.enum(["straight", "elbow", "curve"]).optional().describe("How a from/to connector travels; elbow goes around shapes"),
  group: localId.optional().describe("Elements sharing a group name move together"),
  name: z.string().max(100).optional().describe("Title of a frame"),
  ...styleFields,
});
export type ElementSpec = z.infer<typeof elementSchema>;

const ROLES = ["start", "end", "step", "decision", "data", "ai", "external", "user", "note"] as const;

const nodeSchema = z.strictObject({
  id: localId,
  label: z.string().min(1).max(LIMITS.labelChars),
  detail: z.string().max(LIMITS.labelChars).optional().describe("Smaller second line: what it does, tools used, owner"),
  role: z.enum(ROLES).optional().describe("Picks a fitting shape and colour: decision = diamond, start/end = ellipse"),
  shape: z.enum(["rectangle", "ellipse", "diamond"]).optional(),
  group: localId.optional().describe("Zone this node sits in (architecture)"),
  parent: localId.optional().describe("mindmap: the node this one branches from; the root has none"),
  color: accent.optional().describe(`Accent: ${HUES.join(", ")} or a hex colour`),
  fill: color.optional(),
  stroke: color.optional(),
  text_color: color.optional(),
});

const edgeSchema = z.strictObject({
  from: localId,
  to: localId,
  label: z.string().max(80).optional().describe("Keep it short: 예, 아니오, REST"),
  line: z.enum(["solid", "dashed", "dotted"]).optional(),
  color: color.optional(),
  arrows: z.enum(["end", "both", "none"]).optional(),
});

export const diagramSchema = z.strictObject({
  kind: z.enum(["flowchart", "mindmap", "architecture", "process"]),
  title: z.string().max(200).optional(),
  subtitle: z.string().max(300).optional(),
  nodes: z.array(nodeSchema).min(1).max(LIMITS.diagramNodes),
  edges: z.array(edgeSchema).max(LIMITS.diagramEdges).optional().describe("process: steps are joined in order when omitted. mindmap: parent on nodes is enough"),
  groups: z
    .array(z.strictObject({ id: localId, label: z.string().min(1).max(100), color: accent.optional() }))
    .max(LIMITS.diagramGroups)
    .optional()
    .describe("architecture: titled zones"),
  direction: z.enum(["down", "right"]).optional().describe("Main reading direction. Default: down for flowchart/architecture, right for process"),
  style: z
    .strictObject({
      theme: z.enum(["pastel", "solid", "outline", "mono"]).optional().describe("Default pastel"),
      color: accent.optional().describe("One accent for every node instead of colour by role"),
      font: z.enum(FONT_FAMILIES).optional().describe("Default pretendard; hand for handwriting"),
      font_size: z.number().min(10).max(60).optional().describe("Node title size, default 18"),
      sketch: z.enum(["clean", "sketchy", "rough"]).optional().describe("Default sketchy, AXDraw's hand-drawn line"),
      fill_style: z.enum(["solid", "hachure", "cross-hatch", "zigzag"]).optional(),
      stroke_width: z.number().min(0.5).max(10).optional(),
      connectors: z.enum(["elbow", "straight", "curve"]).optional(),
      spacing: z.enum(["compact", "normal", "wide"]).optional(),
    })
    .optional(),
});
export type DiagramSpec = z.infer<typeof diagramSchema>;
export type DiagramNode = DiagramSpec["nodes"][number];
export type DiagramEdge = NonNullable<DiagramSpec["edges"]>[number];
export type DiagramStyle = NonNullable<DiagramSpec["style"]>;

export const elementsSchema = z
  .array(elementSchema)
  .min(1)
  .max(LIMITS.elementsPerCall)
  .describe("Elements placed by you, in scene coordinates (y grows downward). For flowcharts, mind maps, architecture and process maps prefer `diagram`, which lays itself out");

export const updateSchema = z.strictObject({
  id: objectId.describe("Existing object ID, from axdraw_read_drawing or an earlier result"),
  x: coordinate.optional(),
  y: coordinate.optional(),
  dx: coordinate.optional().describe("Move right by this much"),
  dy: coordinate.optional().describe("Move down by this much"),
  width: size.optional(),
  height: size.optional(),
  angle: z.number().min(-7).max(7).optional(),
  text: z.string().max(LIMITS.textChars).optional().describe("New text of a text element, or new label (a card's title) of a shape"),
  name: z.string().max(100).optional(),
  path: z.array(z.array(coordinate).length(2)).min(2).max(100).optional().describe("Arrows and lines: new course as [x, y] scene points from start to end"),
  ...styleFields,
});
export type UpdateSpec = z.infer<typeof updateSchema>;
export const updatesSchema = z.array(updateSchema).min(1).max(LIMITS.editsPerCall);
export const idsSchema = z.array(objectId).min(1).max(LIMITS.idsPerCall);
export const requestIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_.:-]{1,64}$/, "Use 1-64 letters, digits, _ . : or -")
  .describe("Optional. Repeating a call with the same value never draws twice; use a new value to draw another copy");

export const colorSchema = color;
