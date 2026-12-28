export const CAPSULE_CONVERSATION_CHANNEL = "octop:capsule-conversation:v1" as const;

export type AspectRatio = "9:16" | "16:9";

export type ShotKind = "video" | "still";

/** Whether a conversation project produces an MP4 video or a set of still images. */
export type CreationMode = "video" | "image";

export type Shot = {
  id: string;
  seconds: number;
  description: string;
  /** Planner always emits this; legacy drafts without kind are normalized to still when < 6s. */
  kind?: ShotKind;
};

export type Draft = {
  revision: number;
  brief: string;
  aspectRatio: AspectRatio;
  shots: Shot[];
  /** Missing on legacy drafts — treat as "video". */
  mode?: CreationMode;
};

export type RequestV1 =
  | { op: "draft"; brief: string; aspectRatio: AspectRatio }
  | {
      op: "edit";
      draft: Draft;
      expectedRevision: number;
      sceneId: string;
      text: string;
    };

export type ReplyV1 =
  | { ok: true; simulation: true; draft: Draft }
  | {
      ok: false;
      code: "INVALID_INPUT" | "STALE_REVISION" | "SCENE_NOT_FOUND";
    };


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

export type CapsuleLibraryRequest = {
  request: RequestV1;
  productId: string;
  assetIds: string[];
};

export type LibraryReplyV1 =
  | { ok: true; simulation: true; draft: Draft; context: CapsuleLibraryContext }
  | {
      ok: false;
      code:
        | "INVALID_INPUT"
        | "AUTH_REQUIRED"
        | "PRODUCT_NOT_FOUND"
        | "ASSET_NOT_FOUND"
        | "ASSET_LIMIT_EXCEEDED"
        | "ASSET_NOT_OWNED"
        | "LIBRARY_UNAVAILABLE"
        | "STALE_REVISION"
        | "SCENE_NOT_FOUND";
    };
