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

function draftFromBrief(brief: string, aspectRatio: AspectRatio): Draft {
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
