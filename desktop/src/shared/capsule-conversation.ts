export const CAPSULE_CONVERSATION_CHANNEL = "octop:capsule-conversation:v1" as const;

export type AspectRatio = "9:16" | "16:9";

export type Shot = {
  id: string;
  seconds: number;
  description: string;
};

export type Draft = {
  revision: number;
  brief: string;
  aspectRatio: AspectRatio;
  shots: Shot[];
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
