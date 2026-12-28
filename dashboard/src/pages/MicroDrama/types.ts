import type {
  DramaAspectRatio,
  DramaCharacter,
  DramaKind,
  DramaPackaging,
  DramaProject,
  DramaReviewStage,
} from "../../utils/desktopBridge";

export const P1_ITEM_KEYS = [
  "subtitle_font",
  "music_license",
  "live_ratio",
  "trailer_count",
  "cover_count",
  "watermark_intro_outro",
  "asset_usage",
  "delivery_format",
] as const;

export type DramaP1Key = (typeof P1_ITEM_KEYS)[number];

export interface DramaP1Item {
  key: DramaP1Key;
  value: string;
  confirmed_by: string;
  not_applicable: boolean;
}

export type DramaProductionMode = "undetermined" | "ai" | "live_action_mix";

/** P0/P1 specification template saved locally by A1. */
export interface DramaSpecTemplate {
  content_mode: DramaKind;
  aspect_ratio: DramaAspectRatio;
  width: number;
  height: number;
  fps: number;
  duration_sec: number;
  shot_count: number;
  language: string;
  delivery_bitrate_kbps: number;
  currency: string;
  quote_per_episode: number | null;
  quote_per_minute: number | null;
  over_round_fee: number | null;
  settlement_note: string;
  production_mode: DramaProductionMode;
  review_round_limit: number;
  signers: Record<DramaReviewStage, string>;
  p1_items: DramaP1Item[];
}

export interface DramaSeries {
  series_id: string;
  project_id: string;
  title: string;
  characters: DramaCharacter[];
  packaging: DramaPackaging;
}

export interface DramaWorkspace {
  projects: DramaProject[];
  activeKey: string | null;
  template: DramaSpecTemplate;
  series: DramaSeries[];
}

export function projectKey(
  project: Pick<DramaProject, "project_id" | "episode_id">,
): string {
  return `${project.project_id}::${project.episode_id}`;
}

export function findProject(
  projects: DramaProject[],
  key: string | null,
): DramaProject | null {
  if (!key) return null;
  return projects.find((project) => projectKey(project) === key) ?? null;
}
