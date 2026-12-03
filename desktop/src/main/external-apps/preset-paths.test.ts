import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PRESET_APPS, resolvePreset, type PresetApp } from "./preset-paths";

/**
 * A preset app whose candidates point at a temporary directory.
 *
 * The interpreter is declared with `join` so the relative path uses the
 * separator of the running platform: `resolvePreset` joins the declared
 * relative path onto the application directory, and a hard-coded
 * `.venv\Scripts\python.exe` would only ever resolve on Windows.
 */
async function tempApp(
  dir: string,
  overrides: Partial<PresetApp> = {},
): Promise<PresetApp> {
  const appDir = join(dir, "app");
  const interpreter = join(".venv", "Scripts", "python.exe");
  await mkdir(join(appDir, ".venv", "Scripts"), { recursive: true });
  await writeFile(join(appDir, ".venv", "Scripts", "python.exe"), "stub");
  await mkdir(join(appDir, "scripts"));
  await writeFile(join(appDir, "scripts", "server.py"), "stub");
  return {
    id: "preset-test",
    name: "test",
    candidates: [appDir],
    script: "scripts/server.py",
    interpreters: [interpreter],
    description: "test app",
    ...overrides,
  };
}

test("a preset resolves to the directory and interpreter that exist", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-preset-"));
  try {
    const app = await tempApp(dir);
    const expected = app.candidates[0] as string;
    const resolved = resolvePreset(app);
    assert.ok(resolved);
    assert.equal(resolved?.path, expected);
    assert.equal(
      resolved?.command,
      join(expected, ".venv", "Scripts", "python.exe"),
    );
    assert.equal(resolved?.script, app.script);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the first candidate that exists wins", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-preset-"));
  try {
    const app = await tempApp(dir);
    const missing = join(dir, "not-here");
    const resolved = resolvePreset({ ...app, candidates: [missing, ...app.candidates] });
    assert.equal(resolved?.path, app.candidates[0]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a preset without any existing directory does not resolve", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-preset-"));
  try {
    const app = await tempApp(dir);
    const resolved = resolvePreset({
      ...app,
      candidates: [join(dir, "missing-a"), join(dir, "missing-b")],
    });
    assert.equal(resolved, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a directory without the interpreter does not resolve", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-preset-"));
  try {
    const app = await tempApp(dir);
    assert.equal(resolvePreset({ ...app, interpreters: ["missing"] }), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the built-in rea-video preset is explicitly a legacy manual-install fallback", () => {
  const reaVideo = PRESET_APPS.find((app) => app.id === "preset-rea-video");
  assert.ok(reaVideo);
  assert.equal(reaVideo.id, "preset-rea-video");
  assert.match(reaVideo.name, /legacy/);
  assert.match(reaVideo.description, /手工安装回退/);
  assert.match(reaVideo.description, /非绿色版受管组件/);
  assert.deepEqual(reaVideo.candidates, ["D:\\rea-video", "C:\\rea-video"]);
  assert.equal(reaVideo.script, "scripts/rea_video_mcp.py");
});

test("the Capsule Cinema preset requires a local MCP server script", async () => {
  const preset = PRESET_APPS.find((app) => app.id === "preset-capsule-cinema");
  assert.ok(preset);
  assert.equal(preset.script, "scripts/mcp_server.py");
  const dir = await mkdtemp(join(tmpdir(), "octop-preset-"));
  try {
    const app = await tempApp(dir, { script: preset.script });
    const appDir = app.candidates[0];
    assert.ok(appDir);
    assert.equal(resolvePreset(app), null);
    await writeFile(join(appDir, preset.script), "stub");
    assert.equal(resolvePreset(app)?.path, appDir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the legacy preset entries remain structurally usable", () => {
  for (const app of PRESET_APPS) {
    assert.ok(app.id, "a preset has an id");
    assert.ok(app.candidates.length > 0, `${app.id} has candidates`);
    assert.ok(app.script, `${app.id} has a script`);
    assert.ok(app.interpreters.length > 0, `${app.id} has interpreters`);
  }
});

test("a preset inside the application directory wins over the legacy paths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-preset-app-"));
  try {
    const app = await tempApp(dir);
    // The green layout: the component lives under components/<id>/ and the
    // shared interpreter under runtime/python/, both inside the application.
    const applicationDirectory = join(dir, "application");
    const componentDirectory = join(applicationDirectory, "components", app.id);
    await mkdir(join(componentDirectory, "scripts"), { recursive: true });
    await writeFile(join(componentDirectory, app.script), "stub");
    await mkdir(join(applicationDirectory, "runtime", "python"), { recursive: true });
    await writeFile(
      join(applicationDirectory, "runtime", "python", "python.exe"),
      "stub",
    );

    const resolved = resolvePreset(app, applicationDirectory);
    assert.equal(resolved?.path, componentDirectory);
    assert.equal(
      resolved?.command,
      join(applicationDirectory, "runtime", "python", "python.exe"),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an application directory without the component falls back to the legacy paths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-preset-app-"));
  try {
    const app = await tempApp(dir);
    const resolved = resolvePreset(app, join(dir, "application"));
    assert.equal(resolved?.path, app.candidates[0]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a component without the shared interpreter does not resolve from the application", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-preset-app-"));
  try {
    const app = await tempApp(dir);
    const applicationDirectory = join(dir, "application");
    const componentDirectory = join(applicationDirectory, "components", app.id);
    await mkdir(join(componentDirectory, "scripts"), { recursive: true });
    await writeFile(join(componentDirectory, app.script), "stub");
    // No runtime/python/python.exe: the application copy is incomplete, so the
    // resolver must not report it as usable.
    const resolved = resolvePreset(
      { ...app, candidates: [join(dir, "missing")] },
      applicationDirectory,
    );
    assert.equal(resolved, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
