/**
 * Chalk colours.
 *
 * On a chalkboard every colour is a stick of chalk: dark ink is white chalk,
 * and each colour is its pale stick. Inverting the picture, as dark mode
 * does, gets the ink right but turns the pale fills people use (a pink
 * box, a light-blue circle) nearly black. So each shape is shown in mapped
 * colours instead — as a copy, the stored drawing never changes.
 */

import type { AxElement } from "../types";

const WHITE_CHALK = "#f3f1ea";
const CHALK_SUFFIX = "~chalk";

function parse(color: string): [number, number, number] | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
    return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16) / 255) as [number, number, number];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(color);
  if (rgb) return [Number(rgb[1]) / 255, Number(rgb[2]) / 255, Number(rgb[3]) / 255];
  return null;
}

function toHsl([r, g, b]: [number, number, number]): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

function hsl(h: number, s: number, l: number): string {
  return `hsl(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
}

const cache = new Map<string, string>();

/**
 * A colour as chalk. `fill` gives the softer, deeper tone of an area shaded
 * with the side of the stick, so writing in the same colour stays readable
 * on top of it.
 */
export function chalkColor(color: string, fill = false): string {
  if (!color || color === "transparent") return color;
  const key = `${fill ? "f" : "s"}${color}`;
  const known = cache.get(key);
  if (known) return known;
  const rgb = parse(color);
  let result = color;
  if (rgb) {
    const [h, s, l] = toHsl(rgb);
    if (s < 0.16) {
      // Greys, black and white are all the white stick; a shaded grey area
      // is white chalk rubbed thin.
      result = fill ? (l > 0.92 ? "hsl(48, 10%, 62%)" : "hsl(48, 6%, 36%)") : WHITE_CHALK;
    } else if (fill) {
      result = hsl(h, Math.min(0.45, s * 0.55), 0.3);
    } else {
      result = hsl(h, Math.min(0.78, Math.max(0.45, s)), Math.min(0.84, Math.max(0.74, l)));
    }
  }
  cache.set(key, result);
  return result;
}

const copies = new WeakMap<AxElement, { version: number; copy: AxElement }>();

/** The element as it is drawn on a chalkboard. Pictures are left alone. */
export function chalkElement(element: AxElement): AxElement {
  if (element.type === "image") return element;
  const known = copies.get(element);
  if (known && known.version === element.version) {
    // Geometry changes mid-gesture without a version bump: keep it current.
    return Object.assign(known.copy, element, {
      id: known.copy.id,
      strokeColor: known.copy.strokeColor,
      backgroundColor: known.copy.backgroundColor,
    });
  }
  const copy = {
    ...element,
    // Its own id, so sketchy shapes are cached apart from the plain ones.
    id: `${element.id}${CHALK_SUFFIX}`,
    strokeColor: chalkColor(element.strokeColor),
    backgroundColor: chalkColor(element.backgroundColor, true),
  } as AxElement;
  copies.set(element, { version: element.version, copy });
  return copy;
}

/** The cache id of an element's chalk copy. */
export function chalkId(id: string): string {
  return `${id}${CHALK_SUFFIX}`;
}
