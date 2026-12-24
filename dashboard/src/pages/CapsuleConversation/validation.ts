import type {
  CapsuleConversationAspectRatio,
  CapsuleConversationDraft,
  CapsuleConversationShot,
} from "../../utils/desktopBridge";

export const MAX_BRIEF_LENGTH = 2_000;
export const MAX_EDIT_LENGTH = 500;

const ASPECT_RATIOS: readonly CapsuleConversationAspectRatio[] = [
  "9:16",
  "16:9",
];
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

export function isCapsuleConversationAspectRatio(
  value: unknown,
): value is CapsuleConversationAspectRatio {
  return (
    typeof value === "string" &&
    ASPECT_RATIOS.includes(value as CapsuleConversationAspectRatio)
  );
}

export function isCapsuleConversationShot(
  value: unknown,
): value is CapsuleConversationShot {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["id", "seconds", "description"])
  ) {
    return false;
  }
  return (
    typeof value.id === "string" &&
    SHOT_ID_PATTERN.test(value.id) &&
    typeof value.seconds === "number" &&
    Number.isFinite(value.seconds) &&
    value.seconds > 0 &&
    value.seconds <= 60 &&
    typeof value.description === "string" &&
    value.description.trim().length > 0 &&
    value.description.length <= MAX_BRIEF_LENGTH + 16
  );
}

export function isCapsuleConversationDraft(
  value: unknown,
): value is CapsuleConversationDraft {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["revision", "brief", "aspectRatio", "shots"])
  ) {
    return false;
  }
  if (
    typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1 ||
    value.revision >= Number.MAX_SAFE_INTEGER ||
    typeof value.brief !== "string" ||
    value.brief.trim().length === 0 ||
    value.brief.length > MAX_BRIEF_LENGTH ||
    !isCapsuleConversationAspectRatio(value.aspectRatio) ||
    !Array.isArray(value.shots) ||
    value.shots.length !== 3 ||
    !Array.from(value.shots).every(isCapsuleConversationShot)
  ) {
    return false;
  }
  const ids = value.shots.map((shot) => shot.id);
  return new Set(ids).size === ids.length;
}
