import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { macPrivacyExtendInfo, writeMacPrivacyLocalizations } from "./mac-privacy-plist";

// The Python release version is authoritative. electron-builder needs SemVer in
// package metadata, while bundled runtime names keep the original PEP 440 value
// (e.g. 1.0.3b1 -> 1.0.3-beta.1 in the Electron metadata only).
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
const artifactName = process.env.OCTOP_PLATFORM
  ? `Octop-desktop-${process.env.OCTOP_PLATFORM}-${productVersion}.\${ext}`
  : `Octop-desktop-\${os}-\${arch}-\${version}.\${ext}`;
const productName = "Octop";

// Windows artifact set. `zip` stays the default so CI and other callers that
// load this config directly keep producing exactly one artifact. scripts/build-exe.ps1
// sets OCTOP_WIN_TARGETS from -Target so a single build can emit both the green
// zip and the single-file portable exe (no installer wizard, no registry writes).
// Only no-install targets are allowed; reject nsis/nsis-web/msi/etc. so an
// environment override cannot bring the installer back.
const winTargetAllowlist = new Set(["zip", "portable", "dir"]);
const requestedWinTargets = (process.env.OCTOP_WIN_TARGETS ?? "zip")
  .split(",")
  .map((target) => target.trim())
  .filter(Boolean);
const disabledWinTargets = requestedWinTargets.filter((target) => !winTargetAllowlist.has(target));
if (disabledWinTargets.length > 0) {
  throw new Error(
    `Windows installer targets are disabled: ${disabledWinTargets.join(", ")}. Octop only ships green targets (${[...winTargetAllowlist].join(", ")}).`,
  );
}
const winTargets = requestedWinTargets.length > 0 ? requestedWinTargets : ["zip"];

