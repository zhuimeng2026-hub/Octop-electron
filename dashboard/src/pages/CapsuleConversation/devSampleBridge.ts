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

function draftFromBrief(
  brief: string,
  aspectRatio: CapsuleConversationAspectRatio,
): CapsuleConversationDraft {
  const clean = brief.trim();
  return {
    revision: 1,
    brief: clean,
    aspectRatio,
    shots: [1, 2, 3].map((number) => ({
      id: `s${number}`,
      seconds: 5,
      description: `${clean}（镜头 ${number}）`,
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
