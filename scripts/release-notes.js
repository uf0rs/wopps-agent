// Writes the release notes for a tag to stdout.
//
// The notes list what changed since the previous release plus a table of the
// assets, so a release page explains itself instead of showing only a compare
// link. The asset table comes from --assets-file when given (one filename per
// line) and otherwise from dist/release-assets/checksums.txt, which is already
// written by prepare:release before the notes are generated in CI.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const tag = argv[0];

if (!tag || tag.startsWith("--")) {
  console.error(
    "usage: node scripts/release-notes.js <tag> [--out <path>] [--assets-file <path>] [--checksums <path>]",
  );
  process.exit(1);
}

function readOption(name) {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? null : argv[index + 1];
}

const git = (...args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const version = tag.replace(/^v/, "");
const repo = "https://github.com/uf0rs/wopps-agent";

let previous = "";
try {
  previous = git("describe", "--tags", "--abbrev=0", `${tag}^`);
} catch {
  previous = "";
}
if (previous === tag) previous = "";

const range = previous ? `${previous}..${tag}` : tag;
const changes = git("log", "--pretty=%s", "-40", range)
  .split("\n")
  .map((line) => line.trim())
  .filter(Boolean)
  // Version bumps are meaningless to someone reading the release.
  .filter((line) => !/^chore\(release\)/.test(line));

// Purpose of each asset; anything unknown still gets listed, just without a gloss.
const PURPOSES = {
  "uf0rs-install.cmd": "Windows, one-click installer / установщик одним кликом",
  "install.sh": "Linux and macOS installer / установщик",
  "uf0rs.exe": "Windows x64",
  "wopps-agent-win-arm64.exe": "Windows arm64",
  "wopps-ai-win-arm64.exe": "Windows arm64",
  "wopps-agent-linux-x64": "Linux x64",
  "wopps-agent-linux-arm64": "Linux arm64",
  "wopps-ai-linux-x64": "Linux x64",
  "wopps-ai-linux-arm64": "Linux arm64",
  "wopps-agent-macos-x64.tar.gz": "macOS Intel",
  "wopps-agent-macos-arm64.tar.gz": "macOS Apple Silicon",
  "wopps-ai-macos-x64.tar.gz": "macOS Intel",
  "wopps-ai-macos-arm64.tar.gz": "macOS Apple Silicon",
  "montage-kit.tar.gz": "`/montage` studio kit / комплект монтажа",
  "checksums.txt": "SHA-256 checksums / контрольные суммы",
};

function readAssetNames() {
  const assetsFile = readOption("assets-file");
  if (assetsFile) {
    return fs
      .readFileSync(assetsFile, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  }
  const checksumsFile = readOption("checksums") || path.join(root, "dist", "release-assets", "checksums.txt");
  if (fs.existsSync(checksumsFile)) {
    return fs
      .readFileSync(checksumsFile, "utf8")
      .split("\n")
      .map((line) => line.trim().split(/\s+/)[1])
      .filter(Boolean)
      .concat("uf0rs-install.cmd", "install.sh", "checksums.txt");
  }
  return null;
}

const assets = readAssetNames();
const assetLines = assets
  ? assets.map((name) => `| \`${name}\` | ${PURPOSES[name] || "—"} |`)
  : ["| — | — |"];

const lines = [
  `**WOPPS Agent ${version}** — терминальный ИИ-агент UF0RS STUDIO.`,
  `**WOPPS Agent ${version}** is the terminal AI agent by UF0RS STUDIO.`,
  "",
  "### Что нового / What's changed",
  "",
  ...(changes.length
    ? changes.map((line) => `- ${line}`)
    : ["- См. предыдущие релизы / see earlier releases"]),
  "",
  "### Ассеты / Assets",
  "",
  "| Файл / File | Назначение / Purpose |",
  "| --- | --- |",
  ...assetLines,
  "",
  `Полная инструкция по установке — в [README](${repo}#readme).`,
  `Full install guide — in the [README](${repo}#readme).`,
  "",
];

if (previous) {
  lines.push(`**Full Changelog**: ${repo}/compare/${previous}...${tag}`, "");
}

// Written straight to disk when --out is given: piping stdout through a shell
// whose console encoding is not UTF-8 mangles the Cyrillic in the notes.
const output = `${lines.join("\n")}\n`;
const outFile = readOption("out");
if (outFile) {
  fs.writeFileSync(outFile, output, "utf8");
  console.error(`Wrote release notes for ${tag} to ${outFile}.`);
} else {
  process.stdout.write(output);
}
