// Writes the release notes for a tag to stdout.
//
// The notes list what changed since the previous release plus a table of the
// uploaded assets, so a release page explains itself instead of showing only a
// compare link.
import { execFileSync } from "node:child_process";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const tag = process.argv[2];

if (!tag) {
  console.error("usage: node scripts/release-notes.js <tag>");
  process.exit(1);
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

const assets = [
  ["`uf0rs-install.cmd`", "Windows, one-click installer / установщик одним кликом"],
  ["`uf0rs.exe`", "Windows x64"],
  ["`wopps-agent-win-arm64.exe`", "Windows arm64"],
  ["`wopps-agent-linux-x64`", "Linux x64"],
  ["`wopps-agent-linux-arm64`", "Linux arm64"],
  ["`wopps-agent-macos-x64.tar.gz`", "macOS Intel"],
  ["`wopps-agent-macos-arm64.tar.gz`", "macOS Apple Silicon"],
  ["`install.sh`", "Linux and macOS installer / установщик"],
  ["`montage-kit.tar.gz`", "`/montage` studio kit / комплект монтажа"],
  ["`checksums.txt`", "SHA-256 checksums / контрольные суммы"],
];

const lines = [
  `**WOPPS Agent ${version}** — терминальный ИИ-агент UF0RS STUDIO.`,
  `**WOPPS Agent ${version}** is the terminal AI agent by UF0RS STUDIO.`,
  "",
  "### Что нового / What's changed",
  "",
  ...(changes.length ? changes.map((line) => `- ${line}`) : "- См. предыдущие релизы / see earlier releases"),
  "",
  "### Ассеты / Assets",
  "",
  "| Файл / File | Назначение / Purpose |",
  "| --- | --- |",
  ...assets.map(([file, purpose]) => `| ${file} | ${purpose} |`),
  "",
  `Полная инструкция по установке — в [README](${repo}#readme).`,
  `Full install guide — in the [README](${repo}#readme).`,
  "",
];

if (previous) {
  lines.push(`**Full Changelog**: ${repo}/compare/${previous}...${tag}`, "");
}

process.stdout.write(`${lines.join("\n")}\n`);
