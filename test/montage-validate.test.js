import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const run = promisify(execFile);
const cli = path.resolve(import.meta.dirname, "..", "montage", "bin", "montage.mjs");

const validate = async (dir) => {
  try {
    const { stdout } = await run(process.execPath, [cli, "validate", dir, "--json"]);
    return { code: 0, output: stdout };
  } catch (error) {
    return { code: error.code ?? 1, output: `${error.stdout ?? ""}${error.stderr ?? ""}` };
  }
};

test("validate accepts a fresh project and rejects a broken one", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wopps-validate-"));
  const dir = path.join(root, "video");
  await run(process.execPath, [cli, "init", dir, "--title", "Тест", "--seconds", "30"]);

  const clean = await validate(dir);
  assert.equal(clean.code, 0);
  const cleanReport = JSON.parse(clean.output);
  assert.equal(cleanReport.ok, true);
  assert.equal(cleanReport.scenes, 3);

  await fs.writeFile(
    path.join(dir, "scenes.json"),
    JSON.stringify({
      scenes: [
        { id: "s01", type: "teleport", vo: "x" },
        { id: "s01", type: "statement" },
        { id: "s03", type: "screenshot", screenshot: "assets/missing.png" },
      ],
    }),
  );
  const failed = await validate(dir);
  assert.equal(failed.code, 1);
  const report = JSON.parse(failed.output);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((message) => message.includes('неизвестный тип "teleport"')));
  assert.ok(report.errors.some((message) => message.includes('id "s01" уже встречался')));
  assert.ok(report.errors.some((message) => message.includes("файл скриншота не найден")));
});

test("validate reads json files that carry a UTF-8 BOM", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wopps-validate-bom-"));
  const dir = path.join(root, "video");
  await run(process.execPath, [cli, "init", dir, "--title", "Тест", "--seconds", "30"]);
  const scenes = await fs.readFile(path.join(dir, "scenes.json"), "utf8");
  await fs.writeFile(path.join(dir, "scenes.json"), "\uFEFF" + scenes);

  const result = await validate(dir);
  assert.equal(result.code, 0);
  assert.equal(JSON.parse(result.output).ok, true);
});
