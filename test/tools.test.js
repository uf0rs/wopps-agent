import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import { executeTool } from "../src/tools.js";

const run = (command) => executeTool("run_command", { command }, os.tmpdir(), async () => true, () => {});

test("run_command keeps the beginning and the end of long output", async () => {
  const result = await run(`node -e "process.stdout.write('A'.repeat(45000)); process.stderr.write('TAIL-ERROR')"`);
  assert.match(result, /^Exit code: 0\nAAAA/);
  assert.ok(result.includes("[output truncated]"), "marks the cut");
  assert.ok(result.includes("TAIL-ERROR"), "keeps the tail where failures land");
  assert.ok(result.length < 60_000, "stays bounded");
});

test("run_command returns short output untouched", async () => {
  const result = await run(`node -e "process.stdout.write('hello')"`);
  assert.match(result, /^Exit code: 0\nhello$/);
});
