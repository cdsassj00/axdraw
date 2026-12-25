import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { draw, keyed, lib } from "./load.mjs";

const dir = new URL("../../examples/", import.meta.url);
const examples = readdirSync(dir).filter((file) => !file.startsWith("elements-")).map((file) => [file.replace(".json", ""), JSON.parse(readFileSync(new URL(file, dir), "utf8")).diagram]);

const overlap = (a, b, gap = 0) => a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;

/** What has to hold for any diagram, however odd its input. */
function sound(sketch, spec, name, { crossings = 0 } = {}) {
  const nodes = [...keyed(sketch)].filter(([key]) => spec.nodes.some((node) => node.id === key)).map(([, object]) => object);
  assert.equal(nodes.length, spec.nodes.length, `${name}: every node drawn`);
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) assert.ok(!overlap(nodes[i], nodes[j], 8), `${name}: ${nodes[i].key} and ${nodes[j].key} overlap`);

  const byId = new Map(sketch.elements.map((element) => [element.id, element]));
  assert.equal(byId.size, sketch.elements.length, `${name}: unique ids`);
  let through = 0;
  for (const element of sketch.elements) {
    for (const field of ["x", "y", "width", "height"]) assert.ok(Number.isFinite(element[field]), `${name}: ${field} of ${element.type}`);
    for (const entry of element.boundElements ?? []) assert.ok(byId.has(entry.id), `${name}: dangling boundElements`);
    if (element.type === "text" && element.containerId) {
      const box = byId.get(element.containerId);
      assert.ok(box.boundElements.some((entry) => entry.id === element.id), `${name}: label not attached both ways`);
      if (box.type !== "arrow") {
        assert.ok(element.height <= box.height + 0.5, `${name}: label "${element.originalText}" taller than its ${box.type}`);
        assert.ok(element.width <= box.width + 0.5, `${name}: label "${element.originalText}" wider than its ${box.type}`);
      }
    }
    if (element.type !== "arrow" && element.type !== "line") continue;
    const ends = [element.startBinding, element.endBinding];
    for (const binding of ends) {
      if (!binding) continue;
      const shape = byId.get(binding.elementId);
      assert.ok(shape, `${name}: arrow bound to nothing`);
      assert.ok(shape.boundElements.some((entry) => entry.id === element.id), `${name}: arrow not attached both ways`);
    }
    const path = element.points.map(([x, y]) => [element.x + x, element.y + y]);
    for (const node of nodes) {
      if (ends.some((binding) => binding?.elementId === node.id)) continue;
      const hit = path.slice(1).some(([x2, y2], i) => {
        const [x1, y1] = path[i];
        for (let t = 0; t <= 1; t += 0.02) {
          const [x, y] = [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t];
          if (x > node.x + 3 && x < node.x + node.width - 3 && y > node.y + 3 && y < node.y + node.height - 3) return true;
        }
        return false;
      });
      if (hit) through++;
    }
  }
  assert.ok(through <= crossings, `${name}: ${through} connector(s) run through a node`);
  return through;
}

for (const [name, spec] of examples) {
  test(`example ${name} is sound`, () => {
    const sketch = draw(spec);
    sound(sketch, spec, name);
    assert.deepEqual(sketch.warnings, []);
  });
  test(`example ${name} reads back as the same graph`, () => {
    const sketch = draw(spec);
    const reading = lib.read(sketch.elements, { limit: 300, offset: 0 });
    const ids = keyed(sketch);
    const label = new Map(spec.nodes.map((node) => [ids.get(node.id).id, node]));
    const nodes = reading.graph.nodes.filter((node) => label.has(node.id));
    assert.equal(nodes.length, spec.nodes.length);
    for (const node of nodes) {
      assert.equal(node.label, label.get(node.id).label);
      if (label.get(node.id).detail) assert.equal(node.detail, label.get(node.id).detail);
    }
    const pairs = (list) => list.map(({ from, to, label: text }) => `${from}>${to}:${text ?? ""}`).sort();
    const expected = [
      ...(spec.edges ?? []).map((edge) => ({ from: ids.get(edge.from).id, to: ids.get(edge.to).id, label: edge.label })),
      ...spec.nodes.filter((node) => node.parent).map((node) => ({ from: ids.get(node.parent).id, to: ids.get(node.id).id })),
    ];
    if (expected.length) assert.deepEqual(pairs(reading.graph.edges), pairs(expected));
    assert.ok(reading.graph.edges.every((edge) => !edge.guessed));
    for (const group of spec.groups ?? []) assert.ok(reading.graph.zones.some((zone) => zone.label === group.label), `zone ${group.label}`);
  });
}

test("the element example uses every type and draws without warnings", () => {
  const input = JSON.parse(readFileSync(new URL("elements-everything.json", dir), "utf8"));
  const sketch = new lib.Sketch(lib.randomIdSource(), []);
  lib.drawElements(sketch, lib.elementsSchema.parse(input.elements), { font: "hand", background: input.background });
  assert.deepEqual(sketch.warnings, []);
  const types = new Set(sketch.elements.map((element) => element.type));
  for (const type of ["rectangle", "ellipse", "diamond", "text", "line", "arrow", "freedraw", "frame"]) assert.ok(types.has(type), type);
});

