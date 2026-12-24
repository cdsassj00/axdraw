/**
 * Layered ("Sugiyama") layout: rows that follow the arrows, few crossings,
 * parents centred over children. Sizes in, positions out — no knowledge of
 * AXDraw elements.
 */

export interface LayoutNode {
  id: string;
  width: number;
  height: number;
}

export interface LayoutEdge {
  from: string;
  to: string;
}

export interface LayeredOptions {
  direction: "down" | "right";
  /** Between rows, along the direction of flow. */
  layerGap: number;
  /** Between neighbours within a row. */
  nodeGap: number;
}

export interface Placement {
  x: number;
  y: number;
}

interface Cell {
  key: string;
  /** Extent across the flow. */
  size: number;
  dummy: boolean;
  layer: number;
  order: number;
  up: Cell[];
  downs: Cell[];
  position: number;
}

/** Reverses just enough edges to leave no cycles, following the given order. */
function acyclic(ids: readonly string[], edges: readonly LayoutEdge[]): [string, string][] {
  const out = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const edge of edges) if (edge.from !== edge.to) out.get(edge.from)!.push(edge.to);
  const state = new Map<string, 1 | 2>();
  const result = new Map<string, [string, string]>();
  const add = (a: string, b: string) => result.set(`${a}\u0000${b}`, [a, b]);
  const visit = (start: string) => {
    const stack: { id: string; next: number }[] = [{ id: start, next: 0 }];
    state.set(start, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const target = out.get(top.id)![top.next++];
      if (target === undefined) {
        state.set(top.id, 2);
        stack.pop();
      } else if (state.get(target) === 1) {
        add(target, top.id);
      } else {
        add(top.id, target);
        if (!state.has(target)) {
          state.set(target, 1);
          stack.push({ id: target, next: 0 });
        }
      }
    }
  };
  const incoming = new Set(edges.filter((edge) => edge.from !== edge.to).map((edge) => edge.to));
  for (const id of ids) if (!incoming.has(id) && !state.has(id)) visit(id);
  for (const id of ids) if (!state.has(id)) visit(id);
  return [...result.values()];
}

function assignLayers(ids: readonly string[], edges: readonly [string, string][]): Map<string, number> {
  const layer = new Map<string, number>(ids.map((id) => [id, 0]));
  const incoming = new Map<string, number>(ids.map((id) => [id, 0]));
  const out = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const [a, b] of edges) {
    incoming.set(b, incoming.get(b)! + 1);
    out.get(a)!.push(b);
  }
  const queue = ids.filter((id) => !incoming.get(id));
  const sources = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    for (const next of out.get(queue[i])!) {
      layer.set(next, Math.max(layer.get(next)!, layer.get(queue[i])! + 1));
      incoming.set(next, incoming.get(next)! - 1);
      if (!incoming.get(next)) queue.push(next);
    }
  }
  // A side input belongs next to the step it feeds, not up at the start.
  for (const id of sources) {
    const targets = out.get(id)!;
    if (targets.length) layer.set(id, Math.max(0, Math.min(...targets.map((target) => layer.get(target)!)) - 1));
  }
  return layer;
}

function crossings(layers: readonly Cell[][]): number {
  let total = 0;
  for (const layer of layers) {
    const links = layer.flatMap((cell) => cell.downs.map((down) => [cell.order, down.order] as const));
    for (let i = 0; i < links.length; i++) {
      for (let j = i + 1; j < links.length; j++) {
        if ((links[i][0] - links[j][0]) * (links[i][1] - links[j][1]) < 0) total++;
      }
    }
  }
  return total;
}

function reorder(layers: Cell[][]): void {
  let best = layers.map((layer) => [...layer]);
  let fewest = crossings(layers);
  for (let pass = 0; pass < 10 && fewest > 0; pass++) {
    const downward = pass % 2 === 0;
    const sequence = downward ? layers : [...layers].reverse();
    for (const layer of sequence) {
      const weight = new Map<Cell, number>();
      for (const cell of layer) {
        const near = downward ? cell.up : cell.downs;
        weight.set(cell, near.length ? near.reduce((sum, other) => sum + other.order, 0) / near.length : cell.order);
      }
      layer.sort((a, b) => weight.get(a)! - weight.get(b)! || a.order - b.order);
      layer.forEach((cell, index) => (cell.order = index));
    }
    const count = crossings(layers);
    if (count < fewest) {
      fewest = count;
      best = layers.map((layer) => [...layer]);
    }
  }
  best.forEach((layer, index) => {
    layers[index] = layer;
    layer.forEach((cell, order) => (cell.order = order));
  });
}

/**
 * Closest positions to the wished-for ones that keep the order and the gaps:
 * isotonic regression, solved exactly by pooling neighbours that collide.
 */
