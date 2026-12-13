import assert from "node:assert/strict";
import { test } from "node:test";

import { isReaVideoApp, reaVideoEntries } from "./rea-video-entries";
import type { ManagedComponentRegistration } from "./managed-registry";
import type { ExternalAppEntry } from "../../shared/ipc-contract";

/** A configured entry with a verdict. */
function configured(
  overrides: Partial<ExternalAppEntry> & { id: string },
): ExternalAppEntry {
  return {
    name: "rea-video",
    kind: "mcp",
    path: "D:\\rea-video",
    command: "python.exe",
    args: [],
    cwd: null,
    description: null,
    enabled: true,
    validation: {
      id: overrides.id,
      ok: true,
      code: "",
      message: "配置有效",
      resolvedPath: "D:\\rea-video",
      ready: true,
    },
    ...overrides,
  } as ExternalAppEntry;
}

/** A managed registration that carries an entry. */
function managed(
  entryId: string,
  overrides: Partial<ManagedComponentRegistration> = {},
): ManagedComponentRegistration {
  return {
    id: "rea-video",
    state: "ready",
    message: "",
    entry: {
      id: entryId,
      name: "rea-video（受管组件）",
      kind: "mcp",
      path: "C:\\Octop\\data\\components\\rea-video\\abc",
      command: "python.exe",
      args: [],
      cwd: "C:\\Octop\\data\\components\\rea-video\\abc",
      description: "",
      enabled: true,
    },
    paths: null,
    validation: null,
    missingPaths: [],
    developerOverride: false,
    ...overrides,
  };
}

/** The legacy preset whose directory is not on this machine. */
function deadPreset(): ExternalAppEntry {
  return configured({
    id: "preset-rea-video",
    path: "D:\\rea-video",
    validation: {
      id: "preset-rea-video",
      ok: false,
      code: "NOT_FOUND",
      message: "目录不存在：D:\\rea-video",
      resolvedPath: "D:\\rea-video",
      ready: false,
    },
  });
}

test("a ready managed component is offered when the user's entry is gone", () => {
  // rea-video is installed as a managed component, so the user's own list
  // holds only the legacy preset pointing at a directory that does not
  // exist. Scanning that list alone found no rea-video at all, and the
  // re-render screen reported "找不到复刻项目" for a workspace the breakdown
  // dialog had produced.
  const found = reaVideoEntries(
    [deadPreset()],
    [managed("managed-rea-video")],
  );
  assert.deepEqual(found.map((entry) => entry.id), ["managed-rea-video"]);
});

test("a managed component that is not ready stays out", () => {
  const found = reaVideoEntries(
    [],
    [managed("managed-rea-video", { state: "missing", entry: null })],
  );
  assert.deepEqual(found, []);
});

test("the studio component is not a rea-video entry", () => {
  const registration = managed("managed-capsule-cinema");
  const found = reaVideoEntries(
    [],
    [
      {
        ...registration,
        id: "capsule-cinema",
        entry: {
          ...registration.entry!,
          id: "managed-capsule-cinema",
          name: "capsule-cinema（受管组件）",
          path: "C:\\Octop\\data\\components\\capsule-cinema\\abc",
        },
      },
    ],
  );
  assert.deepEqual(found, []);
});

test("a usable configured entry is offered as well", () => {
  const found = reaVideoEntries(
    [configured({ id: "preset-rea-video" })],
    [],
  );
  assert.deepEqual(found.map((entry) => entry.id), ["preset-rea-video"]);
});

test("the same entry is offered once", () => {
  const found = reaVideoEntries(
    [configured({ id: "managed-rea-video" })],
    [managed("managed-rea-video")],
  );
  assert.deepEqual(found.map((entry) => entry.id), ["managed-rea-video"]);
});

test("one directory is offered once, even under another id", () => {
  // The same checkout registered twice would spawn the server twice to look
  // for the same job.
  const registration = managed("managed-rea-video");
  const found = reaVideoEntries(
    [configured({ id: "preset-rea-video", path: registration.entry!.path })],
    [registration],
  );
  assert.deepEqual(found.map((entry) => entry.id), ["preset-rea-video"]);
});

test("isReaVideoApp recognises the application by path and by name", () => {
  assert.equal(isReaVideoApp(configured({ id: "a" })), true);
  assert.equal(
    isReaVideoApp({
      ...configured({ id: "b" }),
      path: "C:\\Octop\\data\\components\\rea-video\\abc",
    }),
    true,
  );
  assert.equal(
    isReaVideoApp({
      ...configured({ id: "c" }),
      path: "C:\\Octop\\data\\components\\capsule-cinema\\abc",
      name: "capsule-cinema（受管组件）",
    }),
    false,
  );
});
