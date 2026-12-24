import type { LocalAsset, LocalProductWithCount } from "../library/library-types";
import type { LocalLibraryStore } from "../library/store";
import {
  type CapsuleLibraryAsset,
  type CapsuleLibraryContext,
  type CapsuleLibraryProduct,
  type CapsuleLibraryRequest,
  type Draft,
  type LibraryReplyV1,
} from "../../shared/capsule-conversation";
import { runCapsuleConversation } from "./capsule-conversation";

const MAX_ASSETS = 200;
const MAX_SUMMARY = 1_000;
type LibraryReader = Pick<LocalLibraryStore, "listProducts" | "productAssets" | "pathFor">;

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

function validEnvelope(value: unknown): value is CapsuleLibraryRequest {
  if (!isRecord(value) || !exactKeys(value, ["request", "productId", "assetIds"])) return false;
  return (
    isRecord(value.request) &&
    typeof value.productId === "string" &&
    /^[A-Za-z0-9_-]+$/.test(value.productId) &&
    Array.isArray(value.assetIds) &&
    value.assetIds.length >= 1 &&
    value.assetIds.every((id) => typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id)) &&
    new Set(value.assetIds).size === value.assetIds.length
  );
}

function projectProduct(value: LocalProductWithCount): CapsuleLibraryProduct {
  return {
    id: value.id,
    name: value.name,
    ...(safeString(value.model) ? { model: value.model } : {}),
    ...(safeString(value.category) ? { category: value.category } : {}),
    ...(value.sellingPoints.length ? { sellingPoints: value.sellingPoints.slice(0, 50) } : {}),
  };
}

function projectAsset(value: LocalAsset): CapsuleLibraryAsset {
  return {
    id: value.id,
    mediaType: value.mediaType,
    ...(safeString(value.usage) ? { usage: value.usage } : {}),
    ...(safeString(value.description) ? { description: value.description } : {}),
    ...(value.tags?.length ? { tags: value.tags.slice(0, 50) } : {}),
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
    .join("；")
    .slice(0, MAX_SUMMARY);
}

function attachContext(
  reply: ReturnType<typeof runCapsuleConversation>,
  context: CapsuleLibraryContext,
): LibraryReplyV1 {
  if (!reply.ok) return { ok: false, code: reply.code };
  return { ok: true, simulation: true, draft: reply.draft, context };
}

export async function runCapsuleConversationLibrary(
  store: LibraryReader,
  input: unknown,
): Promise<LibraryReplyV1> {
  if (!validEnvelope(input)) return invalid();

  if (input.assetIds.length > MAX_ASSETS) return { ok: false, code: "ASSET_LIMIT_EXCEEDED" };

  const request = input.request;
  const validated = runCapsuleConversation(request);
  if (!validated.ok) return { ok: false, code: validated.code };

  const resolved = await resolveCreationLibrary(store, input);
  if (!resolved.ok) return resolved;
  const context = resolved.context;
  if (request.op === "draft" && validated.ok) {
    const summary = contextSummary(context);
    const draft: Draft = {
      ...validated.draft,
      shots: validated.draft.shots.map((shot, index) =>
        index === 0
          ? { ...shot, description: `${summary}；${shot.description}`.slice(0, 2_000) }
          : { ...shot },
      ),
    };
    return attachContext({ ok: true, simulation: true, draft }, context);
  }
  return attachContext(validated, context);
}

export async function resolveCreationLibrary(
  store: LibraryReader,
  input: Pick<CapsuleLibraryRequest, "productId" | "assetIds">,
): Promise<{ ok: true; context: CapsuleLibraryContext } | Extract<LibraryReplyV1, {ok:false}>> {
  let product: LocalProductWithCount | undefined;
  try {
    product = (await store.listProducts()).find((item) => item.id === input.productId);
  } catch {
    return { ok: false, code: "LIBRARY_UNAVAILABLE" };
  }
  if (!product) return { ok: false, code: "PRODUCT_NOT_FOUND" };

  let selected: LocalAsset[];
  try {
    const stored = await store.productAssets(input.productId);
    const byID = new Map(stored.map((asset) => [asset.id, asset]));
    if (input.assetIds.some((id) => !byID.has(id))) {
      return { ok: false, code: "ASSET_NOT_OWNED" };
    }
    selected = input.assetIds.map((id) => byID.get(id) as LocalAsset);
    for (const id of input.assetIds) {
      const resolved = await store.pathFor(id);
      if (resolved.asset.productId !== input.productId) {
        return { ok: false, code: "ASSET_NOT_OWNED" };
      }
    }
  } catch {
    return { ok: false, code: "ASSET_NOT_FOUND" };
  }

  const context: CapsuleLibraryContext = {
    product: projectProduct(product),
    assets: selected.map(projectAsset),
  };
  return {ok:true, context};
}
