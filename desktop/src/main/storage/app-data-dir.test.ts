import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  prepareWindowsGreenPaths,
  resolveAppDataDir,
  resolveUserDataRedirect,
  windowsGreenPaths,
  windowsGreenEnvironment,
  APP_DATA_DIR_NAME,
} from "./app-data-dir";
import { ClientSettingsStore } from "./client-settings";
import { ExternalAppStore } from "../external-apps/store";

/**
 * The green layout: everything the shell writes has to live inside the
 * application folder, so the folder can be copied to another machine and
 * keeps working. These tests pin that behaviour down.
 */

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "octop-appdata-"));
  tempDirs.push(dir);
  return dir;
}

test.afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

test("resolveAppDataDir puts the data next to the executable", async () => {
  const exeDir = await tempDir();
  const userDataDir = await tempDir();
  const resolved = resolveAppDataDir({ executableDir: exeDir, userDataDir });
  assert.equal(resolved, join(exeDir, APP_DATA_DIR_NAME));
  assert.ok(existsSync(resolved));
});

test("resolveAppDataDir honours an explicit override", async () => {
  const exeDir = await tempDir();
  const userDataDir = await tempDir();
  const override = await tempDir();
  const resolved = resolveAppDataDir({
    override,
    executableDir: exeDir,
    userDataDir,
  });
  assert.equal(resolved, override);
});

test("resolveAppDataDir falls back to the user-data directory when the app folder is read-only", async () => {
  const exeDir = await tempDir();
  const userDataDir = await tempDir();
  const resolved = resolveAppDataDir({
    executableDir: exeDir,
    userDataDir,
    // The application folder cannot be written to.
    isWritable: (path) => path === userDataDir,
  });
  assert.equal(resolved, join(userDataDir, APP_DATA_DIR_NAME));
  assert.ok(existsSync(resolved));
});

test("resolveUserDataRedirect points Chromium's storage at the application folder", async () => {
  const exeDir = await tempDir();
  const resolved = resolveUserDataRedirect({ executableDir: exeDir });
  assert.equal(resolved, join(exeDir, APP_DATA_DIR_NAME));
  assert.ok(existsSync(resolved));
});

test("resolveUserDataRedirect honours an explicit override", async () => {
  const exeDir = await tempDir();
  const override = await tempDir();
  const resolved = resolveUserDataRedirect({
    override,
    executableDir: exeDir,
  });
  assert.equal(resolved, override);
});

test("resolveUserDataRedirect gives up when the application folder cannot be written", async () => {
  const exeDir = await tempDir();
  // A file where the directory should be: creating the folder fails.
  const blocked = join(exeDir, APP_DATA_DIR_NAME);
  await writeFile(blocked, "not a directory", "utf8");
  const resolved = resolveUserDataRedirect({ executableDir: exeDir });
  assert.equal(resolved, null);
});

test("strict Windows paths stay beside the executable and are created together", async () => {
  const exeDir = await tempDir();
  const paths = windowsGreenPaths(exeDir);
  assert.equal(prepareWindowsGreenPaths(paths), null);
  assert.equal(paths.data, join(exeDir, "data"));
  for (const path of [paths.data, paths.sessionData, paths.temp, paths.logs, paths.crashDumps]) {
    assert.ok(existsSync(path), path);
  }
});

test("green child-tool caches stay beside the executable", async () => {
  const exeDir = await tempDir();
  const paths = windowsGreenPaths(exeDir);
  const env = windowsGreenEnvironment(paths);
  assert.equal(env.TEMP, paths.temp);
  assert.equal(env.UV_CACHE_DIR, join(paths.data, "cache", "uv"));
  assert.equal(env.PIP_CACHE_DIR, join(paths.data, "cache", "pip"));
  assert.equal(env.npm_config_cache, join(paths.data, "cache", "npm"));
});

test("strict Windows preparation reports an unwritable root", async () => {
  const exeDir = await tempDir();
  const paths = windowsGreenPaths(exeDir);
  await writeFile(paths.data, "blocked", "utf8");
  assert.equal(prepareWindowsGreenPaths(paths), exeDir);
});

test("the external-application list is written next to the application", async () => {
  const appDataDir = await tempDir();
  const store = new ExternalAppStore(join(appDataDir, "external-apps.json"));
  store.upsert({
    id: "app-1",
    name: "app-1",
    kind: "mcp",
    path: "C:\\tools\\app-1",
    command: "C:\\tools\\app-1\\python.exe",
    args: ["server.py"],
    cwd: "C:\\tools\\app-1",
    description: null,
    enabled: true,
  });
  assert.ok(existsSync(join(appDataDir, "external-apps.json")));
  assert.equal(store.load().length, 1);
});

