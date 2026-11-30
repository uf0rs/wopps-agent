import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import packageJson from "../package.json" with { type: "json" };

const root = path.resolve(import.meta.dirname, "..");
const releaseRoot = path.join(root, "dist", "releases");
const assetRoot = path.join(root, "dist", "release-assets");
const version = packageJson.version;
const platforms = [
  { platform: "linux", arch: "x64", filename: "wopps-agent-linux-x64" },
  { platform: "linux", arch: "arm64", filename: "wopps-agent-linux-arm64" },
  { platform: "macos", arch: "x64", filename: "wopps-agent-macos-x64.tar.gz", archive: true },
  { platform: "macos", arch: "arm64", filename: "wopps-agent-macos-arm64.tar.gz", archive: true },
  { platform: "win", arch: "x64", filename: "uf0rs.exe", extension: ".exe" },
  { platform: "win", arch: "arm64", filename: "wopps-agent-win-arm64.exe", extension: ".exe" },
];

await fs.rm(assetRoot, { recursive: true, force: true });
await fs.mkdir(assetRoot, { recursive: true });
const checksums = {};

for (const target of platforms) {
  const source = path.join(releaseRoot, `${target.platform}-${target.arch}`, `uf0rs${target.extension || ""}`);
  const destination = path.join(assetRoot, target.filename);
  const sourceStat = await fs.stat(source);
  if (!sourceStat.isFile() || sourceStat.size === 0) throw new Error(`Release binary is missing or empty: ${source}`);
  if (target.archive) {
    execFileSync("tar", ["-czf", destination, "-C", path.dirname(source), path.basename(source)], { stdio: "inherit" });
  } else {
    await fs.copyFile(source, destination);
  }
  const bytes = await fs.readFile(destination);
  checksums[target.filename] = createHash("sha256").update(bytes).digest("hex");
}

await fs.copyFile(path.join(root, "install.sh"), path.join(assetRoot, "install.sh"));
await fs.copyFile(path.join(root, "uf0rs-install.cmd"), path.join(assetRoot, "uf0rs-install.cmd"));

// The `/montage` studio kit ships as an archive so binary installs can deploy it too.
const montageArchive = path.join(assetRoot, "montage-kit.tar.gz");
execFileSync("tar", ["-czf", montageArchive, "-C", root, "montage"], { stdio: "inherit" });
checksums["montage-kit.tar.gz"] = createHash("sha256").update(await fs.readFile(montageArchive)).digest("hex");

await fs.writeFile(path.join(assetRoot, "checksums.txt"), `${Object.entries(checksums).map(([name, hash]) => `${hash}  ${name}`).join("\n")}\n`);

// The WinGet manifests stay out of the release: the submit job regenerates
// them from checksums.txt with scripts/winget-manifests.js, so the download
// list only carries files a person actually wants.
console.log(`Prepared WOPPS AGENT ${version} release assets in ${assetRoot}.`);
