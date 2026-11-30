// Renders the three WinGet manifests for a release.
//
// It is shared by the release asset builder and by the workflows that submit
// the package to microsoft/winget-pkgs: those download the published
// checksums.txt instead of shipping the manifests as release assets, so a
// release page only carries files a person actually wants to download.
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const PACKAGE_ID = "UF0RS.WOPPSAGENT";
const MANIFEST_VERSION = "1.10.0";
const REPO = "https://github.com/uf0rs/wopps-agent";

/** `checksums.txt` lines are `<sha256>  <filename>`; returns filename -> sha256. */
export function parseChecksums(text) {
  const checksums = {};
  for (const line of text.split("\n")) {
    const match = line.trim().match(/^([0-9a-f]{64})\s+(\S+)$/i);
    if (match) checksums[match[2]] = match[1].toLowerCase();
  }
  return checksums;
}

/**
 * @param {{version: string, checksums: Record<string,string>}} input
 * @returns {Record<string,string>} manifest filename -> content
 */
export function renderWingetManifests({ version, checksums }) {
  const schemaHeader = (type) =>
    `# yaml-language-server: $schema=https://aka.ms/winget-manifest.${type}.${MANIFEST_VERSION}.schema.json\n`;
  const common = `PackageIdentifier: ${PACKAGE_ID}\nPackageVersion: ${version}\n`;

  // Older releases shipped the Windows arm64 binary under the pre-rename name.
  const armAsset = ["wopps-agent-win-arm64.exe", "wopps-ai-win-arm64.exe"].find(
    (name) => checksums[name],
  );
  const missing = ["uf0rs.exe", armAsset].filter((name) => !name || !checksums[name]);
  if (missing.length) {
    throw new Error(
      `checksums.txt does not list ${missing.join(" or ")}; cannot render the WinGet installer manifest.`,
    );
  }

  const windowsUrl = `${REPO}/releases/download/v${version}/uf0rs.exe`;
  const windowsArmUrl = `${REPO}/releases/download/v${version}/${armAsset}`;

  return {
    [`${PACKAGE_ID}.yaml`]:
      `${schemaHeader("version")}${common}` +
      `DefaultLocale: en-US\nManifestType: version\nManifestVersion: ${MANIFEST_VERSION}\n`,
    [`${PACKAGE_ID}.installer.yaml`]:
      `${schemaHeader("installer")}${common}` +
      `InstallerType: portable\nUpgradeBehavior: install\nCommands:\n  - uf0rs\n` +
      `Installers:\n` +
      `  - Architecture: x64\n    InstallerUrl: ${windowsUrl}\n` +
      `    InstallerSha256: ${checksums["uf0rs.exe"]}\n` +
      `  - Architecture: arm64\n    InstallerUrl: ${windowsArmUrl}\n` +
      `    InstallerSha256: ${checksums[armAsset]}\n` +
      `ManifestType: installer\nManifestVersion: ${MANIFEST_VERSION}\n`,
    [`${PACKAGE_ID}.locale.en-US.yaml`]:
      `${schemaHeader("defaultLocale")}${common}` +
      `PackageLocale: en-US\nPublisher: UF0RS STUDIO\nPackageName: WOPPS AGENT\n` +
      `License: Proprietary\nShortDescription: Friendly terminal agent by uf0rs.\n` +
      `Description: Bilingual terminal agent for Windows, Linux, and macOS.\n` +
      `ManifestType: defaultLocale\nManifestVersion: ${MANIFEST_VERSION}\n`,
  };
}

/** Writes the manifests for `version` into `outDir`, reading sha256 sums from `checksumsFile`. */
export async function writeWingetManifests({ version, checksumsFile, outDir }) {
  const checksums = parseChecksums(await fs.readFile(checksumsFile, "utf8"));
  const manifests = renderWingetManifests({ version, checksums });
  await fs.mkdir(outDir, { recursive: true });
  for (const [name, content] of Object.entries(manifests)) {
    await fs.writeFile(path.join(outDir, name), content);
  }
  return Object.keys(manifests);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i]?.startsWith("--")) throw new Error(`Unexpected argument: ${argv[i]}`);
    args[argv[i].slice(2)] = argv[i + 1];
  }
  return args;
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  try {
    const { version, checksums, out } = parseArgs(process.argv.slice(2));
    if (!version || !checksums || !out) {
      throw new Error(
        "usage: node scripts/winget-manifests.js --version <x.y.z> --checksums <checksums.txt> --out <dir>",
      );
    }
    const names = await writeWingetManifests({
      version: version.replace(/^v/, ""),
      checksumsFile: checksums,
      outDir: out,
    });
    console.log(`Rendered ${names.length} WinGet manifests for ${version} in ${out}.`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
