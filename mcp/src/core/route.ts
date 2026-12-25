/**
 * Right-angled connector routing around shapes.
 *
 * AXDraw stores a connector as a plain list of points and does no routing of
 * its own, so the path is worked out here: A* over a sparse grid made of the
 * lines that matter (shape centres, shape edges plus a margin, a few parallel
 * tracks), charging for bends, for crossing other connectors and for running
 * on top of them.
 */

import type { Point } from "../../../src/types";

export interface Box {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  shape: "rectangle" | "ellipse" | "diamond";
}

export type Side = "top" | "right" | "bottom" | "left";
export type Flow = "down" | "right" | null;

const MARGIN = 20;
const CLEARANCE = 9;
const BEND = 45;
const CROSS = 70;
const TIP_GAP = 5;
/** Search effort shared by all connectors of one call. */
const BUDGET = 2_500_000;

const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];
const SIDE_DIR: Record<Side, number> = { right: 0, bottom: 1, left: 2, top: 3 };

interface Port {
  side: Side;
  x: number;
  y: number;
  cost: number;
}

interface Placed {
  from: string;
  to: string;
  /** Carries a label, so it must stay tellable from its neighbours. */
  own: boolean;
}

function unique(values: number[], keep: Set<number>): number[] {
  const sorted = [...new Set(values.map((v) => Math.round(v)))].sort((a, b) => a - b);
  const result: number[] = [];
  for (const value of sorted) {
    const last = result[result.length - 1];
    if (last === undefined || value - last >= 9) result.push(value);
    else if (keep.has(value) && !keep.has(last)) result[result.length - 1] = value;
    else if (keep.has(value)) result.push(value);
  }
  return result;
}

function indexOf(list: number[], value: number): number {
  let low = 0;
  let high = list.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

class Heap {
  private keys: number[] = [];
  private values: number[] = [];
  get size(): number {
    return this.keys.length;
  }
  push(key: number, value: number): void {
    const { keys, values } = this;
    let i = keys.length;
    keys.push(key);
    values.push(value);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (keys[parent] <= key) break;
      keys[i] = keys[parent];
      values[i] = values[parent];
      i = parent;
    }
    keys[i] = key;
    values[i] = value;
  }
  pop(): number {
    const { keys, values } = this;
    const top = values[0];
    const key = keys.pop()!;
    const value = values.pop()!;
    const length = keys.length;
    if (length) {
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= length) break;
        if (child + 1 < length && keys[child + 1] < keys[child]) child++;
        if (keys[child] >= key) break;
        keys[i] = keys[child];
        values[i] = values[child];
        i = child;
      }
      keys[i] = key;
      values[i] = value;
    }
    return top;
  }
}

export class Router {
  private readonly xs: number[];
  private readonly ys: number[];
  private readonly width: number;
  /** Per grid point: may a connector run right / down from it. */
  private readonly right: Uint8Array;
  private readonly down: Uint8Array;
  private readonly rightUse: (Placed[] | undefined)[];
  private readonly downUse: (Placed[] | undefined)[];
  /** Extra price per grid link for connectors that were there before. */
  private readonly rightToll: Float32Array;
  private readonly downToll: Float32Array;
  private readonly boxes: Map<string, Box>;
  private readonly portUse = new Map<string, { out: number; in: number }>();
  private readonly decisions: Set<string>;
  private readonly flow: Flow;
  private budget = BUDGET;

