/**
 * Client-side access to the shell's local-first product library (PRD §3.7).
 *
 * In the desktop shell the material bytes and their classification live on the
 * client machine via `window.octopDesktopLibrary`; the remote server is used
 * only for AI recognition. In a browser the bridge is absent, so callers fall
 * back to the hosted product-library API and behaviour is unchanged.
 */

import { getAuthToken, request, requestUpload } from "./request";
import type {
  DesktopVideoTargetRequest,
  DesktopVideoOutput,
} from "../context/DesktopVideoJobsContext";
import type {
  CapsuleConversationDraft,
  CapsuleConversationRequestV1,
} from "../utils/desktopBridge";

export type LocalVideoTargetRequest = DesktopVideoTargetRequest;
export type LocalVideoOutput = DesktopVideoOutput;

export interface LocalAsset {
  id: string;
  filename: string;
  mediaType: string;
  bytes: number;
  sha256: string;
  group?: string;
  category?: string;
  description?: string;
  tags?: string[];
  usage?: string;
  localPath?: string;
  productId?: string;
  createdAt?: number;
  recognitionError?: string;
}

export interface LocalProduct {
  id: string;
  name: string;
  model?: string;
  category?: string;
  sellingPoints?: string[];
  assetCount: number;
  createdAt?: number;
}

export type CapsuleLibraryProduct = {
  id: string;
  name: string;
  model?: string;
  category?: string;
  sellingPoints?: string[];
};

export type CapsuleLibraryAsset = {
  id: string;
  mediaType: string;
  usage?: string;
  description?: string;
  tags?: string[];
};

export type CapsuleLibraryContext = {
  product: CapsuleLibraryProduct;
  assets: CapsuleLibraryAsset[];
};

export type CapsuleLibraryErrorCode =
  | "INVALID_INPUT"
  | "AUTH_REQUIRED"
  | "PRODUCT_NOT_FOUND"
  | "ASSET_NOT_FOUND"
  | "ASSET_LIMIT_EXCEEDED"
  | "ASSET_NOT_OWNED"
  | "LIBRARY_UNAVAILABLE"
  | "STALE_REVISION"
  | "SCENE_NOT_FOUND";

export type CapsuleLibraryReply =
  | {
      ok: true;
      simulation: true;
      draft: CapsuleConversationDraft;
      context: CapsuleLibraryContext;
    }
  | { ok: false; code: CapsuleLibraryErrorCode };

export interface LocalPlanGroup {
  id?: string;
  filename: string;
  group?: string;
  category?: string;
  description?: string;
  tags?: string[];
  confidence?: number;
  group_source?: string;
}

export interface LocalPlanGroupResult {
  key: string;
  suggested_name: string;
  category: string;
  items: LocalPlanGroup[];
}

export interface PickedPath {
  path: string;
  name: string;
  bytes: number;
  mediaType: string;
}

export class LocalLibraryBridgeError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "LocalLibraryBridgeError";
    this.code = code;
  }
}

function bridgeErrorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[A-Z_]+$/.test(code)) return code;
  }
  return "INTERNAL";
}

export function isLocalLibraryAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.octopDesktopLibrary?.request === "function"
  );
}

/**
 * Browser / remote-shell mode keeps the picked image metadata in the tab
 * session so the material library and the video wizard share one set of
 * "local" assets. Bytes never leave this machine except for the stateless
 * recognition call; the object URLs are only valid for the current document.
 */
const BROWSER_LIBRARY_KEY = "octop.browser-local-library";

export interface BrowserLibrarySnapshot {
  assets: LocalAsset[];
  previews: Record<string, string>;
}

export function readBrowserLibrary(): BrowserLibrarySnapshot {
  try {
    const raw = window.sessionStorage.getItem(BROWSER_LIBRARY_KEY);
    if (!raw) return { assets: [], previews: {} };
    const parsed = JSON.parse(raw) as BrowserLibrarySnapshot;
    return {
      assets: Array.isArray(parsed.assets) ? parsed.assets : [],
      previews: parsed.previews ?? {},
    };
  } catch {
    return { assets: [], previews: {} };
  }
}

export function writeBrowserLibrary(snapshot: BrowserLibrarySnapshot): void {
  try {
    window.sessionStorage.setItem(
      BROWSER_LIBRARY_KEY,
      JSON.stringify(snapshot),
    );
  } catch {
    // Session storage is best effort; the current page still holds the assets.
  }
}

