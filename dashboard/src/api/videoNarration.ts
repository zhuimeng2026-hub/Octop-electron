/**
 * Re-narrating a confirmed storyboard, audio only.
 *
 * This is the MVP of "dialog edits the video": the user rewrites lines, the
 * server renders one clip per scene, and the desktop renderer re-attaches an
 * `audio.json` plan over the *same* script. The picture never regenerates, so a
 * re-narrated video can never differ from the frames the user approved.
 *
 * The desktop shell owns the last step (write the plan, re-render locally);
 * everything up to it is a plain HTTP call, which is why it lives here and not
 * behind the shell bridge.
 */

import { getApiUrl } from "./config";
import { getAuthToken, request } from "./request";

/** One line the narrator reads, in scene order. */
export interface NarrationLine {
  scene_id: string;
  line: string;
}

/** One rendered clip. `filename` is what the audio plan references. */
export interface NarrationClip {
  scene_id: string;
  filename: string;
  sha256: string;
  bytes: number;
}

/** The `audio.json` plan: scene-level audio only, no timing, no assets. */
export interface NarrationAudioPlan {
  scenes: Record<string, { audio: { src: string; volume: number } }>;
  narration?: { mode: string };
}

export interface NarrationResult {
  project_id: string;
  voice_id: string | null;
  lines: NarrationLine[];
  clips: NarrationClip[];
  audio_plan: NarrationAudioPlan;
  plan_digest: string;
  /** True when the provider produced no clip at all; the client keeps its voice. */
  degraded: boolean;
}

/**
 * Render the narration of a confirmed storyboard.
 *
 * The script is not sent: the confirmed draft on the server is the only source
 * of the lines, so the client cannot narrate text the draft never confirmed.
 */
export async function renderNarration(
  projectId: string,
  voiceId?: string | null,
): Promise<NarrationResult> {
  return request<NarrationResult>(
    `/product-library/projects/${projectId}/narration`,
    {
      method: "POST",
      body: JSON.stringify({ voice_id: voiceId ?? null }),
    },
  );
}

/**
 * URL of one rendered clip, for a plain `fetch`.
 *
 * The token rides in `access_token` because the clip is fetched outside
 * `request()` (the desktop shell and an `<audio>` probe both take a bare URL).
 */
export function narrationClipUrl(projectId: string, filename: string): string {
  const token = getAuthToken();
  const qs = token ? `?access_token=${encodeURIComponent(token)}` : "";
  return getApiUrl(
    `/product-library/projects/${encodeURIComponent(
      projectId,
    )}/narration/${encodeURIComponent(filename)}${qs}`,
  );
}

/**
 * Download every clip of a result into a name → bytes map.
 *
 * The desktop renderer writes them into the package's `assets/` directory, so
 * the map is keyed by the exact filename the audio plan references.
 */
export async function downloadNarrationClips(
  projectId: string,
  clips: NarrationClip[],
): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  for (const clip of clips) {
    const response = await fetch(narrationClipUrl(projectId, clip.filename));
    if (!response.ok) {
      throw new Error(`narration clip ${clip.filename}: ${response.status}`);
    }
    files.set(clip.filename, new Uint8Array(await response.arrayBuffer()));
  }
  return files;
}
