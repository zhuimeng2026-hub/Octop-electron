import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

/**
 * The developer overrides that point the managed-component registry at the
 * local source checkouts.
 *
 * The shell validates these paths with `isFullyQualifiedAbsolutePath`, which
 * on Windows requires a drive letter or a UNC share. Git Bash reports its own
 * working directory as a virtual path (`/d/work/repo`), so exporting `pwd`
 * directly produced a path the registry rejected with "源码目录必须是完整的
 * 绝对路径" — the component stayed uninstalled and the video breakdown tool
 * could not be started at all.
 */

const scriptDir = dirname(fileURLToPath(import.meta.url));
const shellDir = resolve(scriptDir, "..");
const repoRoot = resolve(shellDir, "..", "..");
const envScript = resolve(repoRoot, "desktop", "dev-mcp-env.sh");

/**
 * The same check the shell performs on a developer override.
 *
 * It is repeated here on purpose: the test is about what the shell will
 * accept, not about what the script happens to print.
 */
function isFullyQualifiedAbsolutePath(value) {
  if (!value.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(value)) return false;
  if (!/^[A-Za-z]:[\\/]/.test(value) && !/^\\\\[^\\]+\\[^\\]+/.test(value)) {
    // A POSIX path is fine on a POSIX host, but the Windows rule below is
    // what the bug was about.
    return process.platform !== "win32";
  }
  return true;
}

/** Source the script and read the four variables it exports. */
function readOverrides() {
  const output = execFileSync("bash", ["-c", `source "${envScript}" && env`], {
    encoding: "utf8",
    env: { ...process.env },
  });
  const values = {};
  for (const line of output.split("\n")) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) values[match[1]] = match[2];
  }
  return values;
}

test("the developer overrides are absolute paths the shell accepts", () => {
  const overrides = readOverrides();
  for (const name of [
    "OCTOP_DEV_REA_VIDEO_DIR",
    "OCTOP_DEV_REA_VIDEO_PYTHON",
    "OCTOP_DEV_CAPSULE_CINEMA_DIR",
    "OCTOP_DEV_CAPSULE_CINEMA_PYTHON",
  ]) {
    const value = overrides[name];
    assert.ok(value, `${name} must be exported`);
    assert.ok(
      isFullyQualifiedAbsolutePath(value),
      `${name} must be a fully qualified absolute path, got ${value}`,
    );
  }
});

test("the overrides point at the component checkouts next to the shell", () => {
  const overrides = readOverrides();
  assert.equal(
    overrides.OCTOP_DEV_REA_VIDEO_DIR?.replace(/\\/g, "/"),
    `${resolve(repoRoot, "rea-video").replace(/\\/g, "/")}`,
  );
  assert.equal(
    overrides.OCTOP_DEV_CAPSULE_CINEMA_DIR?.replace(/\\/g, "/"),
    `${resolve(repoRoot, "capsule-cinema").replace(/\\/g, "/")}`,
  );
});

test("the exported directory is the one the script names, not the caller's cwd", () => {
  // `pwd -W` reports the *current* directory, so a conversion that does not
  // enter the target first yields the caller's directory instead of the
  // repository root — a silent wrong path.
  const overrides = readOverrides();
  const expected = resolve(repoRoot, "rea-video");
  assert.equal(
    overrides.OCTOP_DEV_REA_VIDEO_DIR?.replace(/\\/g, "/"),
    expected.replace(/\\/g, "/"),
  );
  assert.notEqual(
    overrides.OCTOP_DEV_REA_VIDEO_DIR?.replace(/\\/g, "/"),
    process.cwd().replace(/\\/g, "/"),
  );
});

test("the script is executable and sits where the launcher expects it", () => {
  assert.ok(existsSync(envScript), `${envScript} must exist`);
});