/** Group browser-recognised assets into pseudo-products for the wizard. */
export function browserProducts(assets: LocalAsset[]): LocalProduct[] {
  const groups = new Map<string, LocalAsset[]>();
  assets.forEach((asset) => {
    const key = asset.group || asset.category || asset.productId || "";
    if (!key) return;
    const members = groups.get(key) ?? [];
    members.push(asset);
    groups.set(key, members);
  });
  return Array.from(groups, ([name, members]) => ({
    id: `browser-product:${name}`,
    name,
    category: members[0]?.category,
    assetCount: members.length,
  }));
}

export interface RecognizedUpload {
  path: string;
  media_type: string;
  sha256: string;
  bytes: number;
  group?: string;
  category?: string;
  description?: string;
  tags?: string[];
  confidence?: number;
  group_source?: string;
  error?: string;
  reused?: boolean;
  duplicate?: boolean;
}

/**
 * Recognise images picked from this machine without a desktop bridge. The
 * bytes are uploaded for the vision call only — the server writes no files
 * and creates no product/asset rows, so the library stays on this machine.
 */
export function recognizeFiles(files: File[]): Promise<{
  items: RecognizedUpload[];
  model: string;
  mode: string;
}> {
  const body = new FormData();
  files.forEach((file) => body.append("files", file, file.name));
  return requestUpload("/product-library/recognize", body);
}

async function call<T>(
  action: string,
  payload: Record<string, unknown> = {},
): Promise<T> {
  const bridge = window.octopDesktopLibrary;
  if (!bridge) throw new LocalLibraryBridgeError("LOCAL_LIBRARY_UNAVAILABLE");
  const token = getAuthToken();
  if (!token) throw new LocalLibraryBridgeError("AUTH_REQUIRED");
  try {
    return (await bridge.request(action, token, payload)) as T;
  } catch (error) {
    throw new LocalLibraryBridgeError(bridgeErrorCode(error));
  }
}

export function supportsLocalRenderTargets(): boolean {
  return window.octopDesktopLibrary?.renderTargetsVersion === 1;
}