  constructor(boxes: readonly Box[], flow: Flow, options: { blocks?: readonly Omit<Box, "shape">[]; decisions?: Set<string> } = {}) {
    this.boxes = new Map(boxes.map((box) => [box.id, box]));
    this.decisions = options.decisions ?? new Set();
    this.flow = flow;
    const xs: number[] = [];
    const ys: number[] = [];
    const keepX = new Set<number>();
    const keepY = new Set<number>();
    // Extra parallel tracks help small diagrams and only slow big ones down.
    const tracks = boxes.length <= 24 ? [0, 13, 26] : [0, 13];
    for (const box of boxes) {
      for (const port of this.ports(box)) {
        keepX.add(Math.round(port.x));
        keepY.add(Math.round(port.y));
        if (port.side === "top" || port.side === "bottom") xs.push(port.x);
        else ys.push(port.y);
      }
      for (const extra of tracks) {
        xs.push(box.x - MARGIN - extra, box.x + box.width + MARGIN + extra);
        ys.push(box.y - MARGIN - extra, box.y + box.height + MARGIN + extra);
      }
    }
    this.xs = unique(xs, keepX);
    this.ys = unique(ys, keepY);
    this.width = this.xs.length;
    const cells = this.width * this.ys.length;
    this.right = new Uint8Array(cells).fill(1);
    this.down = new Uint8Array(cells).fill(1);
    this.rightUse = new Array(cells);
    this.downUse = new Array(cells);
    this.rightToll = new Float32Array(cells);
    this.downToll = new Float32Array(cells);
    for (const box of [...boxes, ...(options.blocks ?? [])]) this.block(box);
  }

  private block(box: Omit<Box, "shape">): void {
    const x1 = box.x - CLEARANCE;
    const x2 = box.x + box.width + CLEARANCE;
    const y1 = box.y - CLEARANCE;
    const y2 = box.y + box.height + CLEARANCE;
    const { xs, ys, width } = this;
    for (let j = 0; j < ys.length; j++) {
      if (ys[j] <= y1 || ys[j] >= y2) continue;
      for (let i = 0; i + 1 < xs.length; i++) if (xs[i + 1] > x1 && xs[i] < x2) this.right[j * width + i] = 0;
    }
    for (let i = 0; i < xs.length; i++) {
      if (xs[i] <= x1 || xs[i] >= x2) continue;
      for (let j = 0; j + 1 < ys.length; j++) if (ys[j + 1] > y1 && ys[j] < y2) this.down[j * width + i] = 0;
    }
  }

  /** Tells the router about a connector it did not lay itself, so that new ones keep off it. */
  occupy(points: readonly Point[]): void {
    const { xs, ys, width } = this;
    const near = 10;
    for (let k = 1; k < points.length; k++) {
      const [a, b] = [points[k - 1], points[k]];
      const [x1, x2] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
      const [y1, y2] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
      const flat = y2 - y1 < 4;
      const upright = x2 - x1 < 4;
      const fromX = Math.max(0, indexOf(xs, x1 - near) - 1);
      const fromY = Math.max(0, indexOf(ys, y1 - near) - 1);
      for (let j = fromY; j < ys.length && ys[j] <= y2 + near; j++) {
        for (let i = fromX; i < xs.length && xs[i] <= x2 + near; i++) {
          const link = j * width + i;
          if (i + 1 < xs.length) {
            if (flat) {
              if (Math.abs(ys[j] - (y1 + y2) / 2) <= near && xs[i + 1] > x1 && xs[i] < x2) this.rightToll[link] += 120 + 3 * (xs[i + 1] - xs[i]);
            } else if (ys[j] >= y1 && ys[j] < y2) {
              const at = a.x + ((b.x - a.x) * (ys[j] - a.y)) / (b.y - a.y);
              if (at >= xs[i] && at < xs[i + 1]) this.rightToll[link] += CROSS;
            }
          }
          if (j + 1 < ys.length) {
            if (upright) {
              if (Math.abs(xs[i] - (x1 + x2) / 2) <= near && ys[j + 1] > y1 && ys[j] < y2) this.downToll[link] += 120 + 3 * (ys[j + 1] - ys[j]);
            } else if (xs[i] >= x1 && xs[i] < x2) {
              const at = a.y + ((b.y - a.y) * (xs[i] - a.x)) / (b.x - a.x);
              if (at >= ys[j] && at < ys[j + 1]) this.downToll[link] += CROSS;
            }
          }
        }
      }
    }
    for (const tip of [points[0], points[points.length - 1]]) {
      for (const box of this.boxes.values()) {
        if (tip.x < box.x - 24 || tip.x > box.x + box.width + 24 || tip.y < box.y - 24 || tip.y > box.y + box.height + 24) continue;
        for (const port of this.ports(box)) {
          if (Math.abs(port.x - tip.x) > 14 || Math.abs(port.y - tip.y) > 14) continue;
          const key = this.portKey(box, port);
          const use = this.portUse.get(key) ?? { out: 0, in: 0 };
          use.in++;
          use.out++;
          this.portUse.set(key, use);
        }
      }
    }
  }

