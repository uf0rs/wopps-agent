import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";

const run = promisify(execFile);
const cli = path.resolve(import.meta.dirname, "..", "montage", "bin", "montage.mjs");

test("doctor --json reports the environment as machine-readable JSON", async () => {
  const { stdout } = await run(process.execPath, [cli, "doctor", "--json"]);
  const report = JSON.parse(stdout);
  assert.equal(typeof report.node, "string");
  assert.equal(typeof report.engine, "boolean");
  assert.equal(typeof report.ffmpeg, "boolean");
  assert.equal(typeof report.ready, "boolean");
  assert.equal(report.ready, report.engine && report.ffmpeg && report.ffprobe);
});