export const localLibrary = {
  /** Open a native multi-file picker; returns absolute local paths. */
  async pickFiles(): Promise<PickedPath[]> {
    const res = await call<{ items: PickedPath[] }>("pickFiles");
    return res.items ?? [];
  },

  /** Open a native directory picker; returns image paths found under it. */
  async pickDirectory(): Promise<PickedPath[]> {
    const res = await call<{ items: PickedPath[] }>("pickDirectory");
    return res.items ?? [];
  },

  /**
   * Read the chosen local files into the library. When `recognize` is true the
   * shell spends one vision call per distinct image via the server's stateless
   * recognize endpoint and stores the classification locally too.
   */
  async ingest(options: {
    paths: string[];
    recognize?: boolean;
    mode?: "categorize" | "describe";
  }): Promise<LocalAsset[]> {
    const res = await call<{ items: LocalAsset[] }>("ingest", {
      body: {
        paths: options.paths,
        recognize: options.recognize ?? true,
        mode: options.mode ?? "categorize",
      },
    });
    return res.items ?? [];
  },

  async recognizeExisting(
    ids: string[],
  ): Promise<Array<Pick<LocalAsset, "id"> & Partial<LocalAsset>>> {
    const items: Array<Pick<LocalAsset, "id"> & Partial<LocalAsset>> = [];
    for (let offset = 0; offset < ids.length; offset += 500) {
      const res = await call<{ items: typeof items }>("recognizeExisting", {
        body: { ids: ids.slice(offset, offset + 500), mode: "categorize" },
      });
      items.push(...(res.items ?? []));
    }
    return items;
  },

  async list(): Promise<LocalAsset[]> {
    return call<LocalAsset[]>("list");
  },

  async updateMeta(
    id: string,
    meta: Record<string, unknown>,
  ): Promise<LocalAsset> {
    return call<LocalAsset>("updateMeta", { body: { id, meta } });
  },

  async remove(id: string): Promise<boolean> {
    const res = await call<{ ok: boolean }>("remove", { id });
    return Boolean(res?.ok);
  },

  /** List local products with their filed asset counts. */
  async listProducts(): Promise<LocalProduct[]> {
    return call<LocalProduct[]>("listProducts");
  },

  /** Assets filed under a local product. */
  async productAssets(productId: string): Promise<LocalAsset[]> {
    return call<LocalAsset[]>("productAssets", { id: productId });
  },

  /**
   * Send one v1 conversation request with an explicit product/asset selection.
   * The payload carries exactly `request`, `productId` and `assetIds`; the
   * desktop main process binds the selection context to the returned revision.
   */
  async capsuleDraft(
    request: CapsuleConversationRequestV1,
    productId: string,
    assetIds: string[],
  ): Promise<CapsuleLibraryReply> {
    return call<CapsuleLibraryReply>("capsuleDraft", {
      request,
      productId,
      assetIds,
    });
  },

  /**
   * Commit a reviewed grouping plan into local products. A group with an
   * existing productId reuses it; otherwise a new local product is created.
   */
  async archiveGroups(
    groups: Array<{
      productId?: string;
      name: string;
      model?: string;
      category?: string;
      sellingPoints?: string[];
      itemIds: string[];
    }>,
  ): Promise<{
    createdProducts: number;
    reusedProducts: number;
    filedAssets: number;
    missingAssets: string[];
  }> {
    return call("archiveGroups", { body: { groups } });
  },

  async jobStatus(id: string): Promise<{
    id: string;
    state: string;
    progress?: number | null;
    errorCode?: string;
    videoUrl?: string;
    targets?: LocalVideoOutput[];
  }> {
    return call("jobStatus", { id });
  },

  /** Read one asset's bytes as a base64 data URL for local preview. */
  async previewUrl(id: string): Promise<string | null> {
    try {
      const res = await call<{ mediaType: string; data: string }>("read", {
        id,
      });
      return `data:${res.mediaType};base64,${res.data}`;
    } catch {
      return null;
    }
  },

  /**
   * The absolute path of one stored asset.
   *
   * Local tools (the video studio) read real files, so a path is needed
   * rather than bytes. Only the desktop shell can answer this; in browser mode
   * there is no file behind the asset, and this returns null.
   */
  async assetPath(id: string): Promise<string | null> {
    if (!isLocalLibraryAvailable()) return null;
    try {
      const res = await call<{ path: string }>("assetPath", { id });
      return res?.path ?? null;
    } catch {
      return null;
    }
  },

  /**
   * Render entirely from local material. `script` is the confirmed Remotion
   * script; `assetMap` maps each scene asset basename to a local asset id.
   *
   * `audioJson` + `narrationClips` carry a re-narrated audio plan: the shell
   * writes the clips into `assets/` and the plan as `audio.json`, then renders
   * the *same* script, so only the voice changes.
   */
  async renderLocal(options: {
    projectId: string;
    title: string;
    script: unknown;
    assetMap: Record<string, string>;
    audioJson?: unknown;
    narrationClips?: Array<{ filename: string; data: string }>;
    targets?: LocalVideoTargetRequest[];
  }): Promise<{ jobId: string; state: string }> {
    if (options.targets?.length && !supportsLocalRenderTargets()) {
      throw new LocalLibraryBridgeError("BATCH_UNAVAILABLE");
    }
    return call<{ jobId: string; state: string }>("renderLocal", {
      body: {
        projectId: options.projectId,
        title: options.title,
        script: options.script,
        assetMap: options.assetMap,
        audioJson: options.audioJson,
        ...(options.narrationClips?.length
          ? { narrationClips: options.narrationClips }
          : {}),
        ...(options.targets?.length && supportsLocalRenderTargets()
          ? { targets: options.targets }
          : {}),
      },
    });
  },

  async saveLocal(id: string): Promise<boolean> {
    const res = await call<{ saved: boolean }>("saveLocal", { id });
    return Boolean(res?.saved);
  },

  async saveLocalBatch(id: string): Promise<boolean> {
    const res = await call<{ saved: boolean }>("saveLocalBatch", { id });
    return Boolean(res?.saved);
  },
};

export interface LocalPlanResult {
  script: {
    title: string;
    fps?: number;
    width: number;
    height: number;
    scenes: Array<{
      id: string;
      type: string;
      asset?: string;
      duration?: number;
      [key: string]: unknown;
    }>;
  };
  assets: Array<{ id: string; export_name: string; media_type: string }>;
  brief?: {
    instructions: string;
    language: "zh" | "en";
    format: "landscape" | "portrait" | "square";
    product_name: string;
  };
  generator: string;
}

/**
 * Group already-recognised local asset metadata into a review plan. Pure
 * server-side computation (no model, no storage, no material bytes) — the
 * grouping key matches the hosted directory-import wizard.
 */
