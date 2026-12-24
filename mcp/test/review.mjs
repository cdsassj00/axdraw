/**
 * The cases handed to OpenAI's reviewers (plugin/plugin.json), acted out: the
 * calls an assistant would make for each prompt, checked against what the
 * case promises. Which tools the assistant really picks can only be seen in
 * ChatGPT itself.
 */
import { readFileSync } from "node:fs";
import { check, example, openLink, section, startSite, summary, toolCaller } from "./harness.mjs";

const { positive } = JSON.parse(readFileSync(new URL("../plugin/plugin.json", import.meta.url), "utf8")).extensions["com.openai"].review.test_cases;
const site = await startSite({ port: 8817 });
const raw = toolCaller(site.mcp, { ip: "198.51.100.30" });
const alive = async (url) => (await openLink(site.origin, url)).elements.filter((element) => !element.isDeleted);
const idOf = (result, key) => result.data.objects.find((object) => object.key === key)?.id;
const node = (id, label, more = {}) => ({ id, label, ...more });
const box = (label, x) => ({ id: label.replaceAll(" ", "-"), type: "rectangle", x, y: 0, width: 160, height: 80, label });
const apart = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;

const play = [
  async (call) => {
    const { data } = await call("axdraw_create_drawing", example("architecture-ai-agent"));
    const elements = await alive(data.url);
    const shapes = data.objects.filter((object) => object.key && !["arrow", "line", "frame"].includes(object.type));
    const nodes = shapes.filter((object) => example("architecture-ai-agent").diagram.nodes.some(({ id }) => id === object.key));
    return data.url.includes("/#share=") && nodes.length === example("architecture-ai-agent").diagram.nodes.length && nodes.every((a, i) => nodes.slice(i + 1).every((b) => apart(a, b))) && elements.some((element) => element.type === "arrow");
  },
  async (call) => {
    const nodes = [node("a", "Receive refund request"), node("b", "Check the order"), node("c", "Within 7 days?", { role: "decision" }), node("d", "Approve"), node("e", "Reject"), node("f", "Record the result")];
    const edges = [["a", "b"], ["b", "c"], ["c", "d", "Yes"], ["c", "e", "No"], ["d", "f"], ["e", "f"]].map(([from, to, label]) => ({ from, to, ...(label ? { label } : {}) }));
    const flow = await call("axdraw_create_drawing", { diagram: { kind: "flowchart", nodes, edges } });
    const before = JSON.stringify(await openLink(site.origin, flow.data.url));
    const { graph } = (await call("axdraw_read_drawing", { url: flow.data.url })).data;
    const seen = new Set();
    const tree = graph.nodes.map(({ id, label }) => {
      seen.add(id);
      const parent = graph.edges.find((edge) => edge.to === id && seen.has(edge.from))?.from;
      return { id, label, ...(parent ? { parent } : {}) };
    });
    const map = await call("axdraw_create_drawing", { diagram: { kind: "mindmap", nodes: tree } });
    const texts = (await alive(map.data.url)).map((element) => (element.text ?? "").replace(/\s+/g, " "));
    return graph.edges.filter((edge) => edge.label).length === 2 && nodes.every(({ label }) => texts.includes(label)) && JSON.stringify(await openLink(site.origin, flow.data.url)) === before;
  },
  async (call) => {
    const { data } = await call("axdraw_create_drawing", { elements: [box("Existing plan", 0)], link_type: "live" });
    const before = await alive(data.url);
    const added = await call("axdraw_draw_live", { room_url: data.url, ...example("process-onboarding") });
    const after = await alive(data.url);
    return data.url.includes("/#room=") && before.every((element) => JSON.stringify(after.find(({ id }) => id === element.id)) === JSON.stringify(element)) && added.data.objects.filter((object) => /^s\d$/.test(object.key ?? "")).every((step) => apart(step, before[0]));
  },
  async (call) => {
    const elements = [box("Draft", 0), box("Review", 260), box("Publish", 520), { type: "arrow", from: "Draft", to: "Review" }, { type: "arrow", from: "Review", to: "Publish" }];
    const first = await call("axdraw_create_drawing", { elements });
    const before = JSON.stringify(await openLink(site.origin, first.data.url));
    const review = idOf(first, "Review");
    const copy = await call("axdraw_copy_drawing", { url: first.data.url, updates: [{ id: review, text: "Legal review", backgroundColor: "#ffec99" }] });
    const changed = await alive(copy.data.url);
    return copy.data.url !== first.data.url && changed.find(({ id }) => id === review).backgroundColor === "#ffec99" && changed.some(({ containerId, text }) => containerId === review && text === "Legal review") && JSON.stringify(await openLink(site.origin, first.data.url)) === before;
  },
  async (call) => {
    const { data } = await call("axdraw_create_drawing", { elements: [box("A", 0), box("B", 260), box("C", 520)], link_type: "live" });
    const [a, b, c] = ["A", "B", "C"].map((key) => idOf({ data }, key));
    const spot = (list, id) => list.filter((element) => element.id === id).map(({ x, y }) => `${x},${y}`).join();
    const before = await alive(data.url);
    const gone = await call("axdraw_delete_live", { room_url: data.url, object_ids: [b] });
    const without = await alive(data.url);
    const [step] = gone.data.undo;
    await call(step.tool, { room_url: data.url, ...step.arguments });
    const back = await alive(data.url);
    return !spot(without, b) && [a, c].every((id) => spot(without, id) === spot(before, id)) && spot(back, b) === spot(before, b) && back.length === before.length;
  },
];

try {
  section("Five cases the reviewers will try");
  for (const [i, item] of positive.entries()) {
    const used = new Set();
    const call = async (name, args) => {
      used.add(name);
      const result = await raw(name, args);
      if (result.isError || result.error) throw new Error(`${name}: ${result.text || JSON.stringify(result.error)}`);
      return result;
    };
    check(item.description, await play[i](call));
    check("  with exactly the tools it names", [...used].sort().join(", ") === item.tools_triggered.split(", ").sort().join(", "), [...used]);
  }
  section("What must not work, if an assistant tries anyway");
  const figma = await raw("axdraw_read_drawing", { url: "https://www.figma.com/board/example" });
  check("another product's board is refused with a reason", figma.isError && figma.text.startsWith("LINK_NOT_ALLOWED"), figma.text);
  const library = await raw("axdraw_read_drawing", { url: `${site.origin}/#cloud=abcdef123456` });
  check("an account canvas is refused with a way forward", library.isError && library.text.startsWith("LINK_NOT_ALLOWED") && library.text.includes("#room="), library.text);
} catch (error) {
  check("ran to the end", false, error.stack);
} finally {
  await site.stop();
}
process.exit(summary() ? 0 : 1);
