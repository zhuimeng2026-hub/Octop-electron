import type { LocalLibraryStore } from "../library/store";
import {
  type CapsuleLibraryAsset,
  type CapsuleLibraryContext,
  type CapsuleLibraryRequest,
  type CapsuleLibraryProduct,
  type Draft,
  type LibraryReplyV1,
  type RequestV1,
} from "../../shared/capsule-conversation";
import { runCapsuleConversation } from "./capsule-conversation";

const MAX_ASSETS = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const expected = new Set(keys);
  const actual = Object.keys(value);
  return actual.length === expected.size && actual.every((key) => expected.has(key));
}

function invalid(): LibraryReplyV1 {
  return { ok: false, code: "INVALID_INPUT" };
}

function safeString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function validRequest(value: unknown): value is CapsuleLibraryRequest {
  if (!isRecord(value) || !exactKeys(value, ["request", "productId", "assetIds"])) return false;
  return (
    isRecord(value.request) &&
    typeof value.productId === "string" &&
    /^[A-Za-z0-9_-]+$/.test(value.productId) &&
    Array.isArray(value.assetIds) &&
    value.assetIds.length >= 1 &&
    value.assetIds.length <= MAX_ASSETS &&
    value.assetIds.every((id) => typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id)) &&
    new Set(value.assetIds).size === value.assetIds.length
  );
}

function projectProduct(value: Record<string, unknown>): CapsuleLibraryProduct {
  const sellingPoints = Array.isArray(value.sellingPoints)
    ? value.sellingPoints.filter((item): item is string => typeof item === "string").slice(0, 50)
    : undefined;
  return {
    id: String(value.id),
    name: String(value.name),
    ...(safeString(value.model) ? { model: safeString(value.model) } : {}),
    ...(safeString(value.category) ? { category: safeString(value.category) } : {}),
    ...(sellingPoints?.length ? { sellingPoints } : {}),
  };
}

function projectAsset(value: Record<string, unknown>): CapsuleLibraryAsset {
  const tags = Array.isArray(value.tags)
    ? value.tags.filter((item): item is string => typeof item === "string").slice(0, 50)
    : undefined;
  return {
    id: String(value.id),
    mediaType: String(value.mediaType),
    ...(safeString(value.usage) ? { usage: safeString(value.usage) } : {}),
    ...(safeString(value.description) ? { description: safeString(value.description) } : {}),
    ...(tags?.length ? { tags } : {}),
  };
}

function contextSummary(context: CapsuleLibraryContext): string {
  const product = context.product;
  const points = product.sellingPoints?.join("、");
  const assets = context.assets
    .map((asset) => asset.description ?? asset.usage ?? asset.mediaType)
    .filter(Boolean)
    .join("、");
  return [
    `商品：${product.name}`,
    product.model ? `型号：${product.model}` : "",
    points ? `卖点：${points}` : "",
    assets ? `素材描述：${assets}` : "",
  ]
    .filter(Boolean)
    .join("；");
}

function withoutLibraryContext(request: RequestV1): RequestV1 {
  if (request.op !== "edit") return request;
  const { libraryContext: _ignored, ...draft } = request.draft as Draft & {
    libraryContext?: CapsuleLibraryContext;
  };
  return { ...request, draft } as RequestV1;
}

function attachContext(reply: ReturnType<typeof runCapsuleConversation>, context: CapsuleLibraryContext): LibraryReplyV1 {
  if (!reply.ok) return { ok: false, code: reply.code };
  return {
    ok: true,
    simulation: true,
    draft: { ...reply.draft, libraryContext: context } as Draft,
    context,
  };
}

export async function runCapsuleConversationLibrary(
  store: LocalLibraryStore,
  input: unknown,
): Promise<LibraryReplyV1> {
  if (!validRequest(input)) return invalid();

  let product: Record<string, unknown> | undefined;
  try {
    product = (await store.listProducts()).find((item) => item.id === input.productId) as
      | Record<string, unknown>
      | undefined;
  } catch {
    return { ok: false, code: "LIBRARY_UNAVAILABLE" };
  }
  if (!product) return { ok: false, code: "PRODUCT_NOT_FOUND" };

  let assets: Record<string, unknown>[];
  try {
    const stored = await store.productAssets(input.productId);
    const byID = new Map(stored.map((asset) => [asset.id, asset]));
    if (input.assetIds.some((id) => !byID.has(id))) {
      return { ok: false, code: "ASSET_NOT_OWNED" };
    }
    assets = input.assetIds.map((id) => byID.get(id) as unknown as Record<string, unknown>);
    for (const id of input.assetIds) await store.pathFor(id);
  } catch {
    return { ok: false, code: "ASSET_NOT_FOUND" };
  }

  const context: CapsuleLibraryContext = {
    product: projectProduct(product),
    assets: assets.map(projectAsset),
  };
  const request = input.request;
  let planned: RequestV1 = withoutLibraryContext(request);
  if (planned.op === "draft") {
    planned = { ...planned, brief: `${planned.brief.trim()}\n${contextSummary(context)}` };
  }
  const reply = runCapsuleConversation(planned);
  return attachContext(reply, context);
}
