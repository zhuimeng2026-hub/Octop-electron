/**
 * Local-first product library types, mirrored from the retired Go shell
 * (`desktop/src/library_store.go`). Field names are part of the dashboard
 * contract (`dashboard/src/api/localLibrary.ts`) — do not rename them.
 */

export interface LocalAsset {
  id: string;
  filename: string;
  mediaType: string;
  bytes: number;
  sha256: string;
  group?: string;
  category?: string;
  description?: string;
  recognitionError?: string;
  tags?: string[];
  usage?: string;
  productId?: string;
  storedName: string;
  createdAt: number;
}

export interface LocalProduct {
  id: string;
  name: string;
  model?: string;
  category?: string;
  sellingPoints?: string[];
  createdAt: number;
}

/** A product with its filed asset count, as returned by `listProducts`. */
export interface LocalProductWithCount {
  id: string;
  name: string;
  model: string;
  category: string;
  sellingPoints: string[];
  assetCount: number;
  createdAt: number;
}

/** One reviewed group from the AI grouping plan. */
export interface LocalArchiveGroup {
  productId?: string;
  name?: string;
  model?: string;
  category?: string;
  sellingPoints?: string[];
  itemIds: string[];
}

export interface ArchiveResult {
  createdProducts: number;
  reusedProducts: number;
  filedAssets: number;
  missingAssets: string[];
}

/** Metadata patch fields accepted by `add` and `updateMeta`. */
export interface AssetMeta {
  group?: unknown;
  category?: unknown;
  description?: unknown;
  recognitionError?: unknown;
  usage?: unknown;
  tags?: unknown;
}

/** A picked local file, as returned by `pickFiles` / `pickDirectory`. */
export interface PickedPath {
  path: string;
  name: string;
  bytes: number;
  mediaType: string;
}

/** Error codes the dashboard knows how to render. */
export type LibraryErrorCode =
  | "AUTH_REQUIRED"
  | "LIBRARY_INVALID"
  | "LIBRARY_NOT_FOUND"
  | "LIBRARY_IO"
  | "CANCELLED"
  | "RUNTIME_MISSING"
  | "RUNTIME_UNAVAILABLE"
  | "INVALID_TARGETS"
  | "BATCH_UNAVAILABLE"
  | "BUSY"
  | "SAVE_FAILED"
  | "RECOGNITION_FAILED"
  | "VISION_MODEL_UNAVAILABLE"
  | "IMAGE_TOO_LARGE"
  | "IMAGE_UNSUPPORTED"
  | "INTERNAL";

export class LibraryError extends Error {
  readonly code: LibraryErrorCode;

  constructor(code: LibraryErrorCode) {
    super(code);
    this.name = "LibraryError";
    this.code = code;
  }
}

/**
 * Map an unknown thrown value to a dashboard-known code.
 * Only the whitelist the page can render is forwarded; anything else is
 * collapsed to INTERNAL so a raw token never reaches the UI.
 */
const CODES = new Set<LibraryErrorCode>([
  "AUTH_REQUIRED",
  "LIBRARY_INVALID",
  "LIBRARY_NOT_FOUND",
  "LIBRARY_IO",
  "CANCELLED",
  "RUNTIME_MISSING",
  "RUNTIME_UNAVAILABLE",
  "INVALID_TARGETS",
  "BATCH_UNAVAILABLE",
  "BUSY",
  "SAVE_FAILED",
  "RECOGNITION_FAILED",
  "VISION_MODEL_UNAVAILABLE",
  "IMAGE_TOO_LARGE",
  "IMAGE_UNSUPPORTED",
  "INTERNAL",
]);

export function libraryErrorCode(error: unknown): LibraryErrorCode {
  if (error instanceof LibraryError) return error.code;
  const code = error instanceof Error ? error.message : String(error);
  return CODES.has(code as LibraryErrorCode) ? (code as LibraryErrorCode) : "INTERNAL";
}
