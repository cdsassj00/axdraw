/**
 * Line breaking for labels.
 *
 * The app wraps Hangul between any two syllables, which splits words
 * ("데이터 저 / 장소"). Labels made here are broken at spaces first and only
 * inside a word when it cannot fit, with lines balanced so no single syllable
 * is left alone. The breaks are written as real newlines and the shape is made
 * wide enough that the app's own wrapping has nothing left to do.
 */

import "./measure";
import { getFontString, measureLineWidth, wrapText } from "../../../src/element/text";
import type { FontFamily } from "../../../src/types";

export interface TextStyle {
  fontSize: number;
  fontFamily: FontFamily;
  fontWeight: number;
  lineHeight: number;
  letterSpacing?: number;
}

export interface FittedText {
  text: string;
  width: number;
  height: number;
  lines: number;
}

/** Font fallbacks differ a little per device; boxes are sized with this slack. */
export const WIDTH_SLACK = 1.05;

export function lineWidth(line: string, style: TextStyle): number {
  return measureLineWidth(line, getFontString(style.fontSize, style.fontFamily, style.fontWeight), style.letterSpacing ?? 0) * WIDTH_SLACK;
}

/** Fills each line with as many whole words as fit. */
function greedy(words: string[], widths: number[], space: number, limit: number): string[] {
  const lines: string[] = [];
  let line = "";
  let used = 0;
  words.forEach((word, index) => {
    if (line && used + space + widths[index] <= limit) {
      line += ` ${word}`;
      used += space + widths[index];
    } else {
      if (line) lines.push(line);
      line = word;
      used = widths[index];
    }
  });
  if (line) lines.push(line);
  return lines;
}

function wrapParagraph(paragraph: string, style: TextStyle, maxWidth: number): string[] {
  const words: string[] = [];
  for (const word of paragraph.split(/ +/).filter(Boolean)) {
    if (lineWidth(word, style) <= maxWidth) {
      words.push(word);
      continue;
    }
    // Longer than the box on its own: let the engine break inside it.
    words.push(...wrapText(word, style.fontSize, style.fontFamily, maxWidth / WIDTH_SLACK, style.letterSpacing ?? 0, style.fontWeight).split("\n"));
  }
  if (!words.length) return [""];
  const widths = words.map((word) => lineWidth(word, style));
  const space = lineWidth(" ", style);
  const lines = greedy(words, widths, space, maxWidth);
  if (lines.length === 1) return lines;
  // Same number of lines, narrowest box: that is what evens the lines out.
  let low = Math.max(...widths);
  let high = maxWidth;
  while (high - low > 2) {
    const middle = (low + high) / 2;
    if (greedy(words, widths, space, middle).length <= lines.length) high = middle;
    else low = middle;
  }
  return greedy(words, widths, space, high);
}

export function fitText(text: string, style: TextStyle, maxWidth: number): FittedText {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "  ")
    .split("\n")
    .flatMap((paragraph) => wrapParagraph(paragraph.trim(), style, maxWidth));
  return {
    text: lines.join("\n"),
    width: Math.ceil(Math.max(1, ...lines.map((line) => lineWidth(line, style)))),
    height: lines.length * style.fontSize * style.lineHeight,
    lines: lines.length,
  };
}

/** Size of a shape that holds a label of this size without the app re-wrapping it. */
export function shapeSizeForLabel(
  type: "rectangle" | "ellipse" | "diamond",
  label: { width: number; height: number },
  pad: { x: number; y: number },
): { width: number; height: number } {
  // 10 is the app's own horizontal padding inside a container.
  const width = label.width + 10;
  if (type === "ellipse") {
    return { width: Math.ceil(width * Math.SQRT2 + pad.x), height: Math.ceil(label.height * Math.SQRT2 + pad.y) };
  }
  if (type === "diamond") {
    // The text box touches a rhombus edge when w/W + h/H = 1; half and half.
    return { width: Math.ceil(width * 2 + pad.x), height: Math.ceil(label.height * 2 + pad.y) };
  }
  return { width: Math.ceil(width + pad.x * 2), height: Math.ceil(label.height + pad.y * 2) };
}
