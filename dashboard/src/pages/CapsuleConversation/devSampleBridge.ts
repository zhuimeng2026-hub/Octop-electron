import type {
  CapsuleConversationAspectRatio,
  CapsuleConversationBridge,
  CapsuleConversationDraft,
  CapsuleConversationReplyV1,
} from "../../utils/desktopBridge";
import {
  MAX_BRIEF_LENGTH,
  MAX_EDIT_LENGTH,
  isCapsuleConversationAspectRatio,
  isCapsuleConversationDraft,
} from "./validation";

const SHOT_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  const expected = new Set(keys);
  return (
    Object.keys(value).length === expected.size &&
    Object.keys(value).every((key) => expected.has(key))
  );
}

function invalid(): CapsuleConversationReplyV1 {
  return { ok: false, code: "INVALID_INPUT" };
}

function simulation(
  draft: CapsuleConversationDraft,
): CapsuleConversationReplyV1 {
  return { ok: true, simulation: true, draft };
}

const MAX_TOPIC_LENGTH = 60;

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
      .replace(
        /^(?:制作|做|生成|拍摄?|创作|剪辑|出)(?:一个|一条|一支|一段|个|条|支|段)?\s*/u,
        "",
      )
      .replace(
        /^(?:please\s+)?(?:make|create|generate|produce|shoot)\s+(?:a|an|one)?\s*/iu,
        "",
      )
      .replace(
        /^\d+(?:\.\d+)?\s*(?:秒钟?|seconds?|secs?|s)\s*(?:的|long)?\s*/iu,
        "",
      )
      .replace(/^的\s*/u, "")
      .trim();
  }
  text = text
    .replace(/(?:的)?(?:短视频|视频|短片|影片|广告片|宣传片|广告|成片)$/u, "")
    .trim();
  if (!text) text = "这段视频";
  return text.length > MAX_TOPIC_LENGTH
    ? `${text.slice(0, MAX_TOPIC_LENGTH)}…`
    : text;
}

function draftFromBrief(
  brief: string,
  aspectRatio: CapsuleConversationAspectRatio,
): CapsuleConversationDraft {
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

/**
 * Dev-only stand-in for the desktop v1 channel.
 *
 * Mirrors the same fixed sample and strict validation as the shell's pure
 * conversation handler so the Dashboard can be developed in a browser without
 * the bridge. It never reaches the network, credits or the workspace.
 */
export function runDevSampleConversation(
  input: unknown,
): CapsuleConversationReplyV1 {
  if (!isRecord(input) || typeof input.op !== "string") return invalid();

  if (input.op === "draft") {
    if (!hasExactKeys(input, ["op", "brief", "aspectRatio"])) return invalid();
    if (
      typeof input.brief !== "string" ||
      input.brief.trim().length === 0 ||
      input.brief.length > MAX_BRIEF_LENGTH ||
      !isCapsuleConversationAspectRatio(input.aspectRatio)
    ) {
      return invalid();
    }
    return simulation(draftFromBrief(input.brief, input.aspectRatio));
  }

  if (input.op !== "edit") return invalid();
  if (
    !hasExactKeys(input, ["op", "draft", "expectedRevision", "sceneId", "text"])
  ) {
    return invalid();
  }
  if (
    !isCapsuleConversationDraft(input.draft) ||
    typeof input.expectedRevision !== "number" ||
    !Number.isSafeInteger(input.expectedRevision) ||
    typeof input.sceneId !== "string" ||
    !SHOT_ID_PATTERN.test(input.sceneId) ||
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
  const draft: CapsuleConversationDraft = {
    ...input.draft,
    revision: input.draft.revision + 1,
    shots: input.draft.shots.map((shot) =>
      shot.id === input.sceneId ? { ...shot, description: text } : { ...shot },
    ),
  };
  return simulation(draft);
}

export function createDevSampleConversationBridge(): CapsuleConversationBridge {
  return {
    invoke: async (request) => runDevSampleConversation(request),
  };
}