test("a connector that goes around keeps off the ones already there", () => {
  const sketch = new lib.Sketch(lib.randomIdSource(), []);
  lib.drawElements(
    sketch,
    lib.elementsSchema.parse([
      { type: "rectangle", id: "a", x: 0, y: 0, width: 200, height: 100, label: "가" },
      { type: "rectangle", id: "b", x: 360, y: 0, width: 200, height: 100, label: "나" },
      { type: "rectangle", id: "c", x: 0, y: 260, width: 200, height: 100, label: "다" },
      { type: "arrow", id: "round", from: "b", to: "c", route: "elbow" },
      { type: "arrow", id: "straight", from: "a", to: "b", label: "곧은 화살표입니다" },
    ]),
    { font: "hand", background: "#ffffff" },
  );
  const of = (key) => sketch.elements.find((element) => element.id === sketch.objects.find((object) => object.key === key).id);
  const path = (key) => of(key).points.map(([x, y]) => ({ x: of(key).x + x, y: of(key).y + y }));
  const [p, q] = path("straight");
  const round = path("round");
  for (let i = 1; i < round.length; i++) {
    const [a, b] = [round[i - 1], round[i]];
    const along = Math.abs(a.y - b.y) < 1 && Math.abs(a.y - p.y) < 8 && Math.min(Math.max(a.x, b.x), q.x) - Math.max(Math.min(a.x, b.x), p.x) > 1;
    assert.ok(!along, "runs on top of the straight one");
  }
  // The words leave the arrowhead free.
  const tag = sketch.elements.find((element) => element.id === sketch.objects.find((object) => object.key === "straight").part_ids[0]);
  assert.ok(tag.x + tag.width <= q.x - 30 || tag.width > q.x - p.x - 40, `tag ends at ${tag.x + tag.width}, head starts at ${q.x - 34}`);
});

/** Labels that hide an arrowhead of their own connector. */
function hiddenHeads(sketch, spec) {
  const ids = keyed(sketch);
  const byId = new Map(sketch.elements.map((element) => [element.id, element]));
  const hidden = [];
  for (const edge of spec.edges.filter((edge) => edge.label)) {
    const arrow = byId.get(ids.get(`${edge.from}->${edge.to}`).id);
    const text = sketch.elements.find((element) => element.type === "text" && element.originalText === edge.label);
    const tag = byId.get(text.containerId);
    const path = arrow.points.map(([x, y]) => [arrow.x + x, arrow.y + y]);
    const ends = [[arrow.startArrowhead, path[0], path[1]], [arrow.endArrowhead, path.at(-1), path.at(-2)]];
    for (const [kind, tip, before] of ends) {
      if (kind === "none") continue;
      const length = Math.hypot(before[0] - tip[0], before[1] - tip[1]);
      const size = Math.min(length / 2, 30 + arrow.strokeWidth * 2);
      const back = tip.map((value, i) => value + ((before[i] - value) / length) * size);
      const head = { x: Math.min(tip[0], back[0]), y: Math.min(tip[1], back[1]), width: Math.abs(tip[0] - back[0]), height: Math.abs(tip[1] - back[1]) };
      if (overlap(tag, head)) hidden.push(`${edge.label} ${kind === arrow.startArrowhead && tip === path[0] ? "start" : "end"}`);
    }
  }
  return hidden;
}

test("labels leave both arrowheads of a two-way connector free", () => {
  const nodes = ["사용자", "브라우저 UI", "에이전트 루프", "LLM", "MCP 도구", "격리 실행환경", "데이터 저장소"].map((label, i) => ({ id: `n${i}`, label }));
  const edges = [[0, 1, "요청·응답"], [1, 2, "입력 전달"], [2, 3, "추론"], [2, 4, "도구 호출"], [2, 5, "코드 실행"], [4, 6, "조회·저장"]].map(([from, to, label]) => ({ from: `n${from}`, to: `n${to}`, label, arrows: "both" }));
  for (const kind of ["flowchart", "architecture"]) for (const direction of ["down", "right"]) for (const spacing of ["compact", "normal", "wide"]) {
    const spec = { kind, direction, nodes, edges, style: { spacing } };
    const sketch = draw(spec);
    sound(sketch, spec, `${kind} ${direction} ${spacing}`);
    assert.deepEqual(hiddenHeads(sketch, spec), [], `${kind} ${direction} ${spacing}`);
  }
});

