import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

/**
 * Spawn helper for external applications.
 *
 * Windows cannot execute a `.cmd` or `.bat` file directly — `spawn` refuses
 * it with `EINVAL` unless a command interpreter is involved. Those scripts
 * are launched through `cmd.exe /c` instead, so a user can point an entry at
 * a batch file without it failing at run time.
 *
 * Every other executable is spawned directly, which keeps the argument list
 * free of shell quoting surprises.
 */

/** True when the file must be run through the Windows command interpreter. */
export function needsCommandInterpreter(file: string): boolean {
  if (process.platform !== "win32") return false;
  const ext = file.toLowerCase().split(".").pop() ?? "";
  return ext === "cmd" || ext === "bat";
}

/** The command interpreter used on this platform. */
function commandInterpreter(): string {
  return process.env.ComSpec ?? "cmd.exe";
}

/**
 * Start an external process.
 *
 * The returned child has piped stdio, so the caller can read the output of
 * a CLI entry or speak MCP over the pipes.
 */
export function spawnExternal(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): ChildProcessWithoutNullStreams {
  const env = {
    ...options.env,
    PYTHONIOENCODING: "utf-8",
    PYTHONUTF8: "1",
  };

  if (needsCommandInterpreter(command)) {
    return spawn(commandInterpreter(), ["/c", command, ...args], {
      cwd: options.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env,
    }) as ChildProcessWithoutNullStreams;
  }

  return spawn(command, args, {
    cwd: options.cwd,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env,
  }) as ChildProcessWithoutNullStreams;
}
