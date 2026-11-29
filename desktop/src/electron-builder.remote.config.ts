import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Remote thin-shell packaging.
 *
 * Unlike electron-builder.config.ts (local NSIS build that bundles the full
 * Python runtime), this build ships only the Electron shell. The shell loads
 * a remote Dashboard via the REMOTE_DASHBOARD_URL baked in at build time, so
 * no local backend, no portable zip and no octop:// protocol are needed.
 *
 * Produces, under release-remote/:
 *   - Octop-remote-windows-amd64-<version>.exe   (single-file portable)
 *   - win-unpacked/Octop.exe                     (extracted directory)
 */
const pkg = JSON.parse(readFileSync(resolve(__dirname, "package.json"), "utf8")) as {
  version: string;
};
const productVersion = process.env.OCTOP_VERSION ?? pkg.version;
const electronVersion = productVersion.replace(
  /^(\d+\.\d+\.\d+)(a|b|rc)(\d+)$/,
  (_match, base: string, stage: string, number: string) =>
    `${base}-${{ a: "alpha", b: "beta", rc: "rc" }[stage as "a" | "b" | "rc"]}.${number}`,
);
if (!/^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/.test(electronVersion)) {
  throw new Error(`Unsupported Octop release version: ${productVersion}`);
}
const artifactName = `Octop-remote-windows-amd64-${productVersion}.\${ext}`;

export default {
  extraMetadata: { version: electronVersion },
  artifactName,
  appId: "com.tencent.octop.remote",
  productName: "Octop Remote",
  asar: true,
  electronLanguages: ["en", "zh_CN"],
  // No portable zip: the shell never starts a local backend in remote mode.
  extraResources: [
    { from: "resources/icon.ico", to: "icon.ico" },
    { from: "resources/icon.png", to: "icon.png" },
  ],
  files: ["out/**/*", "package.json"],
  directories: { output: "release-remote", buildResources: "resources" },
  win: {
    icon: "resources/icon.ico",
    target: ["portable", "dir"],
  },
  publish: null,
} as const;
