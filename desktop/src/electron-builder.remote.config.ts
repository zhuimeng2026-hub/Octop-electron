import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Remote thin-shell packaging.
 *
 * Both this build and the local green build (electron-builder.config.ts) ship
 * no Python runtime — the shell is a pure client in either form (S7). The
 * difference is only where the Dashboard comes from: this one loads a remote
 * URL via REMOTE_DASHBOARD_URL baked in at build time (a frozen delivery form,
 * per PRD §4.1.1.1), while the local one embeds the static Dashboard under
 * resources/portable/packages/octop/dashboard. Neither needs a local backend,
 * a portable zip, nor an octop:// protocol handler.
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
  // No portable tree at all: the shell is a pure client (S7), and this frozen
  // remote form loads its Dashboard from the baked-in REMOTE_DASHBOARD_URL.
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
