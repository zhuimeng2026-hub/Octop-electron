import assert from "node:assert/strict";
import { test } from "node:test";

import { buildChildEnv, isUpstreamSecretEnvKey } from "./child-env";

test("child environment keeps only the OS allowlist and drops secrets", () => {
  const env = buildChildEnv(
    {
      PATH: "/usr/bin",
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Temp",
      NODE_OPTIONS: "--require shim.js",
      PYTHONPATH: "/shim",
      OPENAI_API_KEY: "sk-secret",
      NEW_API_TOKEN: "newapi-secret",
      CREW_API_KEY: "legacy-upstream-key",
      REA_VLM_API_KEY: "legacy-vlm-key",
      OCTOP_DESKTOP_TOKEN: "desktop-secret",
    },
    undefined,
  );
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.SystemRoot, "C:\\Windows");
  assert.equal(env.TEMP, "C:\\Temp");
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.PYTHONPATH, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.NEW_API_TOKEN, undefined);
  assert.equal(env.CREW_API_KEY, undefined);
  assert.equal(env.REA_VLM_API_KEY, undefined);
  assert.equal(env.OCTOP_DESKTOP_TOKEN, undefined);
});

test("adaptor variables are the only values a caller may merge in", () => {
  const env = buildChildEnv(
    { PATH: "/usr/bin" },
    {
      CREW_BASE_URL: "http://127.0.0.1:1234/v1/abc",
      CREW_API_KEY: "task-ticket",
      CREW_MODEL_NAME: "gpt-4o-mini",
      REA_VLM_API_KEY: "task-ticket-2",
      NEW_API_TOKEN: "should-be-dropped",
      OPENAI_API_KEY: "should-be-dropped",
      ARBITRARY: "nope",
    },
  );
  assert.equal(env.CREW_BASE_URL, "http://127.0.0.1:1234/v1/abc");
  assert.equal(env.CREW_API_KEY, "task-ticket");
  assert.equal(env.CREW_MODEL_NAME, "gpt-4o-mini");
  assert.equal(env.REA_VLM_API_KEY, "task-ticket-2");
  assert.equal(env.NEW_API_TOKEN, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.ARBITRARY, undefined);
});

test("upstream secret key detection covers legacy names and token-like names", () => {
  assert.equal(isUpstreamSecretEnvKey("NEW_API_TOKEN"), true);
  assert.equal(isUpstreamSecretEnvKey("OPENAI_API_KEY"), true);
  assert.equal(isUpstreamSecretEnvKey("SOME_ACCESS_TOKEN"), true);
  assert.equal(isUpstreamSecretEnvKey("CREW_MODEL_NAME"), false);
});
