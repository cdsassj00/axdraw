/** Stands in for the canvas text measurer, so src/element/text.ts runs unchanged. */

import { FONT_STACKS } from "../../../src/constants";
import { setMeasureContext } from "../../../src/element/text";
import type { FontFamily } from "../../../src/types";
import { FONT_WIDTHS, type WidthTable } from "./fontWidths";

const BY_STACK = new Map(Object.entries(FONT_STACKS).map(([family, stack]) => [stack, family as FontFamily]));

function charWidth(char: string, table: WidthTable): number {
  const code = char.codePointAt(0)!;
  if (code >= 32 && code <= 126) return table.ascii[code - 32];
  const known = table.symbols[char];
  if (known !== undefined) return known;
  if ((code >= 0xac00 && code <= 0xd7a3) || (code >= 0x1100 && code <= 0x11ff) || (code >= 0x3130 && code <= 0x318f)) {
    return table.hangul;
  }
  // Variation selectors, joiners and combining marks take no room of their own.
  if (code === 0x200d || (code >= 0xfe00 && code <= 0xfe0f) || (code >= 0x300 && code <= 0x36f)) return 0;
  if (code >= 0x1f000) return 1300;
  if (code >= 0x2e80) return Math.max(table.cjk, 1000);
  if (code >= 0x2190) return 1000;
  return table.ascii[78];
}

let spacing = 0;
let size = 16;
let table: WidthTable = FONT_WIDTHS.pretendard[400];
let current = "";

const context = {
  get font(): string {
    return current;
  },
  /** "700 20px <stack>", exactly what getFontString() builds. */
  set font(value: string) {
    if (value === current) return;
    current = value;
    const match = /^(\d+) ([\d.]+)px (.*)$/s.exec(value);
    if (!match) return;
    size = Number(match[2]);
    const family = BY_STACK.get(match[3]) ?? "pretendard";
    table = FONT_WIDTHS[family][Number(match[1]) >= 600 ? 700 : 400];
  },
  set letterSpacing(value: string) {
    spacing = Number.parseFloat(value) || 0;
  },
  measureText(text: string): { width: number } {
    let width = 0;
    let count = 0;
    for (const char of text) {
      width += charWidth(char, table);
      count++;
    }
    return { width: (width * size) / 1000 + spacing * count };
  },
};

setMeasureContext(context as unknown as CanvasRenderingContext2D);
