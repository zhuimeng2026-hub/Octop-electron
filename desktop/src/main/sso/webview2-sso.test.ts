import assert from "node:assert/strict";
import { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";

import { desktopLog } from "../log/desktop-log";
import { DESKTOP_SSO_KIND, SsoError } from "./sso-url";
import { hostUnavailableReason, isHostUnavailable, parseWebView2Result, resolveWebView2Host, runWebView2Sso } from "./webview2-sso";

const backend = "https://example.test/videogen";
const hostLocation = { platform: "win32", isPackaged: false, hostOverride: process.execPath } as const;
const codeLine = '{"type":"code","code":"test-code"}\n';
const errorLine = (error: string) => JSON.stringify({ type: "error", error }) + "\n";

function hasErrorCode(code: string, unavailable = false) {
  return (err: unknown) => err instanceof SsoError && err.code === code && isHostUnavailable(err) === unavailable;
}

function fakeHost() {
  const child = Object.assign(new ChildProcess(), {
    stdin: null,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: 1234,
  });
  return {
    child,
    close: (exitCode: number, output: string) => {
      child.stdout.end(output);
      child.stderr.end();
      child.emit("close", exitCode, null);
    },
  };
}

// Importing main/index.ts to test the fallback notice and QR handoff would
// boot Electron. This Node-only suite exercises host errors and cancellation.
describe("WebView2 SSO host", () => {
  it("resolves the packaged path, absolute development override, and repository fallback", () => {
    const root = join(tmpdir(), "octop-test-repo");
    const appPath = join(root, "desktop", "src");
    const resourcesPath = join(root, "resources");
    assert.equal(
      resolveWebView2Host({ ...hostLocation, isPackaged: true, resourcesPath }),
      join(resourcesPath, "sso-host", "octop-sso-host.exe"),
    );
    assert.equal(resolveWebView2Host(hostLocation), process.execPath);
    assert.equal(
      resolveWebView2Host({ ...hostLocation, appPath, hostOverride: "relative.exe" }),
      join(root, "desktop", "sso-host", "build", "octop-sso-host.exe"),
    );
    assert.equal(resolveWebView2Host({ ...hostLocation, platform: "linux" }), undefined);
  });

  it("accepts one valid code line and matches protocol errors to exit 2", () => {
    assert.deepEqual(parseWebView2Result(codeLine, 0), { code: "test-code" });
    for (const reason of ["start", "cancelled", "timeout", "exchange"]) {
      assert.throws(() => parseWebView2Result(errorLine(reason), 2), hasErrorCode(reason));
    }
    const maxCode = "é".repeat(2048);
    assert.deepEqual(parseWebView2Result(JSON.stringify({ type: "code", code: maxCode }) + "\n", 0), { code: maxCode });
  });

  it("rejects malformed JSON, unknown types and errors, and invalid code lengths", () => {
    const code = (value: string) => JSON.stringify({ type: "code", code: value }) + "\n";
    for (const stdout of [
      "invalid\n", '{"type":"other","code":"test"}\n', code(""), code(" "), code("é".repeat(2049)),
      codeLine.trimEnd(), codeLine + "\n", codeLine + codeLine, '{"type":"code","code":"test","error":"start"}\n',
    ]) {
      assert.throws(() => parseWebView2Result(stdout, 0), hasErrorCode("start"));
    }
    assert.throws(() => parseWebView2Result(errorLine("unknown"), 2), hasErrorCode("start"));
  });

  it("rejects results whose type and exit code disagree", () => {
    assert.throws(() => parseWebView2Result(codeLine, 2), hasErrorCode("start"));
    assert.throws(() => parseWebView2Result(codeLine, null), hasErrorCode("start"));
    assert.throws(() => parseWebView2Result(errorLine("cancelled"), 0), hasErrorCode("start"));
  });

  it("waits for the final stdout chunk and logs only progress", async (t) => {
    const { child, close } = fakeHost();
    const info = t.mock.method(desktopLog(), "info", () => {});
    const result = runWebView2Sso(backend + "/", DESKTOP_SSO_KIND, {
      ...hostLocation,
      launch: (file, args) => {
        assert.equal(file, process.execPath);
        assert.deepEqual(args, ["--backend-base", backend, "--kind", DESKTOP_SSO_KIND, "--timeout-seconds", "300"]);
        return child;
      },
    });
    child.emit("spawn");
    child.stderr.write("check-login HTTP 200, errcode 0\n");
    child.stdout.write(codeLine.slice(0, 10));
    close(0, codeLine.slice(10));
    assert.deepEqual(await result, { code: "test-code" });
    const logs = info.mock.calls.map(({ arguments: args }) => args[0]).join("\n");
    assert.match(logs, /check-login HTTP 200, errcode 0/);
    assert.doesNotMatch(logs, /test-code/);
  });

  it("checks the executable before spawn and classifies an asynchronous spawn failure", async (t) => {
    const temp = mkdtempSync(join(tmpdir(), "octop-sso-test-"));
    t.after(() => rmSync(temp, { recursive: true, force: true }));
    const launch = t.mock.fn(() => fakeHost().child);
    await assert.rejects(runWebView2Sso(backend, DESKTOP_SSO_KIND, {
      ...hostLocation, hostOverride: join(temp, "missing.exe"), launch,
    }), hasErrorCode("start", true));
    await assert.rejects(runWebView2Sso(backend, DESKTOP_SSO_KIND, {
      ...hostLocation, platform: "darwin", launch,
    }), hasErrorCode("start", true));
    assert.equal(launch.mock.callCount(), 0);
    await assert.rejects(runWebView2Sso(backend, DESKTOP_SSO_KIND, {
      ...hostLocation, launch: () => { throw new Error("spawn threw"); },
    }), hasErrorCode("start", true));

    const { child } = fakeHost();
    const result = runWebView2Sso(backend, DESKTOP_SSO_KIND, { ...hostLocation, launch: () => child });
    child.emit("error", Object.assign(new Error("unavailable"), { code: "ENOENT" }));
    assert.equal(isHostUnavailable(new SsoError("start")), false);
    await assert.rejects(result, hasErrorCode("start", true));
  });

  it("falls back for a missing WebView2 runtime but preserves an ordinary start failure", async () => {
    for (const runtimeMissing of [false, true]) {
      const { child, close } = fakeHost();
      const result = runWebView2Sso(backend, DESKTOP_SSO_KIND, { ...hostLocation, launch: () => child });
      child.emit("spawn");
      if (runtimeMissing) child.stderr.write("WebView2 version unavailable\n");
      close(2, errorLine("start"));
      await assert.rejects(result, hasErrorCode("start", runtimeMissing));
    }
  });

  it("names the cause behind every host failure", async (t) => {
    const temp = mkdtempSync(join(tmpdir(), "octop-sso-test-"));
    t.after(() => rmSync(temp, { recursive: true, force: true }));
    const launch = t.mock.fn(() => fakeHost().child);

    // A checkout that never built the host must not read as a machine that
    // cannot do quick login — the two causes need different fixes.
    await assert.rejects(runWebView2Sso(backend, DESKTOP_SSO_KIND, {
      ...hostLocation, hostOverride: join(temp, "missing.exe"), launch,
    }), (err: unknown) => hostUnavailableReason(err) === "host-missing");
    await assert.rejects(runWebView2Sso(backend, DESKTOP_SSO_KIND, {
      ...hostLocation, platform: "darwin", launch,
    }), (err: unknown) => hostUnavailableReason(err) === "unsupported-platform");
    await assert.rejects(runWebView2Sso(backend, DESKTOP_SSO_KIND, {
      ...hostLocation, launch: () => { throw new Error("spawn threw"); },
    }), (err: unknown) => hostUnavailableReason(err) === "host-spawn-failed");

    const { child } = fakeHost();
    const result = runWebView2Sso(backend, DESKTOP_SSO_KIND, { ...hostLocation, launch: () => child });
    child.emit("error", Object.assign(new Error("unavailable"), { code: "ENOENT" }));
    await assert.rejects(result, (err: unknown) => hostUnavailableReason(err) === "host-spawn-failed");

    const runtimeChild = fakeHost();
    const runtimeResult = runWebView2Sso(backend, DESKTOP_SSO_KIND, { ...hostLocation, launch: () => runtimeChild.child });
    runtimeChild.child.emit("spawn");
    runtimeChild.child.stderr.write("WebView2 version unavailable\n");
    runtimeChild.close(2, errorLine("start"));
    await assert.rejects(runtimeResult, (err: unknown) => hostUnavailableReason(err) === "runtime-missing");

    assert.equal(hostUnavailableReason(new SsoError("timeout")), null);
    assert.equal(isHostUnavailable(new SsoError("start")), false);
  });

  it("terminates the supervisor tree on deadline and keeps timeout out of fallback", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { child } = fakeHost();
    const terminate = t.mock.fn(async (_pid: number) => {});
    const result = runWebView2Sso(backend, DESKTOP_SSO_KIND, { ...hostLocation, launch: () => child, terminate });
    const rejected = assert.rejects(result, hasErrorCode("timeout"));
    t.mock.timers.tick(300_000);
    await rejected;
    assert.deepEqual(terminate.mock.calls.map(({ arguments: args }) => args), [[child.pid]]);
    assert.equal(isHostUnavailable(new SsoError("timeout")), false);
  });

  it("terminates the supervisor tree on IPC cancellation and keeps cancellation out of fallback", async (t) => {
    const { child, close } = fakeHost();
    const controller = new AbortController();
    const terminate = t.mock.fn(async (_pid: number) => {});
    const result = runWebView2Sso(backend, DESKTOP_SSO_KIND, {
      ...hostLocation, launch: () => child, terminate, signal: controller.signal,
    });
    const rejected = assert.rejects(result, hasErrorCode("cancelled"));
    controller.abort();
    close(0, codeLine);
    await rejected;
    assert.deepEqual(terminate.mock.calls.map(({ arguments: args }) => args), [[child.pid]]);
    assert.equal(isHostUnavailable(new SsoError("cancelled")), false);
  });
});
