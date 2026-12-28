import type {
  BillingBudgetQuote,
  BillingCallInfo,
  CapsuleConversationAspectRatio,
  CapsuleConversationDraft,
  CapsuleConversationShot,
  CapsuleCreateJob,
  CapsuleCreateJobStatus,
  CapsuleCreateProject,
  CapsuleCreateSelection,
  CapsuleCreateTurn,
} from "../../utils/desktopBridge";

/**
 * Local validation for the capsule creation v2 bridge (`window.octopCapsuleCreate`).
 *
 * The Dashboard declares the bridge shapes locally and never imports desktop
 * sources. Every reply is treated as untrusted data: only well-formed fields
 * reach component state, and anything else becomes a generic invalid reply.
 */

export const MAX_CREATE_TEXT_LENGTH = 4_000;
export const MAX_CREATE_SHOTS = 30;
export const MAX_CREATE_SECONDS = 300;
export const MAX_CREATE_ASSETS = 200;
export const MAX_CREATE_ID_LENGTH = 128;
export const CREATE_CREDITS_PATTERN = /^(0|[1-9]\d{0,15})(\.\d{1,6})?$/;
export const CREATE_MAIN_IMAGE_TYPES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
];

const SHOT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const JOB_STATUSES: readonly CapsuleCreateJobStatus[] = [
  "running",
  "unknown",
  "completed",
  "blocked",
];

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown, max = MAX_CREATE_TEXT_LENGTH) {
  return typeof value === "string" && value.length <= max ? value : undefined;
}

export function isValidCreateText(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && value.length <= MAX_CREATE_TEXT_LENGTH;
}

export function isValidCreateCredits(value: string): boolean {
  return CREATE_CREDITS_PATTERN.test(value) && /[1-9]/.test(value);
}

function isAspectRatio(
  value: unknown,
): value is CapsuleConversationAspectRatio {
  return value === "9:16" || value === "16:9";
}

function isCreationShot(value: unknown): value is CapsuleConversationShot {
  if (!isRecord(value)) return false;
  if (
    value.kind !== undefined &&
    value.kind !== "video" &&
    value.kind !== "still"
  ) {
    return false;
  }
  return (
    typeof value.id === "string" &&
    SHOT_ID_PATTERN.test(value.id) &&
    typeof value.seconds === "number" &&
    Number.isFinite(value.seconds) &&
    value.seconds > 0 &&
    typeof value.description === "string" &&
    value.description.trim().length > 0 &&
    value.description.length <= MAX_CREATE_TEXT_LENGTH
  );
}

export const MAX_CREATE_IMAGE_SHOTS = 4;

export function isCreationDraft(
  value: unknown,
): value is CapsuleConversationDraft {
  if (!isRecord(value)) return false;
  if (
    value.mode !== undefined &&
    value.mode !== "video" &&
    value.mode !== "image"
  ) {
    return false;
  }
  if (
    typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1 ||
    typeof value.brief !== "string" ||
    value.brief.trim().length === 0 ||
    value.brief.length > MAX_CREATE_TEXT_LENGTH ||
    !isAspectRatio(value.aspectRatio) ||
    !Array.isArray(value.shots) ||
    value.shots.length < 1 ||
    value.shots.length > MAX_CREATE_SHOTS
  ) {
    return false;
  }
  if (value.mode === "image") {
    if (value.shots.length > MAX_CREATE_IMAGE_SHOTS) return false;
    if (
      !value.shots.every(
        (shot) =>
          isRecord(shot) &&
          shot.kind === "still" &&
          shot.seconds === 1 &&
          isCreationShot(shot),
      )
    ) {
      return false;
    }
  }
  let total = 0;
  const ids: string[] = [];
  for (const raw of value.shots) {
    if (!isCreationShot(raw)) return false;
    total += raw.seconds;
    ids.push(raw.id);
  }
  return total <= MAX_CREATE_SECONDS && new Set(ids).size === ids.length;
}