export default {
  extraMetadata: { version: electronVersion },
  artifactName,
  // Distinct from the Blender Octop app (com.tencent.octop) and its remote
  // shell (com.tencent.octop.remote) so both installs can run side by side
  // with separate userData, locks, caches and update channels.
  appId: "com.tencent.octop.video",
  productName,
  // extraResources places the Dashboard tree outside asar. S7: the shell is a
  // pure client — this tree holds ONLY static frontend files under
  // portable/packages/octop/dashboard. No Python runtime, no portable zip.
  // Business API/WS go to the external backend baked in at build time.
  asar: true,
  // build-exe.ps1 points this at the project-local node_modules/electron/dist
  // when it is complete. Reusing it avoids the electron zip download entirely:
  // the domestic mirror can hang on that request until its 600s timeout, and
  // an offline build should not need the network at all. Unset on CI unless
  // the caller opts in, so the default download behaviour is unchanged.
  ...(process.env.OCTOP_ELECTRON_DIST
    ? { electronDist: process.env.OCTOP_ELECTRON_DIST }
    : {}),
  // Bare "en" also keeps en-* region packs. zh_CN does not keep zh_TW.
  // zh-Hans InfoPlist.strings are written in afterPack, after this filter.
  electronLanguages: ["en", "zh_CN"],
  extraResources: [
    { from: "resources/icon.ico", to: "icon.ico" },
    { from: "resources/icon.png", to: "icon.png" },
    { from: "resources/portable", to: "portable" },
    // The media tools the local render pipeline needs, when the build asked
    // for them (-WithMediaTools). They live in the application folder, not on
    // the machine: a green build must render on a machine that never
    // installed FFmpeg. The shell looks here first and only then falls back
    // to PATH (see main/external-apps/tool-paths.ts). The default build does
    // not ship them — 320MB of ffmpeg would break the package-size budget —
    // so the directory is usually absent and this entry is skipped.
    ...(existsSync(join(__dirname, "resources", "tools", "ffmpeg.exe"))
      ? [{ from: "resources/tools", to: "tools" }]
      : []),
    // deb postinst sources this after files are unpacked. postrm inlines a copy
    // because dpkg deletes the install tree first.
    { from: "build/linux-desktop-shortcut.sh", to: "linux-desktop-shortcut.sh" },
    ...(process.platform === "win32" && process.arch === "x64" &&
      process.env.OCTOP_PLATFORM !== "windows-arm64" &&
      statSync(resolve(__dirname, "../sso-host/build/octop-sso-host.exe"), { throwIfNoEntry: false })?.isFile()
      ? [{ from: "../sso-host/build/octop-sso-host.exe", to: "sso-host/octop-sso-host.exe" }]
      : []),
  ],
  // The video components, when the build asked for them (-WithVideoComponents).
  //
  // They are copied next to the executable rather than into extraResources,
  // because the shell resolves a managed component against the application
  // data directory, which in a packaged Windows build is `<exe>/data`
  // (main/index.ts: strictGreen.data). The managed registry then looks for
  // `<exe>/data/components/<id>/<manifest version>/` and
  // `<exe>/data/runtime/python/python.exe`.
  //
  // extraResources would land them in `resources/`, where nothing looks for
  // them. The staged tree is produced by build-exe.ps1; without that flag the
  // directory does not exist and this entry is skipped.
  extraFiles: [
    ...(existsSync(join(__dirname, "release", "video-components", "data"))
      ? [{ from: join(__dirname, "release", "video-components", "data"), to: "data" }]
      : []),
  ],
  // video-runtime/ is the locally installed renderer (Node + Remotion +
  // Chromium, ~500 MB). It is fetched on demand after login and never
  // belongs in the package — ADR-004 §3.3 states this exclusion.
  files: ["out/**/*", "package.json", "!video-runtime/**"],
  directories: { output: "release", buildResources: "resources" },
  mac: {
    target: ["dmg", "zip"],
    category: "public.app-category.productivity",
    // A full-bleed tile draws about 24% larger than other Dock and Launchpad icons.
    icon: "resources/icon.icns",
    // Releases are unsigned and not notarized. identity: null is required:
    // electron-builder otherwise takes the empty-password signing path and
    // aborts mid mac pipeline.
    identity: null,
    hardenedRuntime: false,
    gatekeeperAssess: false,
    // Usage strings for microphone, speech recognition, screen capture, and the
    // local network. Accessibility has no Info.plist key.
    extendInfo: macPrivacyExtendInfo(),
  },
  afterPack(context: { electronPlatformName: string; appOutDir: string }): void {
    if (context.electronPlatformName !== "darwin") return;
    writeMacPrivacyLocalizations(
      join(context.appOutDir, `${productName}.app`, "Contents", "Resources"),
    );
  },
  // develop's drag-to-Applications art (resources/dmg-background.jpeg).
  // The 600×400 PNG sets the window size; the @2x sibling becomes the HiDPI TIFF.
  // Coordinates are icon centers, on the chevron.
  dmg: {
    background: "resources/dmg-background.png",
    iconSize: 128,
    contents: [
      { x: 154, y: 237, type: "file" },
      { x: 454, y: 237, type: "link", path: "/Applications" },
    ],
  },
  win: {
    icon: "resources/icon.ico",
    // CI passes the native runner architecture, never cross-package both here.
    //
    // ADR-004 §2.5 S5 / PRD §4.1 S5: the Windows client ships with no install
    // wizard. NSIS `installer` targets remain out — they write to Program Files
    // and the registry, and an unsigned installer is what SmartScreen blocks.
    // Two no-install forms are offered instead, both from build-exe.ps1:
    //   - zip      : unpack anywhere writable, double-click Octop.exe
    //   - portable : single self-extracting exe, double-click to run; the shell
    //                still writes data next to the real exe via
    //                PORTABLE_EXECUTABLE_DIR (see main/index.ts).
    // The zip is the CI default; -Target both emits both so users can choose.
    target: winTargets.length > 0 ? winTargets : ["zip"],
    extraFiles: [
      { from: "build/windows/green/Unblock.bat", to: "Unblock.bat" },
      { from: "build/windows/green/README.txt", to: "README.txt" },
    ],
  },
  linux: {
    target: ["deb", "rpm"],
    executableName: "octop-video",
    icon: "resources/icon.png",
    category: "Utility",
    maintainer: "Octop",
  },
  deb: {
    // package.json name is octop-video. fpm package names live on the target,
    // not on linux (LinuxConfiguration rejects packageName); the package name
    // stays distinct from the Blender Octop package so both can be installed.
    packageName: "octop-video",
    // Neither apt nor rpm has a finish page. The install script places a
    // desktop icon for the account that ran the install (or each normal
    // account when the installer is only root). A later upgrade refreshes an
    // icon that is still there. The scripts also accept rpm's numeric $1.
    afterInstall: "build/linux-after-install.sh",
    afterRemove: "build/linux-after-remove.sh",
  },
  rpm: {
    packageName: "octop-video",
    afterInstall: "build/linux-after-install.sh",
    afterRemove: "build/linux-after-remove.sh",
  },
  publish: null,
} as const;