  private ports(box: Box): Port[] {
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const list: Port[] = [
      { side: "top", x: cx, y: box.y, cost: 0 },
      { side: "bottom", x: cx, y: box.y + box.height, cost: 0 },
      { side: "left", x: box.x, y: cy, cost: 0 },
      { side: "right", x: box.x + box.width, y: cy, cost: 0 },
    ];
    if (box.shape === "rectangle") {
      if (box.width >= 90) {
        for (const at of [0.25, 0.75]) {
          const x = box.x + box.width * at;
          list.push({ side: "top", x, y: box.y, cost: 24 }, { side: "bottom", x, y: box.y + box.height, cost: 24 });
        }
      }
      if (box.height >= 70) {
        for (const at of [0.25, 0.75]) {
          const y = box.y + box.height * at;
          list.push({ side: "left", x: box.x, y, cost: 24 }, { side: "right", x: box.x + box.width, y, cost: 24 });
        }
      }
    }
    return list;
  }

  /**
   * A rectangle can be met anywhere along a side. Meeting it exactly opposite
   * one of the other shape's ports saves two bends.
   */
  private facing(box: Box, other: Box): Port[] {
    const ports = this.ports(box);
    if (box.shape !== "rectangle") return ports;
    const extra: Port[] = [];
    for (const port of this.ports(other)) {
      if (port.side === "top" || port.side === "bottom") {
        if (port.x < box.x + 18 || port.x > box.x + box.width - 18) continue;
        extra.push({ side: "top", x: port.x, y: box.y, cost: 12 }, { side: "bottom", x: port.x, y: box.y + box.height, cost: 12 });
      } else {
        if (port.y < box.y + 16 || port.y > box.y + box.height - 16) continue;
        extra.push({ side: "left", x: box.x, y: port.y, cost: 12 }, { side: "right", x: box.x + box.width, y: port.y, cost: 12 });
      }
    }
    return [...ports, ...extra.filter((port) => !ports.some((known) => known.side === port.side && Math.abs(known.x - port.x) < 1 && Math.abs(known.y - port.y) < 1))];
  }

  private sideCost(side: Side, role: "out" | "in", decision: boolean): number {
    if (!this.flow) return 0;
    const ahead: Side = this.flow === "down" ? "bottom" : "right";
    const back: Side = this.flow === "down" ? "top" : "left";
    const best = role === "out" ? ahead : back;
    const worst = role === "out" ? back : ahead;
    return side === best ? 0 : side === worst ? 170 : decision ? 60 : 100;
  }

  private portKey(box: Box, port: Port): string {
    return `${box.id}|${port.side}|${Math.round(port.x)}|${Math.round(port.y)}`;
  }

  private usedCost(box: Box, port: Port, role: "out" | "in"): number {
    const use = this.portUse.get(this.portKey(box, port));
    if (!use) return 0;
    const against = role === "out" ? use.in : use.out;
    const along = role === "out" ? use.out : use.in;
    // Leaving a decision through the same corner twice hides which way is which.
    return against * 110 + along * (role === "out" && this.decisions.has(box.id) ? 420 : 0);
  }

