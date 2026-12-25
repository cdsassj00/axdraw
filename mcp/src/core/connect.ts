import type { AxElement, Bounds, Point } from "../../../src/types";

/** Gives a straight two-point connector a gentle S. */
export function bend(arrow: AxElement): void {
  if (arrow.type !== "arrow" || arrow.points.length !== 2) return;
  const [dx, dy] = [arrow.points[1][0] - arrow.points[0][0], arrow.points[1][1] - arrow.points[0][1]];
  if (Math.abs(dx) < 12 || Math.abs(dy) < 12) return;
  const [x, y] = arrow.points[0];
  const sideways = Math.abs(dx) >= Math.abs(dy);
  const at = (main: number, cross: number): [number, number] => (sideways ? [x + dx * main, y + dy * cross] : [x + dx * cross, y + dy * main]);
  arrow.points = [[x, y], at(0.28, 0.1), at(0.72, 0.9), [x + dx, y + dy]];
  arrow.roundness = { type: "round" };
}

/** Length of the arrowheads the app draws, for the line widths in use. */
export const HEAD = 34;

/** Where the app draws the arrowheads of a connector. */
export function headAreas(path: readonly Point[], start: string | null | undefined, end: string | null | undefined, strokeWidth: number): Bounds[] {
  const areas: Bounds[] = [];
  for (const [kind, tip, before] of [[start, path[0], path[1]], [end, path[path.length - 1], path[path.length - 2]]] as const) {
    if (kind === "none" || !kind) continue;
    const length = Math.hypot(before.x - tip.x, before.y - tip.y) || 1;
    const reach = Math.min(length / 2, HEAD + strokeWidth);
    const back = { x: tip.x + ((before.x - tip.x) / length) * reach, y: tip.y + ((before.y - tip.y) / length) * reach };
    areas.push({ x1: Math.min(tip.x, back.x) - 6, y1: Math.min(tip.y, back.y) - 6, x2: Math.max(tip.x, back.x) + 6, y2: Math.max(tip.y, back.y) + 6 });
  }
  return areas;
}
