import {
  type AspectRatio,
  type Draft,
  type ReplyV1,
  type Shot,
} from "../../shared/capsule-conversation";

const ASPECT_RATIOS: readonly AspectRatio[] = ["9:16", "16:9"];
const MAX_BRIEF_LENGTH = 2_000;
const MAX_EDIT_LENGTH = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const expected = new Set(keys);
  return Object.keys(value).length === expected.size && Object.keys(value).every((key) => expected.has(key));
}

function isAspectRatio(value: unknown): value is AspectRatio {
  return typeof value === "string" && ASPECT_RATIOS.includes(value as AspectRatio);
}

function isShot(value: unknown): value is Shot {
  if (!isRecord(value) || !hasExactKeys(value, ["id", "seconds", "description"])) return false;
  return (
    typeof value.id === "string" &&
    /^[A-Za-z0-9_-]+$/.test(value.id) &&
    typeof value.seconds === "number" &&
    Number.isFinite(value.seconds) &&
    value.seconds > 0 &&
    value.seconds <= 60 &&
    typeof value.description === "string" &&
    value.description.trim().length > 0 &&
    value.description.length <= MAX_BRIEF_LENGTH + 16
  );
}

function isDraft(value: unknown): value is Draft {
  if (!isRecord(value) || !hasExactKeys(value, ["revision", "brief", "aspectRatio", "shots"])) return false;
  if (
    typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1 || value.revision >= Number.MAX_SAFE_INTEGER ||
    typeof value.brief !== "string" ||
    value.brief.trim().length === 0 ||
    value.brief.length > MAX_BRIEF_LENGTH ||
    !isAspectRatio(value.aspectRatio) ||
    !Array.isArray(value.shots) ||
    value.shots.length !== 3 ||
    !Array.from(value.shots).every(isShot)
  ) {
    return false;
  }
  const ids = value.shots.map((shot) => shot.id);
  return new Set(ids).size === ids.length;
}

function invalid(): ReplyV1 {
  return { ok: false, code: "INVALID_INPUT" };
}

function simulation(draft: Draft): ReplyV1 {
  return { ok: true, simulation: true, draft };
}

const MAX_TOPIC_LENGTH = 60;

/**
 * Pull a short subject out of the brief so the simulated shots read as three
 * different beats instead of repeating the whole prompt verbatim.
 */
function storyboardTopic(brief: string): string {
  let text = brief
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[。．.!！?？;；,，]+$/u, "")
    .trim();
  let previous = "";
  while (previous !== text) {
    previous = text;
    text = text
      .replace(/^(?:请|帮我|帮忙|我想做?|我要做?|需要做?)\s*/u, "")
      .replace(/^(?:制作|做|生成|拍摄?|创作|剪辑|出)(?:一个|一条|一支|一段|个|条|支|段)?\s*/u, "")
      .replace(/^(?:please\s+)?(?:make|create|generate|produce|shoot)\s+(?:a|an|one)?\s*/iu, "")
      .replace(/^\d+(?:\.\d+)?\s*(?:秒钟?|seconds?|secs?|s)\s*(?:的|long)?\s*/iu, "")
      .replace(/^的\s*/u, "")
      .trim();
  }
  text = text.replace(/(?:的)?(?:短视频|视频|短片|影片|广告片|宣传片|广告|成片)$/u, "").trim();
  if (!text) text = "这段视频";
  return text.length > MAX_TOPIC_LENGTH ? `${text.slice(0, MAX_TOPIC_LENGTH)}…` : text;
}

function draftFromBrief(brief: string, aspectRatio: AspectRatio): Draft {
  const clean = brief.trim();
  const topic = storyboardTopic(clean);
  const descriptions = [
    `开场全景：交代「${topic}」的时间、地点与氛围，镜头缓慢推近，主体进入画面`,
    `中段跟拍：围绕「${topic}」展开核心过程，用中近景捕捉动作与关键细节`,
    `结尾定格：呈现「${topic}」的结果与落点，镜头拉远收束，留出标题或行动引导`,
  ];
  return {
    revision: 1,
    brief: clean,
    aspectRatio,
    shots: descriptions.map((description, index) => ({
      id: `s${index + 1}`,
      seconds: 5,
      description,
    })),
  };
}

export function runCapsuleConversation(input: unknown): ReplyV1 {
  if (!isRecord(input) || typeof input.op !== "string") return invalid();

  if (input.op === "draft") {
    if (!hasExactKeys(input, ["op", "brief", "aspectRatio"])) return invalid();
    if (
      typeof input.brief !== "string" ||
      input.brief.trim().length === 0 ||
      input.brief.length > MAX_BRIEF_LENGTH ||
      !isAspectRatio(input.aspectRatio)
    ) {
      return invalid();
    }
    return simulation(draftFromBrief(input.brief, input.aspectRatio));
  }

  if (input.op !== "edit") return invalid();
  if (!hasExactKeys(input, ["op", "draft", "expectedRevision", "sceneId", "text"])) return invalid();
  if (
    !isDraft(input.draft) ||
    typeof input.expectedRevision !== "number" ||
    !Number.isSafeInteger(input.expectedRevision) ||
    typeof input.sceneId !== "string" ||
    !/^[A-Za-z0-9_-]+$/.test(input.sceneId) ||
    typeof input.text !== "string" ||
    input.text.trim().length === 0 ||
    input.text.length > MAX_EDIT_LENGTH
  ) {
    return invalid();
  }
  if (input.expectedRevision !== input.draft.revision) {
    return { ok: false, code: "STALE_REVISION" };
  }
  if (!input.draft.shots.some((shot) => shot.id === input.sceneId)) {
    return { ok: false, code: "SCENE_NOT_FOUND" };
  }

  const text = input.text.trim();
  const draft: Draft = {
    ...input.draft,
    revision: input.draft.revision + 1,
    shots: input.draft.shots.map((shot) =>
      shot.id === input.sceneId ? { ...shot, description: text } : { ...shot },
    ),
  };
  return simulation(draft);
}
