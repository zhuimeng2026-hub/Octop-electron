import type { CapsuleLibraryContext } from "../../api/localLibrary";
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

const LIBRARY_PRODUCT_KEYS = [
  "id",
  "name",
  "model",
  "category",
  "sellingPoints",
] as const;
const LIBRARY_ASSET_KEYS = [
  "id",
  "mediaType",
  "usage",
  "description",
  "tags",
] as const;
const MAX_LIBRARY_ASSETS = 200;

function hasOnlyKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  const allowed = new Set(keys);
  return Object.keys(value).every((key) => allowed.has(key));
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isOptionalStringArray(value: unknown): value is string[] | undefined {
  return (
    value === undefined ||
    (Array.isArray(value) && value.every((item) => typeof item === "string"))
  );
}

export function isCapsuleLibraryContext(
  value: unknown,
): value is CapsuleLibraryContext {
  if (!isRecord(value) || !hasExactKeys(value, ["product", "assets"])) {
    return false;
  }
  const product = value.product;
  if (
    !isRecord(product) ||
    !hasOnlyKeys(product, LIBRARY_PRODUCT_KEYS) ||
    typeof product.id !== "string" ||
    product.id.trim().length === 0 ||
    typeof product.name !== "string" ||
    product.name.trim().length === 0 ||
    !isOptionalString(product.model) ||
    !isOptionalString(product.category) ||
    !isOptionalStringArray(product.sellingPoints)
  ) {
    return false;
  }
  if (
    !Array.isArray(value.assets) ||
    value.assets.length < 1 ||
    value.assets.length > MAX_LIBRARY_ASSETS
  ) {
    return false;
  }
  return value.assets.every((asset) => {
    if (
      !isRecord(asset) ||
      !hasOnlyKeys(asset, LIBRARY_ASSET_KEYS) ||
      typeof asset.id !== "string" ||
      asset.id.trim().length === 0 ||
      typeof asset.mediaType !== "string" ||
      asset.mediaType.trim().length === 0 ||
      !isOptionalString(asset.usage) ||
      !isOptionalString(asset.description) ||
      !isOptionalStringArray(asset.tags)
    ) {
      return false;
    }
    return true;
  });
}
