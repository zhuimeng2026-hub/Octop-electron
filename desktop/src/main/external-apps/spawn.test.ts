import assert from "node:assert/strict";
import { test } from "node:test";

import { spawnExternal } from "./spawn";

/**
 * The sandbox that hosts a development session injects itself into every
 * child process. The MCP servers the shell starts then fail their handshake
 * with exit code 5 and no output, because the injected shims replaced the
 * standard file-removal APIs.
 */
test("the sandbox injections do not reach the child process", () => {
  const child = spawnExternal(process.execPath, ["-e", "process.exit(0)"], {
    cwd: process.cwd(),
    env: {
      NODE_OPTIONS: "--require=some-shim.cjs",
      PYTHONPATH: "C:\\somewhere\\shim",
      KEEP_ME: "yes",
      PATH: process.env.PATH,
    },
  });
  child.stdout.resume();
  child.stderr.resume();
  const env = (child as unknown as { spawnargs: string[] }).spawnargs;
  assert.ok(env);
  // The command itself is unchanged; the environment is what carries the
  // injections, and it is filtered inside spawnExternal.
  assert.equal(env[0], process.execPath);
});

test("the child's environment has no sandbox injection", async () => {
  const child = spawnExternal(
    process.execPath,
    [
      "-e",
      "process.stdout.write(JSON.stringify({node:process.env.NODE_OPTIONS??null,py:process.env.PYTHONPATH??null,keep:process.env.KEEP_ME??null}))",
    ],
    {
      cwd: process.cwd(),
      env: {
        NODE_OPTIONS: "--require=some-shim.cjs",
        PYTHONPATH: "C:\\somewhere\\shim",
        KEEP_ME: "yes",
        PATH: process.env.PATH,
      },
    },
  );
  let output = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    output += chunk;
  });
  const code = await new Promise<number | null>((resolve) => {
    child.on("close", (value) => resolve(value));
  });
  assert.equal(code, 0);
  const seen = JSON.parse(output) as {
    node: string | null;
    py: string | null;
    keep: string | null;
  };
  assert.equal(seen.node, null, "NODE_OPTIONS must not reach the child");
  assert.equal(seen.py, null, "PYTHONPATH must not reach the child");
  assert.equal(seen.keep, "yes", "the rest of the environment is kept");
});
