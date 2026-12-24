/** The source is TypeScript shared with the app; bundle it once and import that. */
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const names = ["backend", "build", "colors", "diagram", "edit", "errors", "ids", "inspect", "limits", "links", "room", "schema", "sketch", "tools"];
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: { contents: [...names.map((name) => `export * from "./src/core/${name}";`), 'export * from "./src/limiter";', 'export * from "../src/element/bounds";', 'export { mergeElements } from "../src/scene/merge";'].join("\n"), resolveDir: root, loader: "ts" },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  target: "node20",
  sourcemap: "inline",
});
export const lib = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

export function draw(diagram, existing = []) {
  const sketch = new lib.Sketch(lib.randomIdSource(), existing);
  lib.drawDiagram(sketch, lib.diagramSchema.parse(diagram));
  return sketch;
}
/** Nodes of a sketch by the ids given in the spec. */
export const keyed = (sketch) => new Map(sketch.objects.filter((object) => object.key).map((object) => [object.key, object]));
export function throwsCode(assert, work, code) {
  assert.throws(work, (error) => {
    assert.equal(error.code, code, error.message);
    return true;
  });
}
