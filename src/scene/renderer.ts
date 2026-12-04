/**
 * Canvas rendering.
 *
 * The scene is painted on two stacked canvases, like Excalidraw: a *static*
 * canvas holding the elements (repainted only when the scene or viewport
 * changes) and an *interactive* canvas holding selection UI, snap guides and
 * the laser pointer (repainted freely, it is cheap).
 */

import { CANVAS_BACKGROUND_BY_THEME, THEME_FILTER, extraBoldStroke, isChalkboard } from "../constants";
import { chalkElement } from "./chalk";
import { getElementBounds, getElementCenter } from "../element/bounds";
import { getElementShape, getFreedrawStroke } from "../element/shapes";
import { getFontString } from "../element/text";
import { draw as drawRough } from "../rough/render";
import type { AxElement, BinaryFiles, TextElement, Theme } from "../types";
import { drawFileCard } from "../element/filecard";
import { ensureImage, getCachedImage } from "./images";

export interface Viewport {
  scrollX: number;
  scrollY: number;
  zoom: number;
  width: number;
  height: number;
}

export interface StaticRenderConfig extends Viewport {
  theme: Theme;
  viewBackgroundColor: string;
  gridEnabled: boolean;
  gridSize: number;
  devicePixelRatio: number;
  onImageLoad?: () => void;
}

export function screenToScene(x: number, y: number, viewport: Viewport): { x: number; y: number } {
  return { x: x / viewport.zoom - viewport.scrollX, y: y / viewport.zoom - viewport.scrollY };
}

function applyViewport(ctx: CanvasRenderingContext2D, config: StaticRenderConfig): void {
  const scale = config.devicePixelRatio * config.zoom;
  ctx.setTransform(
    scale,
    0,
    0,
    scale,
    config.scrollX * scale,
    config.scrollY * scale,
  );
}

function drawGrid(ctx: CanvasRenderingContext2D, config: StaticRenderConfig, ink = "0,0,0"): void {
  const { gridSize, zoom } = config;
  if (gridSize * zoom < 4) return;

  const left = -config.scrollX;
  const top = -config.scrollY;
  const right = left + config.width / zoom;
  const bottom = top + config.height / zoom;

  const startX = Math.floor(left / gridSize) * gridSize;
  const startY = Math.floor(top / gridSize) * gridSize;

  ctx.save();
  ctx.lineWidth = 1 / zoom;
  for (let x = startX; x <= right; x += gridSize) {
    ctx.strokeStyle = Math.round(x / gridSize) % 5 === 0 ? `rgba(${ink},0.12)` : `rgba(${ink},0.05)`;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
  }
  for (let y = startY; y <= bottom; y += gridSize) {
    ctx.strokeStyle = Math.round(y / gridSize) % 5 === 0 ? `rgba(${ink},0.12)` : `rgba(${ink},0.05)`;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
  }
  ctx.restore();
}

