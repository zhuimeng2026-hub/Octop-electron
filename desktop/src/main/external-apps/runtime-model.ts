/**
 * Tool model planning for local video tools.
 *
 * The shell never reads or injects an upstream provider credential. It asks
 * the server for the app-scoped model configuration (`GET /api/llm/config`,
 * reached through the OCTOP-APP-1 billing service) and maps only the model id
 * and output cap onto a task-scoped loopback adaptor. The legacy
 * `/api/providers/runtime-model` endpoint and its `api_key` field are gone.
 */

import { OCTOP_APP_ID, type LlmConfig } from "../../shared/billing-contract";

/** This shell's fixed OCTOP-APP-1 application identity. */
export const ELECTRON_APP_ID = OCTOP_APP_ID;

/** Which local tool is about to be started. */
export type ToolModelPurpose = "capsule" | "rea-video";

/** The model coordinates handed to the loopback adaptor for one tool entry. */
export interface ToolModelPlan {
  purpose: ToolModelPurpose;
  model: string;
  /** Output token limit the server allows for this application, if any. */
  maxTokens: number | null;
}

/** Whether an entry is the video studio (Capsule Cinema). */
export function isCapsuleCinemaEntry(entry: {
  name: string;
  path: string;
}): boolean {
  return (
    entry.path.toLowerCase().includes("capsule-cinema") ||
    entry.name.toLowerCase().includes("capsule") ||
    entry.name.includes("胶囊")
  );
}

/** Whether an entry is the video decomposition tool (rea-video). */
export function isReaVideoEntry(entry: {
  id?: string;
  name: string;
  path: string;
}): boolean {
  if (entry.id === "managed-rea-video" || entry.id === "rea-video") return true;
  return (
    entry.name.toLowerCase().includes("rea-video") ||
    entry.path.toLowerCase().includes("rea-video")
  );
}

/** True when the app-selected model accepts image input. */
export function supportsImageInput(config: LlmConfig): boolean {
  if (config.inputModalities.some((item) => item.trim().toLowerCase() === "image")) {
    return true;
  }
  return config.visionModels.includes(config.model);
}

/**
 * Decide the model a tool entry may use.
 *
 * Capsule Cinema plans from text; rea-video sends reference images, so it needs
 * a vision-capable model. When the config does not satisfy the purpose the tool
 * stays disabled instead of falling back to any other endpoint.
 */
export function planToolModel(
  purpose: ToolModelPurpose,
  config: LlmConfig | null | undefined,
): ToolModelPlan | null {
  if (!config) return null;
  if (config.appId !== OCTOP_APP_ID || config.protocol !== "openai") return null;
  const model = config.model.trim();
  if (!model) return null;
  if (purpose === "rea-video" && !supportsImageInput(config)) return null;
  return { purpose, model, maxTokens: config.maxTokens };
}
