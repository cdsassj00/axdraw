/** The official MCP Inspector, in its command-line mode, against both ways in. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { check, example, openLink, ROOT, section, startSite, summary } from "./harness.mjs";

const run = promisify(execFile);
const [COMMAND, ...FIRST] = (process.env.INSPECTOR ?? "npx --yes @modelcontextprotocol/inspector@2").split(" ");
const TOOLS = ["axdraw_copy_drawing", "axdraw_create_drawing", "axdraw_delete_live", "axdraw_draw_live", "axdraw_read_drawing", "axdraw_update_live"];
const site = await startSite({ port: 8816 });

async function inspect(...args) {
  const { stdout } = await run(COMMAND, [...FIRST, "--cli", ...args], { maxBuffer: 1 << 24, timeout: 45_000 });
  return JSON.parse(stdout);
}

try {
  // The Inspector starts stdio servers with a clean environment, so the
  // address of the local site has to be handed over: the default is axdraw.org.
  const targets = { "Streamable HTTP": [site.mcp, "--transport", "http"], stdio: [process.execPath, join(ROOT, "mcp/index.js"), "-e", `AXDRAW_ORIGIN=${site.origin}`] };
  const seen = await Promise.all(
    Object.entries(targets).map(async ([name, target]) => {
      const diagram = JSON.stringify(example("flowchart-refund").diagram);
      const [listed, called] = await Promise.all([
        inspect(...target, "--method", "tools/list"),
        inspect(...target, "--method", "tools/call", "--tool-name", "axdraw_create_drawing", "--tool-arg", `diagram=${diagram}`),
      ]);
      return { name, listed, called };
    }),
  );
  for (const { name, listed, called } of seen) {
    section(`Inspector over ${name}`);
    check("lists the six tools", listed.tools.map((tool) => tool.name).sort().join() === TOOLS.join(), listed.tools.map((tool) => tool.name));
    check("every hint is an explicit yes or no", listed.tools.every(({ annotations }) => ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"].every((hint) => typeof annotations?.[hint] === "boolean")));
    check("a call draws", !called.isError && called.structuredContent?.status === "created", called.content?.[0]?.text);
    check("and its link holds the drawing", (await openLink(site.origin, called.structuredContent.url)).elements.length > 20);
  }
} catch (error) {
  check("ran to the end", false, `${error.message}\n${error.stdout ?? ""}`.slice(0, 1500));
} finally {
  await site.stop();
}
process.exit(summary() ? 0 : 1);