/** Draw one element in scene coordinates (caller has set up the viewport). */
export function renderElement(
  ctx: CanvasRenderingContext2D,
  element: AxElement,
  files: BinaryFiles,
  onImageLoad?: () => void,
): void {
  if (element.isDeleted) return;

  ctx.save();
  ctx.globalAlpha = element.opacity / 100;

  if (element.angle) {
    const center = getElementCenter(element);
    ctx.translate(center.x, center.y);
    ctx.rotate(element.angle);
    ctx.translate(-center.x, -center.y);
  }

  switch (element.type) {
    case "rectangle":
    case "diamond":
    case "ellipse":
    case "line":
    case "arrow": {
      const shape = getElementShape(element);
      if (shape) {
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        if (shape.lineDash) ctx.setLineDash(shape.lineDash);
        for (const drawable of shape.drawables) drawRough(ctx, drawable);
        ctx.setLineDash([]);
      }
      break;
    }
    case "freedraw": {
      const { path } = getFreedrawStroke(element);
      if (element.backgroundColor !== "transparent") {
        ctx.fillStyle = element.backgroundColor;
        const shapePath = new Path2D();
        const points = element.points;
        if (points.length > 1) {
          shapePath.moveTo(element.x + points[0][0], element.y + points[0][1]);
          for (const [px, py] of points.slice(1)) shapePath.lineTo(element.x + px, element.y + py);
          shapePath.closePath();
          ctx.fill(shapePath);
        }
      }
      ctx.fillStyle = element.strokeColor;
      ctx.fill(path);
      break;
    }
    case "text": {
      renderText(ctx, element as TextElement);
      break;
    }
    case "image": {
      renderImage(ctx, element, files, onImageLoad);
      break;
    }
    case "frame": {
      ctx.strokeStyle = "#bbbbbb";
      ctx.lineWidth = 2;
      ctx.setLineDash([]);
      roundRectPath(ctx, element.x, element.y, element.width, element.height, 6);
      ctx.stroke();
      const name = (element as { name?: string | null }).name || "Frame";
      ctx.fillStyle = "#888888";
      ctx.font = "14px sans-serif";
      ctx.textBaseline = "bottom";
      ctx.fillText(name, element.x + 2, element.y - 6);
      break;
    }
  }

  ctx.restore();
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, Math.abs(width) / 2, Math.abs(height) / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function renderText(ctx: CanvasRenderingContext2D, element: TextElement): void {
  (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = `${element.letterSpacing ?? 0}px`;
  const lines = element.text.split("\n");
  const lineHeight = element.fontSize * element.lineHeight;
  ctx.font = getFontString(element.fontSize, element.fontFamily, element.fontWeight);
  ctx.fillStyle = element.strokeColor;
  const outline = extraBoldStroke(element.fontFamily, element.fontWeight) * element.fontSize;
  if (outline) {
    ctx.strokeStyle = element.strokeColor;
    ctx.lineWidth = outline;
    ctx.lineJoin = "round";
  }
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = element.textAlign === "center" ? "center" : element.textAlign === "right" ? "right" : "left";

  const anchorX =
    element.textAlign === "center"
      ? element.x + element.width / 2
      : element.textAlign === "right"
        ? element.x + element.width
        : element.x;

  // Approximate the ascender so lines sit inside the element box.
  const baselineOffset = element.fontSize * 0.86 + (lineHeight - element.fontSize) / 2;
  for (let i = 0; i < lines.length; i++) {
    if (outline) ctx.strokeText(lines[i], anchorX, element.y + i * lineHeight + baselineOffset);
    ctx.fillText(lines[i], anchorX, element.y + i * lineHeight + baselineOffset);
  }
  (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = "0px";
}

function renderImage(
  ctx: CanvasRenderingContext2D,
  element: AxElement,
  files: BinaryFiles,
  onImageLoad?: () => void,
): void {
  const fileId = (element as { fileId?: string | null }).fileId;
  if (!fileId) return;
  const file = files[fileId];
  if (file && !file.mimeType.startsWith("image/")) {
    drawFileCard(ctx, element, file);
    return;
  }
  const image = getCachedImage(fileId);
  if (!image) {
    if (onImageLoad) ensureImage(fileId, files, onImageLoad);
    ctx.fillStyle = "rgba(0,0,0,0.06)";
    ctx.fillRect(element.x, element.y, element.width, element.height);
    return;
  }
  ctx.drawImage(image, element.x, element.y, element.width, element.height);
}

/* ------------------------------------------------------------------ *
 * Chalkboard
 *
 * What is drawn is painted in chalk colours (scene/chalk.ts) on a
 * transparent layer, worn down with a grain so strokes break up the way
 * chalk does on a board, and laid over the board. The grain is one pass per
 * frame for the whole drawing — not a texture per stroke.
 * ------------------------------------------------------------------ */

const GRAIN_SIZE = 256;
let grainTile: HTMLCanvasElement | null = null;
let smudgeTile: HTMLCanvasElement | null = null;

/** A small repeatable random source, so the board looks the same every time. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Where chalk does not take: specks, plus faint streaks along the stroke of a hand. */
function chalkGrain(): HTMLCanvasElement {
  if (grainTile) return grainTile;
  const tile = document.createElement("canvas");
  tile.width = GRAIN_SIZE;
  tile.height = GRAIN_SIZE;
  const ctx = tile.getContext("2d")!;
  const image = ctx.createImageData(GRAIN_SIZE, GRAIN_SIZE);
  const random = seeded(20261204);
  for (let i = 0; i < GRAIN_SIZE * GRAIN_SIZE; i++) {
    const r = random();
    // Mostly a light dusting, with some clean gaps where the board shows.
    const alpha = r < 0.1 ? 200 + random() * 55 : r < 0.42 ? random() * 105 : 0;
    image.data[i * 4 + 3] = alpha;
  }
  ctx.putImageData(image, 0, 0);
  ctx.strokeStyle = "rgba(0,0,0,0.22)";
  for (let i = 0; i < 90; i++) {
    const x = random() * GRAIN_SIZE;
    const y = random() * GRAIN_SIZE;
    ctx.lineWidth = 0.6 + random() * 0.9;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 6 + random() * 22, y + (random() - 0.5) * 5);
    ctx.stroke();
  }
  grainTile = tile;
  return tile;
}

/** The board itself: faint cloudy marks left by an eraser. */
function boardSmudge(): HTMLCanvasElement {
  if (smudgeTile) return smudgeTile;
  const size = 512;
  const tile = document.createElement("canvas");
  tile.width = size;
  tile.height = size;
  const ctx = tile.getContext("2d")!;
  const random = seeded(4129);
  for (let i = 0; i < 26; i++) {
    const x = random() * size;
    const y = random() * size;
    const radius = 60 + random() * 150;
    const strength = 0.012 + random() * 0.022;
    // Drawn at the wrapped positions too, so the tile repeats without a seam.
    for (const dx of [-size, 0, size]) {
      for (const dy of [-size, 0, size]) {
        const gradient = ctx.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, radius);
        gradient.addColorStop(0, `rgba(255,255,255,${strength})`);
        gradient.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = gradient;
        ctx.fillRect(x + dx - radius, y + dy - radius, radius * 2, radius * 2);
      }
    }
  }
  smudgeTile = tile;
  return tile;
}

/** A tile repeated over the canvas, moving with the scene so it does not swim. */
function fillTiled(
  ctx: CanvasRenderingContext2D,
  tile: HTMLCanvasElement,
  config: StaticRenderConfig,
  canvas: HTMLCanvasElement,
  scale: number,
): void {
  const pattern = ctx.createPattern(tile, "repeat");
  if (!pattern) return;
  const drift = config.devicePixelRatio * config.zoom;
  const period = tile.width * scale;
  const offsetX = (((config.scrollX * drift) % period) + period) % period;
  const offsetY = (((config.scrollY * drift) % period) + period) % period;
  pattern.setTransform(new DOMMatrix().translate(offsetX, offsetY).scale(scale));
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}

/** Wears the drawn layer down with the grain. */
function applyChalkGrain(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement, config: StaticRenderConfig): void {
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  fillTiled(ctx, chalkGrain(), config, canvas, Math.max(1, config.devicePixelRatio));
  ctx.restore();
}

/** Pictures and file cards stay as they are; only what is drawn is chalk. */
function isPicture(element: AxElement): boolean {
  return element.type === "image";
}

/**
 * Paints only the shape being drawn, on its own transparent canvas above the
 * scene. While a pen stroke or a new shape is under the pointer nothing else
 * changes, so repainting every other shape on each pointer move — millions
 * of pixels on a high-density screen — was wasted work, and what made
 * drawing on a busy canvas stutter. Dark mode is a CSS filter on that canvas,
 * matching the filtered composite of the scene below.
 */
export function renderActiveLayer(
  canvas: HTMLCanvasElement,
  elements: readonly AxElement[],
  files: BinaryFiles,
  config: StaticRenderConfig,
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const chalk = isChalkboard(config.theme);
  canvas.style.filter = config.theme === "dark" ? THEME_FILTER : "";
  if (!elements.length) return;
  applyViewport(ctx, config);
  for (const element of elements) {
    if (!element.isDeleted) renderElement(ctx, chalk ? chalkElement(element) : element, files, config.onImageLoad);
  }
  // The stroke under the hand is chalk from its first pixel.
  if (chalk && !elements.every(isPicture)) applyChalkGrain(ctx, canvas, config);
}

let offscreen: HTMLCanvasElement | null = null;

/** Repaint the element canvas. */
export function renderStaticScene(
  canvas: HTMLCanvasElement,
  elements: readonly AxElement[],
  files: BinaryFiles,
  config: StaticRenderConfig,
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const paint = (target: CanvasRenderingContext2D) => {
    // The background is painted inside the filtered pass so that dark mode
    // inverts it along with the drawing, exactly like the elements.
    target.setTransform(1, 0, 0, 1, 0, 0);
    target.fillStyle = config.viewBackgroundColor;
    target.fillRect(0, 0, canvas.width, canvas.height);
    applyViewport(target, config);
    if (config.gridEnabled) drawGrid(target, config);
    // Viewport culling: with thousands of elements, painting only what is on
    // screen is the difference between a laggy canvas and a smooth one. The
    // margin absorbs the sketchy renderer's overshoot past exact bounds.
    const margin = 100;
    const left = -config.scrollX - margin;
    const top = -config.scrollY - margin;
    const right = -config.scrollX + config.width / config.zoom + margin;
    const bottom = -config.scrollY + config.height / config.zoom + margin;
    for (const element of elements) {
      if (element.isDeleted) continue;
      const bounds = getElementBounds(element);
      if (bounds.x2 < left || bounds.x1 > right || bounds.y2 < top || bounds.y1 > bottom) continue;
      renderElement(target, element, files, config.onImageLoad);
    }
  };

  if (isChalkboard(config.theme)) {
    // The board, unless the picture is wanted without a background.
    const bare = /^rgba\(0,\s*0,\s*0,\s*0\)$|^transparent$/.test(config.viewBackgroundColor);
    if (!bare) {
      ctx.fillStyle = CANVAS_BACKGROUND_BY_THEME[config.theme];
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      fillTiled(ctx, boardSmudge(), config, canvas, Math.max(1, config.devicePixelRatio));
    }
    const margin = 100;
    const left = -config.scrollX - margin;
    const top = -config.scrollY - margin;
    const right = -config.scrollX + config.width / config.zoom + margin;
    const bottom = -config.scrollY + config.height / config.zoom + margin;
    const onScreen = elements.filter((element) => {
      if (element.isDeleted) return false;
      const bounds = getElementBounds(element);
      return !(bounds.x2 < left || bounds.x1 > right || bounds.y2 < top || bounds.y1 > bottom);
    });
    // Pictures first, untouched: a photo is pinned to the board, not drawn.
    applyViewport(ctx, config);
    for (const element of onScreen) if (isPicture(element)) renderElement(ctx, element, files, config.onImageLoad);

    if (!offscreen) offscreen = document.createElement("canvas");
    if (offscreen.width !== canvas.width || offscreen.height !== canvas.height) {
      offscreen.width = canvas.width;
      offscreen.height = canvas.height;
    }
    const offCtx = offscreen.getContext("2d")!;
    offCtx.setTransform(1, 0, 0, 1, 0, 0);
    offCtx.clearRect(0, 0, offscreen.width, offscreen.height);
    applyViewport(offCtx, config);
    // Faint chalk rules, drawn on the board itself so the grain leaves them be.
    if (config.gridEnabled) {
      applyViewport(ctx, config);
      drawGrid(ctx, config, "255,255,255");
    }
    for (const element of onScreen) {
      if (!isPicture(element)) renderElement(offCtx, chalkElement(element), files, config.onImageLoad);
    }
    applyChalkGrain(offCtx, offscreen, config);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(offscreen, 0, 0);
  } else if (config.theme === "dark") {
    // One filtered composite per frame beats filtering every stroke.
    if (!offscreen) offscreen = document.createElement("canvas");
    if (offscreen.width !== canvas.width || offscreen.height !== canvas.height) {
      offscreen.width = canvas.width;
      offscreen.height = canvas.height;
    }
    const offCtx = offscreen.getContext("2d")!;
    offCtx.setTransform(1, 0, 0, 1, 0, 0);
    offCtx.clearRect(0, 0, offscreen.width, offscreen.height);
    paint(offCtx);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.filter = THEME_FILTER;
    ctx.drawImage(offscreen, 0, 0);
    ctx.filter = "none";
  } else {
    paint(ctx);
  }
}