export function isCreationSelection(
  value: unknown,
): value is CapsuleCreateSelection {
  if (!isRecord(value)) return false;
  if (
    Object.keys(value).some(
      (key) => !["productId", "assetIds", "mainImageId"].includes(key),
    )
  ) {
    return false;
  }
  if (
    typeof value.productId !== "string" ||
    value.productId.length < 1 ||
    value.productId.length > MAX_CREATE_ID_LENGTH ||
    typeof value.mainImageId !== "string" ||
    value.mainImageId.length < 1 ||
    value.mainImageId.length > MAX_CREATE_ID_LENGTH ||
    !Array.isArray(value.assetIds) ||
    value.assetIds.length < 1 ||
    value.assetIds.length > MAX_CREATE_ASSETS
  ) {
    return false;
  }
  const assetIds = value.assetIds;
  if (
    !assetIds.every(
      (id): id is string =>
        typeof id === "string" &&
        id.length > 0 &&
        id.length <= MAX_CREATE_ID_LENGTH,
    )
  ) {
    return false;
  }
  return (
    new Set(assetIds).size === assetIds.length &&
    assetIds.includes(value.mainImageId)
  );
}

function parseBillingQuote(value: unknown): BillingBudgetQuote | null {
  if (!isRecord(value)) return null;
  const text = (key: string) =>
    typeof value[key] === "string" ? (value[key] as string) : null;
  const num = (key: string) =>
    typeof value[key] === "number" && Number.isFinite(value[key])
      ? (value[key] as number)
      : null;
  const quoteId = text("quoteId");
  const model = text("model");
  const status = text("status");
  if (!quoteId || !model || !status) return null;
  return {
    control: text("control") ?? "",
    status,
    quoteId,
    model,
    effectiveMaxTokens: num("effectiveMaxTokens"),
    pricingVersion: num("pricingVersion"),
    quotaPerCredit: num("quotaPerCredit"),
    estimatedQuota: num("estimatedQuota"),
    estimatedCredits: text("estimatedCredits"),
    availableQuota: num("availableQuota"),
    availableCredits: text("availableCredits"),
    walletCredits: text("walletCredits"),
    appLimitRemainingCredits: text("appLimitRemainingCredits"),
    heldCredits: text("heldCredits"),
    shortfallQuota: num("shortfallQuota"),
    shortfallCredits: text("shortfallCredits"),
    shortfallScope: text("shortfallScope"),
    sufficient: value.sufficient === true,
    asOf: text("asOf"),
    submittable: value.submittable === true,
  };
}

export function parseBillingInfo(value: unknown): BillingCallInfo | null {
  if (!isRecord(value)) return null;
  if (typeof value.status !== "string" || !value.status) return null;
  const info: BillingCallInfo = {
    taskId: typeof value.taskId === "string" ? value.taskId : null,
    callId: typeof value.callId === "string" ? value.callId : null,
    status: value.status,
  };
  if (typeof value.code === "string") info.code = value.code;
  if (typeof value.message === "string") info.message = value.message;
  const quote = parseBillingQuote(value.quote);
  if (quote) info.quote = quote;
  if (typeof value.netCredits === "string") info.netCredits = value.netCredits;
  if (typeof value.finishReason === "string")
    info.finishReason = value.finishReason;
  if (value.truncated === true) info.truncated = true;
  if (value.billingUncertain === true) info.billingUncertain = true;
  return info;
}

function parseJob(value: unknown): CapsuleCreateJob | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || !value.id) return null;
  if (
    typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1
  ) {
    return null;
  }
  if (
    typeof value.status !== "string" ||
    !JOB_STATUSES.includes(value.status as CapsuleCreateJobStatus)
  ) {
    return null;
  }
  const job: CapsuleCreateJob = {
    id: value.id,
    revision: value.revision,
    status: value.status as CapsuleCreateJobStatus,
  };
  const code = optionalString(value.code, 128);
  if (code) job.code = code;
  if (Array.isArray(value.imageUrls)) {
    if (
      value.imageUrls.length > 0 &&
      value.imageUrls.length <= MAX_CREATE_IMAGE_SHOTS &&
      value.imageUrls.every(
        (url): url is string =>
          typeof url === "string" &&
          /^octop:\/\/app\/video\/creation-image\/[a-f0-9]{64}$/.test(url),
      )
    ) {
      job.imageUrls = value.imageUrls;
    }
  }
  return job;
}

function parseSelection(value: unknown): CapsuleCreateSelection | undefined {
  return isCreationSelection(value) ? value : undefined;
}

