#!/usr/bin/env node
/**
 * Watch the running development session and report the acceptance evidence.
 *
 * The launcher owns the Electron shell; this observer only reads state:
 * the shell's log file, the launcher's own stdout, and the process table.
 * It never writes to the application and never kills anything.
 *
 * Usage: node scripts/observe-dev-session.mjs [--minutes 30]
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..", "..");
const desktopLog = join(repoRoot, "logs", "desktop.log");

const minutesArg = process.argv.find((a) => a.startsWith("--minutes="));
const runMinutes = minutesArg ? Number(minutesArg.split("=")[1]) : 30;
const deadline = Date.now() + runMinutes * 60_000;

/** Patterns that mean the session hit one of the known failure modes. */
const WATCH = [
  { id: "lock-busy", re: /another instance owns the single-instance lock/i, note: "锁冲突被正确识别" },
  { id: "lock-busy-fail", re: /could not take the single-instance lock/i, note: "锁冲突重试耗尽（失败）" },
  { id: "cache-0x5", re: /Unable to move the cache|Unable to create cache/i, note: "磁盘缓存 0x5（失败）" },
  { id: "build-failed", re: /shell build failed/i, note: "构建失败" },
  { id: "stopping-watcher", re: /stopping watcher/i, note: "watcher 被停掉" },
  { id: "handshake-failed", re: /mcp handshake failed/i, note: "MCP 握手失败" },
  { id: "relaunch", re: /restart requested by/i, note: "重启握手已触发" },
  { id: "clearing-stale", re: /clearing \d+ leftover shell process/i, note: "清理了残留实例" },
];

const seen = new Map();
let lastDesktopSize = 0;

function readTail(path, bytes = 24000) {
  if (!existsSync(path)) return "";
  const size = statSync(path).size;
  if (size === lastDesktopSize) return "";
  lastDesktopSize = size;
  const buf = readFileSync(path);
  return buf.subarray(Math.max(0, buf.length - bytes)).toString("utf8");
}

function electronProcesses() {
  return new Promise((resolveList) => {
    const script =
      "$ErrorActionPreference='SilentlyContinue'; " +
      "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | " +
      "ForEach-Object { \"$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.CommandLine)\" }";
    const probe = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    let out = "";
    probe.stdout?.on("data", (c) => { out += c; });
    probe.once("error", () => resolveList([]));
    probe.once("close", () => {
      const rows = [];
      for (const line of out.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const a = line.indexOf("\t");
        const b = a < 0 ? -1 : line.indexOf("\t", a + 1);
        if (a < 0 || b < 0) continue;
        rows.push({ pid: line.slice(0, a), parent: line.slice(a + 1, b), cmd: line.slice(b + 1) });
      }
      resolveList(rows);
    });
  });
}

async function tick() {
  const fresh = readTail(desktopLog);
  if (fresh) {
    for (const w of WATCH) {
      const hits = fresh.split(/\r?\n/).filter((line) => w.re.test(line));
      for (const line of hits) {
        const key = `${w.id}:${line.slice(0, 120)}`;
        if (seen.has(key)) continue;
        seen.set(key, Date.now());
        const level = w.id.includes("fail") || w.id === "cache-0x5" || w.id === "build-failed" ? "FAIL" : "INFO";
        console.log(`[${new Date().toISOString()}] ${level} ${w.id} — ${w.note}`);
        console.log(`    ${line.trim().slice(0, 200)}`);
      }
    }
  }
  const procs = await electronProcesses();
  const shell = procs.filter((p) => p.cmd.includes("desktop\\src") || p.cmd.includes("desktop/src"));
  // The Dashboard's Vite server is also an electron.exe child of the shell;
  // it is not a second shell instance.
  const mains = shell.filter((p) => !p.cmd.includes("--type=") && !p.cmd.includes("vite"));
  console.log(
    `[${new Date().toISOString()}] electron 总数=${procs.length} 壳相关=${shell.length} 壳主进程=${mains.length}` +
      (mains.length ? ` pid=${mains.map((m) => m.pid).join(",")}` : ""),
  );
}

console.log(`[observer] 监控 ${runMinutes} 分钟；日志=${desktopLog}`);
await tick();
const timer = setInterval(() => {
  void tick();
}, 5000);
setTimeout(() => {
  clearInterval(timer);
  console.log("[observer] 监控窗口结束");
  process.exit(0);
}, Math.max(1000, deadline - Date.now()));
