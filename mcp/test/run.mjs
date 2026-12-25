/** Every suite at once, each on its own port with its own storage. */
import { spawn } from "node:child_process";

const suites = {
  unit: ["--test", "--test-reporter=spec", "test/unit/*.test.mjs"],
  protocol: ["test/protocol.mjs"],
  rooms: ["test/rooms.mjs"],
  deletion: ["test/deletion.mjs"],
  inspector: ["test/inspector.mjs"],
  review: ["test/review.mjs"],
  "browser: shared drawings": ["test/browser-share.mjs"],
  "browser: live room": ["test/browser-live.mjs"],
  "browser: deleting": ["test/browser-delete.mjs"],
};
const wanted = Object.entries(suites).filter(([name]) => !process.argv[2] || name.startsWith(process.argv[2]));
const results = await Promise.all(
  wanted.map(
    ([name, args]) =>
      new Promise((done) => {
        const started = Date.now();
        let output = "";
        const child = spawn(process.execPath, args, { cwd: new URL("..", import.meta.url) });
        for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (output += data));
        child.on("close", (code) => done({ name, code, output, seconds: Math.round((Date.now() - started) / 1000) }));
      }),
  ),
);
for (const { name, output } of results) console.log(`\n===== ${name}\n${output.trim()}`);
console.log("");
for (const { name, code, seconds } of results) console.log(`${code === 0 ? "PASS" : "FAIL"}  ${name} (${seconds} s)`);
process.exit(results.every(({ code }) => code === 0) ? 0 : 1);
