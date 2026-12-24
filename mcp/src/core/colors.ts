/** Colour input and the palettes diagrams are drawn with. */

import { EXTENDED_PALETTE } from "../../../src/constants";

const CSS_NAMES = new Set(
  ("aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse " +
    "chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta " +
    "darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet " +
    "deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green " +
    "greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan " +
    "lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey " +
    "lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen " +
    "mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive " +
    "olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple " +
    "rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey " +
    "snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen").split(" "),
);

/**
 * Colours end up inside SVG attributes when someone exports the canvas, so
 * nothing but a plain colour may pass.
 */
export function isColor(value: string): boolean {
  return value === "transparent" || /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value) || CSS_NAMES.has(value.toLowerCase());
}

export const HUES = ["red", "pink", "grape", "violet", "indigo", "blue", "cyan", "teal", "green", "lime", "yellow", "orange", "grey"] as const;
export type Hue = (typeof HUES)[number];

export function isHue(value: string): value is Hue {
  return (HUES as readonly string[]).includes(value);
}

function shade(hue: Hue, index: number): string {
  return EXTENDED_PALETTE[hue[0].toUpperCase() + hue.slice(1)][index];
}

type Rgb = [number, number, number];

export function parseHex(color: string): Rgb | null {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  if (short) return [1, 2, 3].map((i) => parseInt(short[i] + short[i], 16)) as Rgb;
  const long = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color);
  return long ? ([1, 2, 3].map((i) => parseInt(long[i], 16)) as Rgb) : null;
}

export function mix(a: string, b: string, amount: number): string {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return a;
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * amount).toString(16).padStart(2, "0")).join("")}`;
}

function luminance([r, g, b]: Rgb): number {
  const [x, y, z] = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * x + 0.7152 * y + 0.0722 * z;
}

export function contrast(a: string, b: string): number {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return 21;
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}

export const INK = "#1e1e1e";
export const INK_SOFT = "#495057";
export const PAPER = "#ffffff";

export function readableOn(fill: string): string {
  if (fill === "transparent" || !parseHex(fill)) return INK;
  return contrast(PAPER, fill) >= 4.5 ? PAPER : contrast(INK, fill) >= 4.5 ? INK : contrast(PAPER, fill) > contrast(INK, fill) ? PAPER : INK;
}

export interface Paint {
  fill: string;
  stroke: string;
  text: string;
  /** Secondary text on the same fill. */
  soft: string;
  /** Full-strength accent: badges, branch lines. */
  strong: string;
  /** Barely-there wash for zones behind nodes. */
  wash: string;
}

export type ThemeName = "pastel" | "solid" | "outline" | "mono";

/** `color` is a hue name or a hex colour chosen by the user. */
export function paintFor(color: Hue | string, theme: ThemeName): Paint {
  const hue = isHue(color) ? color : null;
  const base = hue ? shade(hue, 7) : parseHex(color) ? color : INK_SOFT;
  const tone = (light: number, index: number) => (hue ? shade(hue, index) : mix(base, PAPER, light));
  // Dark enough to read as a line and to carry white text.
  let strong = hue ? shade(hue, 8) : base;
  for (let i = 0; i < 12 && contrast(PAPER, strong) < 4.5; i++) strong = mix(strong, "#000000", 0.1);
  const wash = mix(tone(0.9, 0), PAPER, 0.35);
  switch (theme) {
    case "solid":
      return { fill: strong, stroke: mix(strong, "#000000", 0.25), text: PAPER, soft: "#f1f3f5", strong, wash };
    case "outline":
      return { fill: PAPER, stroke: strong, text: INK, soft: INK_SOFT, strong, wash };
    case "mono":
      return { fill: "#f1f3f5", stroke: "#343a40", text: INK, soft: INK_SOFT, strong: "#343a40", wash: "#f8f9fa" };
    default:
      return { fill: tone(0.8, 1), stroke: strong, text: INK, soft: INK_SOFT, strong, wash };
  }
}