function settle(layer: Cell[], wish: number[], gap: number): void {
  const offsets: number[] = [];
  let offset = 0;
  layer.forEach((cell, index) => {
    if (index) {
      const previous = layer[index - 1];
      const room = previous.dummy && cell.dummy ? gap * 0.5 : previous.dummy || cell.dummy ? gap * 0.7 : gap;
      offset += (previous.size + cell.size) / 2 + room;
    }
    offsets.push(offset);
  });
  const blocks: { sum: number; weight: number; count: number }[] = [];
  layer.forEach((cell, index) => {
    // Lines through a row give way to real shapes.
    const weight = cell.dummy ? 0.6 : 1;
    blocks.push({ sum: (wish[index] - offsets[index]) * weight, weight, count: 1 });
    while (blocks.length > 1) {
      const last = blocks[blocks.length - 1];
      const before = blocks[blocks.length - 2];
      if (before.sum / before.weight <= last.sum / last.weight) break;
      before.sum += last.sum;
      before.weight += last.weight;
      before.count += last.count;
      blocks.pop();
    }
  });
  let index = 0;
  for (const block of blocks) {
    for (let k = 0; k < block.count; k++, index++) layer[index].position = block.sum / block.weight + offsets[index];
  }
}

function place(layers: Cell[][], gap: number): void {
  for (const layer of layers) settle(layer, layer.map(() => 0), gap);
  const mean = (cells: Cell[], fallback: number) =>
    cells.length ? cells.reduce((sum, cell) => sum + cell.position, 0) / cells.length : fallback;
  for (let pass = 0; pass < 14; pass++) {
    const downward = pass % 2 === 0;
    for (const layer of downward ? layers : [...layers].reverse()) {
      settle(layer, layer.map((cell) => mean(downward ? cell.up : cell.downs, mean(downward ? cell.downs : cell.up, cell.position))), gap);
    }
  }
  for (let pass = 0; pass < 4; pass++) {
    for (const layer of layers) settle(layer, layer.map((cell) => mean([...cell.up, ...cell.downs], cell.position)), gap);
  }
  straighten(layers, gap);
}

/** A connector that is off by a few pixels reads as a mistake: line those up exactly. */
function straighten(layers: readonly Cell[][], gap: number): void {
  for (const layer of layers) for (const cell of layer) cell.position = Math.round(cell.position);
  for (const layer of layers) {
    layer.forEach((cell, index) => {
      const near = cell.up.map((other) => other.position).sort((a, b) => Math.abs(a - cell.position) - Math.abs(b - cell.position))[0];
      if (near === undefined || near === cell.position || Math.abs(near - cell.position) > 20) return;
      const before = layer[index - 1];
      const after = layer[index + 1];
      if (before && near - before.position < (before.size + cell.size) / 2 + gap * 0.5) return;
      if (after && after.position - near < (after.size + cell.size) / 2 + gap * 0.5) return;
      cell.position = near;
    });
  }
}

export function layeredLayout(nodes: readonly LayoutNode[], edges: readonly LayoutEdge[], options: LayeredOptions): Map<string, Placement> {
  const down = options.direction === "down";
  const ids = nodes.map((node) => node.id);
  const links = acyclic(ids, edges);
  const layerOf = assignLayers(ids, links);
  const layers: Cell[][] = Array.from({ length: Math.max(0, ...layerOf.values()) + 1 }, () => []);
  const cells = new Map<string, Cell>();
  const add = (key: string, size: number, dummy: boolean, layer: number): Cell => {
    const cell: Cell = { key, size, dummy, layer, order: layers[layer].length, up: [], downs: [], position: 0 };
    layers[layer].push(cell);
    return cell;
  };
  for (const node of nodes) cells.set(node.id, add(node.id, down ? node.width : node.height, false, layerOf.get(node.id)!));
  for (const [a, b] of links) {
    let previous = cells.get(a)!;
    for (let layer = previous.layer + 1; layer <= cells.get(b)!.layer; layer++) {
      const next = layer === cells.get(b)!.layer ? cells.get(b)! : add(`${a}>${b}@${layer}`, 2, true, layer);
      previous.downs.push(next);
      next.up.push(previous);
      previous = next;
    }
  }
  reorder(layers);
  place(layers, options.nodeGap);

  const result = new Map<string, Placement>();
  const byId = new Map(nodes.map((node) => [node.id, node]));
  let along = 0;
  let least = Infinity;
  for (const layer of layers) {
    const real = layer.filter((cell) => !cell.dummy);
    const depth = Math.max(0, ...real.map((cell) => (down ? byId.get(cell.key)!.height : byId.get(cell.key)!.width)));
    for (const cell of real) {
      const node = byId.get(cell.key)!;
      const across = cell.position - cell.size / 2;
      least = Math.min(least, across);
      const main = along + (depth - (down ? node.height : node.width)) / 2;
      result.set(cell.key, down ? { x: across, y: main } : { x: main, y: across });
    }
    along += depth + options.layerGap;
  }
  for (const [id, at] of result) {
    result.set(id, down ? { x: Math.round(at.x - least), y: Math.round(at.y) } : { x: Math.round(at.x), y: Math.round(at.y - least) });
  }
  return result;
}