function parseTurn(value: unknown): CapsuleCreateTurn | null {
  if (!isRecord(value)) return null;
  if (typeof value.text !== "string") return null;
  if (!isCreationDraft(value.draft)) return null;
  const turn: CapsuleCreateTurn = { text: value.text, draft: value.draft };
  const sceneId = optionalString(value.sceneId, 128);
  if (sceneId) turn.sceneId = sceneId;
  const billing = parseBillingInfo(value.billing);
  if (billing) turn.billing = billing;
  return turn;
}

export function parseProject(value: unknown): CapsuleCreateProject | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || !value.id) return null;
  if (!Array.isArray(value.turns) || !Array.isArray(value.jobs)) return null;
  const turns: CapsuleCreateTurn[] = [];
  for (const raw of value.turns) {
    const turn = parseTurn(raw);
    if (!turn) return null;
    turns.push(turn);
  }
  const jobs: CapsuleCreateJob[] = [];
  for (const raw of value.jobs) {
    const job = parseJob(raw);
    if (!job) return null;
    jobs.push(job);
  }
  const project: CapsuleCreateProject = { id: value.id, turns, jobs };
  const selection = parseSelection(value.selection);
  if (selection) project.selection = selection;
  if (isRecord(value.uncertain)) project.uncertain = value.uncertain;
  return project;
}

export type CreateFailure = { ok: false; code: string };

function parseFailure(value: UnknownRecord): CreateFailure {
  return {
    ok: false,
    code: typeof value.code === "string" && value.code ? value.code : "UNKNOWN",
  };
}

export type CreateListReply = { ok: true; projects: string[] } | CreateFailure;

export function parseListReply(value: unknown): CreateListReply | null {
  if (!isRecord(value)) return null;
  if (value.ok !== true) return parseFailure(value);
  if (
    !Array.isArray(value.projects) ||
    !value.projects.every((id) => typeof id === "string" && id.length > 0)
  ) {
    return null;
  }
  return { ok: true, projects: value.projects as string[] };
}

export type CreateReadReply =
  | { ok: true; project: CapsuleCreateProject }
  | CreateFailure;

export function parseReadReply(value: unknown): CreateReadReply | null {
  if (!isRecord(value)) return null;
  if (value.ok !== true) return parseFailure(value);
  const project = parseProject(value.project);
  return project ? { ok: true, project } : null;
}

export type CreateQuoteReply =
  | { ok: true; projectId: string; billing: BillingCallInfo; expiresAt: number }
  | (CreateFailure & { billing?: BillingCallInfo });

export function parseQuoteReply(value: unknown): CreateQuoteReply | null {
  if (!isRecord(value)) return null;
  if (value.ok !== true) {
    const failure: CreateFailure & { billing?: BillingCallInfo } =
      parseFailure(value);
    const billing = parseBillingInfo(value.billing);
    if (billing) failure.billing = billing;
    return failure;
  }
  const billing = parseBillingInfo(value.billing);
  if (
    typeof value.projectId !== "string" ||
    !value.projectId ||
    !billing ||
    typeof value.expiresAt !== "number" ||
    !Number.isFinite(value.expiresAt)
  ) {
    return null;
  }
  return {
    ok: true,
    projectId: value.projectId,
    billing,
    expiresAt: value.expiresAt,
  };
}

export type CreateProjectReply =
  | { ok: true; project: CapsuleCreateProject }
  | (CreateFailure & {
      project?: CapsuleCreateProject;
      billing?: BillingCallInfo;
    });

export function parseProjectReply(value: unknown): CreateProjectReply | null {
  if (!isRecord(value)) return null;
  const project =
    value.project === undefined ? undefined : parseProject(value.project);
  if (value.project !== undefined && !project) return null;
  if (value.ok === true) {
    if (!project) return null;
    return { ok: true, project };
  }
  const failure: CreateFailure & {
    project?: CapsuleCreateProject;
    billing?: BillingCallInfo;
  } = parseFailure(value);
  if (project) failure.project = project;
  const billing = parseBillingInfo(value.billing);
  if (billing) failure.billing = billing;
  return failure;
}

export function parseExportReply(
  value: unknown,
): { ok: true } | CreateFailure | null {
  if (!isRecord(value)) return null;
  if (value.ok === true) return { ok: true };
  return parseFailure(value);
}
