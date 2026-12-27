import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import AdmZip from "adm-zip";

import {
  EXTRAS_SHA256,
  extractSitePackages,
  resolveExtrasTargetDir,
} from "./rea-video-extras";
import { resolvePartURLs } from "./component-installer";
import componentLocks from "../../../../component-locks.json" with { type: "json" };

// 版本锁唯一来源：仓库根 component-locks.json（见 AGENTS.md §13.1）。
const VERSION = componentLocks.components["rea-video"].version;
const MANIFEST_URL =
  "https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/manifest.json";

test("extras archive resolves next to the distribution manifest", () => {
  const urls = resolvePartURLs([`rea-video-extras-${VERSION}.zip`], [MANIFEST_URL]);
  assert.deepEqual(urls, [
    `https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/rea-video-extras-${VERSION}.zip`,
  ]);
});

test("extras sha256 is a full 64-hex digest", () => {
  assert.match(EXTRAS_SHA256, /^[0-9a-f]{64}$/);
});

test("extract never writes entries outside site-packages", () => {
  const root = mkdtempSync(join(tmpdir(), "extras-test-"));
  try {
    const zipPath = join(root, "extras.zip");
    const zip = new AdmZip();
    zip.addFile("site-packages/rapidocr_onnxruntime/__init__.py", Buffer.from("ok=1\n"));
    // A traversal entry is normalized by adm-zip to a top-level name; it must
    // be skipped because it is no longer under site-packages/.
    zip.addFile("site-packages/../evil.py", Buffer.from("evil\n"));
    zip.writeZip(zipPath);

    const lib = join(root, "Lib");
    extractSitePackages(zipPath, lib);
    assert.equal(readFileSync(join(lib, "rapidocr_onnxruntime", "__init__.py"), "utf8"), "ok=1\n");
    assert.equal(existsSync(join(lib, "evil.py")), false);
    assert.equal(existsSync(join(root, "evil.py")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("extract unpacks a clean archive into the component Lib dir", () => {
  const root = mkdtempSync(join(tmpdir(), "extras-test-"));
  try {
    const zipPath = join(root, "extras.zip");
    const zip = new AdmZip();
    zip.addFile("site-packages/rapidocr_onnxruntime/__init__.py", Buffer.from("ok=1\n"));
    zip.addFile("site-packages/sherpa_onnx/__init__.py", Buffer.from("asr=1\n"));
    zip.writeZip(zipPath);

    const lib = join(root, "Lib");
    extractSitePackages(zipPath, lib);
    assert.equal(readFileSync(join(lib, "rapidocr_onnxruntime", "__init__.py"), "utf8"), "ok=1\n");
    assert.equal(readFileSync(join(lib, "sherpa_onnx", "__init__.py"), "utf8"), "asr=1\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a developer checkout installs into its own venv site-packages", {
  skip: process.platform !== "win32",
}, () => {
  const checkout = join(tmpdir(), "extras-target-test", "rea-video");
  assert.equal(
    resolveExtrasTargetDir({
      componentDirectory: checkout,
      runtimePath: join(checkout, ".venv", "Scripts", "python.exe"),
      developerOverride: true,
    }),
    join(checkout, ".venv", "Lib", "site-packages"),
  );
});

test("the packaged component keeps its python/Lib layout", () => {
  const component = join(tmpdir(), "extras-target-test", "f7257dc0");
  assert.equal(
    resolveExtrasTargetDir({
      componentDirectory: component,
      runtimePath: join(component, "runtime", "python-rea-video", "Scripts", "python.exe"),
      developerOverride: false,
    }),
    join(component, "python", "Lib"),
  );
});