test("the external-application list written to the old location is adopted", async () => {
  const appDataDir = await tempDir();
  const legacyDir = await tempDir();
  const legacyFile = join(legacyDir, "external-apps.json");
  await writeFile(
    legacyFile,
    JSON.stringify([
      {
        id: "old-app",
        name: "old-app",
        kind: "mcp",
        path: "C:\\tools\\old",
        command: "C:\\tools\\old\\python.exe",
        args: [],
        cwd: null,
        description: null,
        enabled: true,
      },
    ]),
    "utf8",
  );

  const store = new ExternalAppStore(
    join(appDataDir, "external-apps.json"),
    [legacyFile],
  );
  const migrated = store.migrate();
  assert.deepEqual(migrated.map((entry) => entry.id), ["old-app"]);
  // The list was carried over into the application data directory.
  assert.ok(existsSync(join(appDataDir, "external-apps.json")));
  assert.deepEqual(store.load().map((entry) => entry.id), ["old-app"]);
});

test("the settings written to the old location are adopted", async () => {
  const appDataDir = await tempDir();
  const legacyDir = await tempDir();
  const legacyFile = join(legacyDir, "desktop-settings.json");
  await writeFile(
    legacyFile,
    JSON.stringify({ themeBackground: "dark", stableOnly: false }),
    "utf8",
  );

  const store = new ClientSettingsStore(
    join(appDataDir, "desktop-settings.json"),
    [legacyFile],
  );
  store.migrate();
  const loaded = store.load();
  assert.equal(loaded.themeBackground, "dark");
  assert.equal(loaded.stableOnly, false);
  assert.ok(existsSync(join(appDataDir, "desktop-settings.json")));
});

test("adding an entry keeps the entries the user already configured", async () => {
  const appDataDir = await tempDir();
  const legacyDir = await tempDir();
  const legacyFile = join(legacyDir, "external-apps.json");
  await writeFile(
    legacyFile,
    JSON.stringify([
      {
        id: "old-app",
        name: "old-app",
        kind: "mcp",
        path: "C:\\tools\\old",
        command: "C:\\tools\\old\\python.exe",
        args: [],
        cwd: null,
        description: null,
        enabled: true,
      },
    ]),
    "utf8",
  );

  const store = new ExternalAppStore(
    join(appDataDir, "external-apps.json"),
    [legacyFile],
  );
  store.migrate();
  store.upsert({
    id: "new-app",
    name: "new-app",
    kind: "mcp",
    path: "C:\\tools\\new",
    command: "C:\\tools\\new\\python.exe",
    args: [],
    cwd: null,
    description: null,
    enabled: true,
  });

  // The migrated entry survives — the user configured it on purpose.
  const loaded = store.load();
  assert.deepEqual(loaded.map((entry) => entry.id), ["old-app", "new-app"]);
});

test("clearing the list does not bring the old entries back", async () => {
  const appDataDir = await tempDir();
  const legacyDir = await tempDir();
  const legacyFile = join(legacyDir, "external-apps.json");
  await writeFile(
    legacyFile,
    JSON.stringify([
      {
        id: "old-app",
        name: "old-app",
        kind: "mcp",
        path: "C:\\tools\\old",
        command: "C:\\tools\\old\\python.exe",
        args: [],
        cwd: null,
        description: null,
        enabled: true,
      },
    ]),
    "utf8",
  );

  const store = new ExternalAppStore(
    join(appDataDir, "external-apps.json"),
    [legacyFile],
  );
  store.migrate();
  // The user removes every entry. The list is now empty on purpose, so the
  // legacy file must not resurrect the removed entry on the next read.
  store.remove("old-app");
  assert.deepEqual(store.load(), []);
  assert.deepEqual(store.migrate(), []);
});

test("migrating twice does not merge the old entries back in", async () => {
  const appDataDir = await tempDir();
  const legacyDir = await tempDir();
  const legacyFile = join(legacyDir, "external-apps.json");
  await writeFile(
    legacyFile,
    JSON.stringify([
      {
        id: "old-app",
        name: "old-app",
        kind: "mcp",
        path: "C:\\tools\\old",
        command: "C:\\tools\\old\\python.exe",
        args: [],
        cwd: null,
        description: null,
        enabled: true,
      },
    ]),
    "utf8",
  );

  const store = new ExternalAppStore(
    join(appDataDir, "external-apps.json"),
    [legacyFile],
  );
  store.migrate();
  // A second migration has nothing to do: the new location already exists.
  assert.deepEqual(store.migrate(), []);
  assert.deepEqual(store.load().map((entry) => entry.id), ["old-app"]);
});
