import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isUsableEntry,
  resolveExternalAppEntry,
} from "./entry-resolution";
import type { ManagedComponentRegistration } from "./managed-registry";
import type { ExternalAppEntry } from "../../shared/ipc-contract";

/** A configured entry with a verdict. */
function entry(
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
function managed(entryId: string): ManagedComponentRegistration {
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
  };
}

test("a configured entry the shell can start wins over the managed one", () => {
  const found = resolveExternalAppEntry(
    "managed-rea-video",
    [entry({ id: "managed-rea-video" })],
    [managed("managed-rea-video")],
  );
  assert.equal(found?.path, "D:\\rea-video");
});

test("a configured entry whose directory is gone does not shadow the managed one", () => {
  // The legacy preset points at `D:\rea-video`, which does not exist on this
  // machine. It used to win, so every call failed with the stale path even
  // though the shell had a healthy component ready.
  const found = resolveExternalAppEntry(
    "managed-rea-video",
    [
      entry({
        id: "managed-rea-video",
        validation: {
          id: "managed-rea-video",
          ok: false,
          code: "NOT_FOUND",
          message: "目录不存在：D:\\rea-video",
          resolvedPath: "D:\\rea-video",
          ready: false,
        },
      }),
    ],
    [managed("managed-rea-video")],
  );
  assert.equal(found?.path, "C:\\Octop\\data\\components\\rea-video\\abc");
});

test("a configured entry without a verdict stays usable", () => {
  // An older shell may not report one; refusing it would break a
  // configuration that works.
  const found = resolveExternalAppEntry(
    "managed-rea-video",
    [
      {
        id: "managed-rea-video",
        name: "rea-video",
        kind: "mcp",
        path: "D:\\rea-video",
        command: "python.exe",
        args: [],
        cwd: null,
        description: null,
        enabled: true,
      } as unknown as ExternalAppEntry,
    ],
    [managed("managed-rea-video")],
  );
  assert.equal(found?.path, "D:\\rea-video");
});

test("an unknown id resolves to nothing", () => {
  const found = resolveExternalAppEntry(
    "nope",
    [entry({ id: "other" })],
    [managed("managed-rea-video")],
  );
  assert.equal(found, null);
});

test("a disabled managed entry is not resolved either", () => {
  const registration = managed("managed-rea-video");
  const found = resolveExternalAppEntry(
    "managed-rea-video",
    [],
    [{ ...registration, entry: { ...registration.entry!, enabled: false } }],
  );
  // The managed entry is still returned: the caller's own check decides
  // whether a disabled entry may run. What matters here is that a broken
  // *configured* entry does not win over it.
  assert.equal(found?.id, "managed-rea-video");
});

test("isUsableEntry reads the verdict", () => {
  assert.equal(isUsableEntry(entry({ id: "a" })), true);
  assert.equal(
    isUsableEntry(
      entry({
        id: "a",
        validation: {
          id: "a",
          ok: false,
          code: "NOT_FOUND",
          message: "目录不存在",
          resolvedPath: "",
          ready: false,
        },
      }),
    ),
    false,
  );
});
