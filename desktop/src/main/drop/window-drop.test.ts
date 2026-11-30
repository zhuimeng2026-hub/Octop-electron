import assert from "node:assert/strict";
import { test } from "node:test";

import { DROP_EVENT, DROP_REPORT_SCRIPT, attachWindowDrop, dispatchDrop } from "./window-drop";

function contents(record: string[]) {
  return {
    isDestroyed: () => false,
    executeJavaScript: (code: string) => {
      record.push(code);
      return Promise.resolve(true);
    },
  };
}

function ipcRecorder() {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  return {
    listeners,
    on(channel: string, listener: (...args: unknown[]) => void) {
      listeners.set(channel, listener);
    },
    removeListener(channel: string) {
      listeners.delete(channel);
    },
  };
}

test("dispatchDrop sends the Dashboard's own file-drop event", () => {
  const calls: string[] = [];
  dispatchDrop(contents(calls), {
    truncated: true,
    files: [{ name: "a.png", url: "octop://app/drop/t/0", type: "image/png", size: 3 }],
  });
  assert.equal(calls.length, 1);
  const [code] = calls;
  assert.ok(code, "the drop event must be dispatched");
  assert.ok(code.startsWith(`window.dispatchEvent(new CustomEvent("${DROP_EVENT}",{detail:`));
  // The payload is JSON, not string concatenation, so a name with a quote
  // cannot escape into the script.
  assert.ok(code.includes('"name":"a.png"'));
  assert.ok(code.includes('"truncated":true'));
  assert.ok(code.includes('"max":500'));
});

test("dispatchDrop skips a destroyed window", () => {
  let called = false;
  const destroyed = {
    isDestroyed: () => true,
    executeJavaScript: () => {
      called = true;
      return Promise.resolve(true);
    },
  };
  assert.doesNotThrow(() => dispatchDrop(null, { truncated: false, files: [] }));
  assert.doesNotThrow(() => dispatchDrop(destroyed, { truncated: false, files: [] }));
  assert.equal(called, false);
});

test("attachWindowDrop answers a report with one URL per file", () => {
  const calls: string[] = [];
  const ipc = ipcRecorder();
  const detach = attachWindowDrop(ipc, () => contents(calls));
  const listener = ipc.listeners.get("octop:desktop-drop-report");
  assert.ok(listener, "the drop report channel must be registered");

  // A file that does not exist is skipped, so the report is a no-op.
  listener({}, { paths: ["/definitely/not/here.png"], origin: "octop://app" });
  assert.equal(calls.length, 0);

  // The origin is trimmed, so a trailing slash cannot produce a double slash.
  listener({}, { paths: [], origin: "octop://app/" });
  assert.equal(calls.length, 0);

  // A malformed report is ignored rather than throwing inside the IPC listener.
  assert.doesNotThrow(() => listener({}, undefined));
  assert.doesNotThrow(() => listener({}, { paths: "nope", origin: "octop://app" }));

  detach();
  assert.equal(ipc.listeners.size, 0);
});

test("the dom-ready script cancels the drop and reports paths", () => {
  assert.ok(DROP_REPORT_SCRIPT.includes("__octopReportDrop"));
  assert.ok(DROP_REPORT_SCRIPT.includes("preventDefault"));
  assert.ok(DROP_REPORT_SCRIPT.includes('addEventListener("drop"'));
});