  /** First grid point outside the shape in front of a port. */
  private entry(port: Port): number | null {
    const { xs, ys, width } = this;
    const vertical = port.side === "top" || port.side === "bottom";
    let i = indexOf(xs, Math.round(port.x));
    let j = indexOf(ys, Math.round(port.y));
    if (vertical) {
      if (xs[i] !== Math.round(port.x)) return null;
      const target = port.side === "bottom" ? port.y + CLEARANCE : port.y - CLEARANCE;
      j = indexOf(ys, target);
      if (port.side === "top") while (j > 0 && ys[j] > target) j--;
      else if (ys[j] < target) return null;
    } else {
      if (ys[j] !== Math.round(port.y)) return null;
      const target = port.side === "right" ? port.x + CLEARANCE : port.x - CLEARANCE;
      i = indexOf(xs, target);
      if (port.side === "left") while (i > 0 && xs[i] > target) i--;
      else if (xs[i] < target) return null;
    }
    return j * width + i;
  }

  /** Price of one step along a line others already use. */
  private lineCost(use: Placed[] | undefined, wire: Placed, length: number): number {
    if (!use?.length) return length;
    let extra = 0;
    for (const other of use) {
      const together = other.from === wire.from || other.to === wire.to;
      if (!together) extra += 120 + length * 3;
      else if (other.own || wire.own) extra += 20 + length * 1.5;
    }
    // Same source or same target: share a trunk that branches, like a tree.
    return extra ? length + extra : length * 0.5;
  }

  private crossCost(use: Placed[] | undefined, wire: Placed): number {
    if (!use) return 0;
    let cost = 0;
    for (const other of use) cost += other.from === wire.from || other.to === wire.to ? 4 : CROSS;
    return cost;
  }