export function groupPlan(input: {
  items: Array<{
    id: string;
    filename?: string;
    group?: string;
    category?: string;
    description?: string;
    tags?: string[];
    confidence?: number;
    group_source?: string;
  }>;
}): Promise<{
  groups: LocalPlanGroupResult[];
  skipped: number;
  total: number;
}> {
  return request("/product-library/group-plan", {
    method: "POST",
    body: JSON.stringify(input.items),
  });
}

type LocalPlanningInput = Parameters<typeof planLocal>[0];

/** Pure deterministic planner shared by desktop rendering and its harness. */
export function buildLocalTemplatePlan(
  input: LocalPlanningInput,
): LocalPlanResult {
  const product = input.product;
  const dimensions = {
    landscape: [1920, 1080],
    portrait: [1080, 1920],
    square: [1080, 1080],
  } as const;
  const format = input.request?.format ?? "portrait";
  const [width, height] = dimensions[format];
  const scenes: LocalPlanResult["script"]["scenes"] = [
    {
      id: "product-title",
      type: "title",
      duration: 3,
      text: product.name,
      subtitle: product.model ?? "",
    },
  ];
  if (
    input.request?.include_selling_points !== false &&
    product.selling_points?.length
  ) {
    scenes.push({
      id: "selling-points",
      type: "bullets",
      duration: 4,
      bullets: product.selling_points,
    });
  }
  const assets: LocalPlanResult["assets"] = [];
  for (const [index, asset] of input.assets.entries()) {
    if (
      !asset.media_type.startsWith("image/") &&
      !asset.media_type.startsWith("video/")
    )
      continue;
    const rawFilename = asset.filename;
    const rawDot = rawFilename.lastIndexOf(".");
    const rawExtension =
      rawDot > 0 &&
      rawFilename.length - rawDot <= 24 &&
      /^[A-Za-z0-9]+$/.test(rawFilename.slice(rawDot + 1))
        ? rawFilename.slice(rawDot)
        : "";
    const rawStem = rawExtension ? rawFilename.slice(0, rawDot) : rawFilename;
    const safeStem =
      rawStem.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+|[._]+$/g, "") ||
      `asset-${index}`;
    const rawName = `${safeStem}${rawExtension}`;
    // Keep the generated basename under common Windows path component limits,
    // accounting for the asset id prefix, while retaining the file extension.
    const maxName = Math.max(1, 220 - asset.id.length - 1);
    const extension = rawExtension;
    const stem = extension ? rawName.slice(0, -extension.length) : rawName;
    const name =
      rawName.length <= maxName
        ? rawName
        : `${stem.slice(
            0,
            Math.max(1, maxName - extension.length),
          )}${extension}`;
    const exportName = `${asset.id}-${name}`;
    scenes.push({
      id: `asset-${index + 1}`,
      type: asset.media_type.startsWith("video/") ? "video" : "image",
      duration: input.request?.seconds_per_asset ?? 4,
      asset: exportName,
    });
    assets.push({
      id: asset.id,
      export_name: exportName,
      media_type: asset.media_type,
    });
  }
  scenes.push({
    id: "endcard",
    type: "endcard",
    duration: 2,
    text: product.name,
  });
  return {
    script: { title: product.name, fps: 30, width, height, scenes },
    assets,
    brief: {
      instructions: input.request?.instructions ?? "",
      language: input.request?.language ?? "zh",
      format,
      product_name: product.name,
    },
    generator: "template-v1",
  };
}

/** Stateless template plan for local material — no server-side material needed. */
export function planLocal(input: {
  product: {
    name: string;
    model?: string;
    category?: string;
    selling_points?: string[];
  };
  assets: Array<{
    id: string;
    filename: string;
    media_type: string;
    usage?: string;
    priority?: number;
    description?: string;
    tags?: string[];
    category?: string;
  }>;
  generator?: "template" | "llm";
  request?: {
    instructions?: string;
    format?: "landscape" | "portrait" | "square";
    language?: "zh" | "en";
    seconds_per_asset?: number;
    include_selling_points?: boolean;
  };
}): Promise<LocalPlanResult> {
  // Desktop planning is deterministic and fully on-device. Web retains the hosted planner.
  if (isLocalLibraryAvailable())
    return Promise.resolve(buildLocalTemplatePlan(input));
  return request<LocalPlanResult>("/product-library/plan-local", {
    method: "POST",
    body: JSON.stringify({
      product: input.product,
      assets: input.assets,
      generator: input.generator ?? "template",
      request: {
        format: "portrait",
        language: "zh",
        seconds_per_asset: 4,
        include_selling_points: true,
        ...(input.request ?? {}),
      },
    }),
  });
}
