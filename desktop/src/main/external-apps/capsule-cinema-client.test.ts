import test from "node:test";
import { buildCapsuleStoryboard, prepareCapsuleTask, runCapsuleCinema } from "./capsule-cinema-client";

const tempRoot = process.env.TEMP || "/tmp";
const taskDirectory = `${tempRoot}/octop-capsule-test/task`;
const materialDirectory = `${taskDirectory}/materials`;

test("maps rea-video shots to Capsule storyboard", () => {
  const storyboard = buildCapsuleStoryboard({
    breakdown: { scenes: [{ scene_id: 2, duration_seconds: 3, description: "close-up", video_path: "C:/materials/a.mp4" }] },
    videoFiles: [],
    audioFiles: [],
  });
  const scene = (storyboard.storyboard as Array<Record<string, unknown>>)[0];
  if (!scene || scene.scene_id !== 2 || scene.duration !== 3 || scene.video_path !== "C:/materials/a.mp4") {
    throw new Error("rea-video mapping failed");
  }
});

test("rejects material directory outside task directory", async () => {
  await expectReject(
    prepareCapsuleTask({ taskDirectory, materialDirectory: `${tempRoot}/outside`, videoFiles: [] }),
    "materialDirectory must be inside taskDirectory",
  );
});

test("reports unsupported when no video shot is available", async () => {
  const result = await runCapsuleCinema({
    invoke: async () => ({ ok: true, code: "", message: "unexpected" }),
  }, { taskDirectory, materialDirectory, videoFiles: [] });
  if (result.status !== "unsupported" || result.ok) throw new Error("missing media must be unsupported");
});

test("reports missing when managed entry is not installed", async () => {
  const result = await runCapsuleCinema({
    invoke: async () => ({ ok: false, code: "COMMAND_MISSING", message: "入口不存在" }),
  }, { taskDirectory, materialDirectory, videoFiles: [`${taskDirectory}/materials/a.mp4`] });
  if (result.status !== "missing" || result.ok) throw new Error("missing entry must be explicit");
});

async function expectReject(promise: Promise<unknown>, message: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error && error.message === message) return;
    throw error;
  }
  throw new Error(`expected rejection: ${message}`);
}