  /** Points from shape to shape, or null when no clear way exists. */
  route(from: string, to: string, options: { labelled?: boolean; both?: boolean } = {}): Point[] | null {
    const a = this.boxes.get(from);
    const b = this.boxes.get(to);
    if (!a || !b || a === b || this.budget <= 0) return null;
    const { xs, ys, width } = this;
    const height = ys.length;
    const cells = width * height;
    const owner: Placed = { from, to, own: options.labelled ?? false };
    const goals = new Map<number, { cost: number; port: Port }>();
    for (const port of this.facing(b, a)) {
      const at = this.entry(port);
      if (at === null) continue;
      const state = at * 4 + ((SIDE_DIR[port.side] + 2) % 4);
      const cost = port.cost + this.sideCost(port.side, "in", false) + this.usedCost(b, port, "in");
      const known = goals.get(state);
      if (!known || known.cost > cost) goals.set(state, { cost, port });
    }
    const best = new Float64Array(cells * 4).fill(Infinity);
    const previous = new Int32Array(cells * 4).fill(-1);
    const done = new Uint8Array(cells * 4);
    const startPort = new Map<number, Port>();
    const heap = new Heap();
    const tx = b.x + b.width / 2;
    const ty = b.y + b.height / 2;
    // Never above the true cost, which can be half the distance on a shared trunk.
    const guess = (cell: number) =>
      0.5 *
      (Math.max(0, Math.abs(xs[cell % width] - tx) - b.width / 2 - MARGIN) +
        Math.max(0, Math.abs(ys[(cell / width) | 0] - ty) - b.height / 2 - MARGIN));
    for (const port of this.facing(a, b)) {
      const at = this.entry(port);
      if (at === null) continue;
      const state = at * 4 + SIDE_DIR[port.side];
      const cost = port.cost + this.sideCost(port.side, "out", this.decisions.has(a.id)) + this.usedCost(a, port, "out");
      if (cost < best[state]) {
        best[state] = cost;
        startPort.set(state, port);
        heap.push(cost + guess(at), state);
      }
    }
    let end = -1;
    let endCost = Infinity;
    while (heap.size && this.budget-- > 0) {
      const state = heap.pop();
      const cell = state >> 2;
      const cost = best[state];
      // The queue is ordered: nothing after this can beat what was found.
      if (cost + guess(cell) >= endCost) break;
      if (done[state]) continue;
      done[state] = 1;
      const goal = goals.get(state);
      if (goal && cost + goal.cost < endCost) {
        endCost = cost + goal.cost;
        end = state;
      }
      const direction = state & 3;
      const i = cell % width;
      const j = (cell / width) | 0;
      for (let turn = 0; turn < 4; turn++) {
        if (turn === (direction + 2) % 4) continue;
        const ni = i + DX[turn];
        const nj = j + DY[turn];
        if (ni < 0 || nj < 0 || ni >= width || nj >= height) continue;
        const next = nj * width + ni;
        const horizontal = DX[turn] !== 0;
        const link = Math.min(cell, next);
        if (!(horizontal ? this.right[link] : this.down[link])) continue;
        const length = horizontal ? Math.abs(xs[ni] - xs[i]) : Math.abs(ys[nj] - ys[j]);
        const across = horizontal ? this.downUse[next] : this.rightUse[next];
        const step =
          this.lineCost(horizontal ? this.rightUse[link] : this.downUse[link], owner, length) +
          (horizontal ? this.rightToll[link] : this.downToll[link]) +
          (turn === direction ? 0 : BEND) +
          this.crossCost(across, owner);
        const nextState = next * 4 + turn;
        if (cost + step < best[nextState] - 1e-6) {
          best[nextState] = cost + step;
          previous[nextState] = state;
          heap.push(cost + step + guess(next), nextState);
        }
      }
    }
    if (end < 0) return null;

    const path: number[] = [];
    let state = end;
    while (state >= 0) {
      path.push(state >> 2);
      if (previous[state] < 0) break;
      state = previous[state];
    }
    const out = startPort.get(state)!;
    const into = goals.get(end)!.port;
    path.reverse();
    for (let k = 1; k < path.length; k++) {
      const link = Math.min(path[k - 1], path[k]);
      const horizontal = Math.abs(path[k] - path[k - 1]) === 1;
      const list = horizontal ? this.rightUse : this.downUse;
      (list[link] ??= []).push(owner);
    }
    for (const [box, port, role] of [[a, out, "out"], [b, into, "in"]] as const) {
      const key = this.portKey(box, port);
      const use = this.portUse.get(key) ?? { out: 0, in: 0 };
      use[role]++;
      // Heads at both ends: nobody else should leave or arrive under them.
      if (options.both) use[role === "out" ? "in" : "out"]++;
      this.portUse.set(key, use);
    }
    const nudge = (port: Port): Point => ({
      x: port.x + DX[SIDE_DIR[port.side]] * TIP_GAP,
      y: port.y + DY[SIDE_DIR[port.side]] * TIP_GAP,
    });
    const points = [nudge(out), ...path.map((cell) => ({ x: xs[cell % width], y: ys[(cell / width) | 0] })), nudge(into)];
    // Ports are rounded onto the grid; keep the first and last leg exactly straight.
    const count = points.length;
    alignTo(points, 0, 1, out.side);
    alignTo(points, count - 1, count - 2, into.side);
    return simplify(points);
  }
}

function alignTo(points: Point[], end: number, next: number, side: Side): void {
  if (side === "top" || side === "bottom") points[end].x = points[next].x;
  else points[end].y = points[next].y;
}

export function simplify(points: Point[]): Point[] {
  const result: Point[] = [];
  for (const point of points) {
    const last = result[result.length - 1];
    if (last && Math.abs(last.x - point.x) < 0.5 && Math.abs(last.y - point.y) < 0.5) continue;
    const before = result[result.length - 2];
    if (
      before &&
      ((Math.abs(before.x - last.x) < 0.5 && Math.abs(last.x - point.x) < 0.5) ||
        (Math.abs(before.y - last.y) < 0.5 && Math.abs(last.y - point.y) < 0.5))
    ) {
      result[result.length - 1] = point;
      continue;
    }
    result.push(point);
  }
  return result;
}