const WORDS = ["접수", "승인 요청 확인", "데이터 정합성 검증 및 보정", "Review", "Kubernetes ingress controller", "고객센터", "A", "초장문라벨이띄어쓰기없이계속이어지는경우를확인합니다", "로그", "결제 게이트웨이 연동 상태 점검과 알림"];
function random(seed) {
  let state = seed * 2654435761 % 4294967296;
  return () => ((state = (state * 1664525 + 1013904223) % 4294967296) / 4294967296);
}
function randomDiagram(seed) {
  const next = random(seed + 1);
  const pick = (list) => list[Math.floor(next() * list.length)];
  const kind = ["flowchart", "architecture", "process", "mindmap"][seed % 4];
  const count = 1 + Math.floor(next() * (kind === "process" ? 12 : 26));
  const groups = kind === "architecture" && next() > 0.3 ? Array.from({ length: 1 + Math.floor(next() * 4) }, (_, i) => ({ id: `g${i}`, label: pick(WORDS) })) : undefined;
  const nodes = Array.from({ length: count }, (_, i) => ({
    id: `n${i}`,
    label: pick(WORDS),
    ...(next() > 0.7 ? { detail: `${pick(WORDS)}, ${pick(WORDS)}` } : {}),
    ...(kind === "flowchart" && next() > 0.75 ? { role: "decision" } : {}),
    ...(kind === "mindmap" && i > 0 ? { parent: `n${Math.floor(next() * i)}` } : {}),
    ...(groups && next() > 0.25 ? { group: pick(groups).id } : {}),
  }));
  const edges = [];
  if (kind === "flowchart" || kind === "architecture") {
    const seen = new Set();
    for (let i = 0; i < count * 1.3; i++) {
      const [a, b] = [Math.floor(next() * count), Math.floor(next() * count)];
      if (a === b || seen.has(`${a}-${b}`)) continue;
      seen.add(`${a}-${b}`);
      edges.push({ from: `n${a}`, to: `n${b}`, ...(next() > 0.6 ? { label: pick(["예", "아니오", "비동기 이벤트", "HTTPS"]) } : {}) });
    }
  }
  return {
    kind,
    ...(next() > 0.5 ? { title: pick(WORDS) } : {}),
    nodes,
    ...(edges.length ? { edges } : {}),
    ...(groups ? { groups } : {}),
    ...(next() > 0.6 ? { direction: "right" } : {}),
    style: { theme: pick(["pastel", "solid", "outline", "mono"]), font: pick(["hand", "pretendard", "serif", "code"]), spacing: pick(["compact", "normal", "wide"]) },
  };
}

test("240 random diagrams stay sound", () => {
  let through = 0;
  let slowest = 0;
  let labels = 0;
  let hidden = 0;
  for (let seed = 0; seed < 240; seed++) {
    const spec = randomDiagram(seed);
    const start = performance.now();
    const sketch = draw(spec);
    slowest = Math.max(slowest, performance.now() - start);
    const hits = sound(sketch, spec, `seed ${seed} (${spec.kind})`, { crossings: 3 });
    if (hits) console.log(`    seed ${seed} ${spec.kind} ${spec.nodes.length}: ${hits}`);
    through += hits;
    if (!spec.edges) continue;
    const twoWay = { ...spec, edges: spec.edges.map((edge, i) => ({ ...edge, arrows: "both", ...(edge.label ? { label: `${edge.label} ${i}` } : {}) })) };
    labels += twoWay.edges.filter((edge) => edge.label).length;
    hidden += hiddenHeads(draw(twoWay), twoWay).length;
  }
  console.log(`    arrowheads hidden: ${hidden} by ${labels} labels`);
  assert.ok(hidden <= labels * 0.01, `${hidden} arrowheads hidden by ${labels} labels`);
  console.log(`    connectors through nodes: ${through}, slowest ${slowest.toFixed(0)} ms`);
  assert.ok(through <= 12, `${through} connectors run through nodes`);
});

test("the largest allowed diagram is drawn in reasonable time", () => {
  const nodes = Array.from({ length: lib.LIMITS.diagramNodes }, (_, i) => ({ id: `n${i}`, label: `단계 ${i}번 처리와 확인` }));
  const next = random(7);
  const edges = [...new Set(Array.from({ length: lib.LIMITS.diagramEdges }, () => `${Math.floor(next() * 60)}>${Math.floor(next() * 60)}`))].map((pair) => pair.split(">")).filter(([a, b]) => a !== b).map(([a, b]) => ({ from: `n${a}`, to: `n${b}` }));
  const start = performance.now();
  sound(draw({ kind: "flowchart", nodes, edges }), { nodes }, "largest", { crossings: 0 });
  const took = performance.now() - start;
  console.log(`    ${edges.length} edges, ${took.toFixed(0)} ms`);
  assert.ok(took < 3000);
});

test("broken diagrams are refused", () => {
  const bad = [
    { kind: "flowchart", nodes: [] },
    { kind: "flowchart", nodes: [{ id: "a", label: "A" }], edges: [{ from: "a", to: "zz" }] },
    { kind: "flowchart", nodes: [{ id: "a", label: "A" }, { id: "a", label: "B" }] },
    { kind: "mindmap", nodes: [{ id: "a", label: "A", parent: "b" }, { id: "b", label: "B", parent: "a" }] },
    { kind: "architecture", nodes: [{ id: "a", label: "A", group: "nope" }] },
    { kind: "flowchart", nodes: [{ id: "a", label: "A", color: 'red" onload="x' }] },
    { kind: "flowchart", nodes: Array.from({ length: 61 }, (_, i) => ({ id: `n${i}`, label: "x" })) },
  ];
  for (const spec of bad) assert.throws(() => draw(spec), undefined, JSON.stringify(spec).slice(0, 80));
});
