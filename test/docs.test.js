import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const DOCS = [
  "README.md",
  "README.en.md",
  "docs/MONTAGE.md",
  "montage/README.md",
  "montage/config/agent/montage.md",
  "montage/config/command/montage.md",
  "montage/config/skill/montage-scenes/SKILL.md",
  "montage/config/skill/montage-pipeline/SKILL.md",
];

// A file saved in the wrong encoding once shipped as mojibake ("Р СѓСЃСЃРєР°СЏ").
test("docs are clean UTF-8 without mojibake", () => {
  const mojibake = /вЂ|в†|Р Сѓ|РєР°|РїРѕ|Р Сџ/;
  for (const file of DOCS) {
    const text = read(file);
    assert.ok(!text.includes("\uFFFD"), `${file} contains replacement characters`);
    assert.ok(!mojibake.test(text), `${file} contains double-encoded text`);
  }
});

test("every relative markdown link in the docs points at a real file", () => {
  for (const file of DOCS) {
    const text = read(file);
    for (const match of text.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      const target = match[1];
      if (/^(https?:|mailto:)/.test(target)) continue;
      const resolved = path.resolve(path.dirname(path.join(root, file)), target);
      assert.ok(fs.existsSync(resolved), `${file} links to missing ${target}`);
    }
  }
});

// Docs used to advertise 12 scene types while the engine registry ships 13.
test("documented scene counts match the engine registry", () => {
  const registry = read("montage/engine/src/scenes/index.ts");
  const block = registry.match(/export const REGISTRY[^=]*=\s*\{([\s\S]*?)\n\};/);
  assert.ok(block, "REGISTRY block found");
  const count = [...block[1].matchAll(/^\s{2}\w+:/gm)].length;
  assert.ok(count >= 10, `registry lists ${count} scene types`);

  for (const file of DOCS) {
    for (const match of read(file).matchAll(/(\d+)\s+(?:тип\w*|scene types?)\s+сцен|(\d+)\s+scene types/gi)) {
      const documented = Number(match[1] ?? match[2]);
      assert.equal(documented, count, `${file} documents ${documented} scene types, registry has ${count}`);
    }
  }
});
