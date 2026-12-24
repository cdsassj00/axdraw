import type { AxElement } from "../../../src/types";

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
