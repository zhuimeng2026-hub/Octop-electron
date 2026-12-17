import type {
  LocalRemakeEditChange,
  LocalRemakeEditPlan,
  LocalRemakeDraft,
} from "../../shared/ipc-contract";
import { extractJsonObject } from "./capsule-agent-llm";
import { namesEveryShot } from "./capsule-agent";

/**
 * Planning the wording changes a change card shows.
 *
 * A change card answers one question per shot: what does this say now, and
 * what would it say after the change. That is a different shape from the
 * studio's edit proposal — which describes *how* to regenerate a clip — so
 * this planner is its own thing rather than a variant of the studio one.
 */

/** What the model is told about the video. Only wording, never paths. */
export interface RemakeEditSummaryShot {
  id: number;
  /** The subtitle the shot carries now. */
  caption: string;
  /** The dialogue wording the shot carries now. */
  dialogue: string;
}

export interface RemakeEditPlanInput {
  /** What the user asked for, in their own words. */
  intent: string;
  /** The wording per shot, as it stands now. */
  shots: RemakeEditSummaryShot[];
}

/** The credentials the relay is reached with. */
export interface RemakeEditCredentials {
  baseUrl: string;
  apiKey: string;
  model: string;
}

const PLAN_TIMEOUT_MS = 120_000;
const MAX_CAPTION = 300;
const MAX_DIALOGUE = 1000;

/**
 * Describe the shots to the model.
 *
 * Only the wording and the shot numbers leave the machine. Paths, file
 * names and asset locations stay behind: the model has no use for them and
 * they are the user's files.
 */
export function buildEditSummaryPrompt(input: RemakeEditPlanInput): string {
  const lines = input.shots.map((shot) => {
    const parts = [`- shot ${shot.id}`];
    if (shot.caption.trim()) parts.push(`subtitle: ${shot.caption.trim()}`);
    if (shot.dialogue.trim()) parts.push(`dialogue: ${shot.dialogue.trim()}`);
    return parts.join(" | ");
  });
  return [
    "You rewrite the wording of a video's shots on request.",
    "",
    "Answer with one JSON object and nothing else, in this shape:",
    '{"changes":[{"shot_id":1,"caption_before":"...","caption_after":"...","dialogue_before":"...","dialogue_after":"...","rationale":"..."}]}',
    "",
    "Rules:",
    "- Only change the wording of the shots that the request touches.",
    "- Keep every field that the request does not touch exactly as it is.",
    "- caption_before and dialogue_before must repeat the current wording verbatim.",
    "- caption_after and dialogue_after are the rewritten wording.",
    "- Leave a field empty when that kind of wording is not part of the change.",
    "- The user's request may touch several shots at once; return all of them.",
    "",
    "The shots:",
    ...lines,
    "",
    `The user's request: ${input.intent}`,
  ].join("\n");
}

interface RawModelChanges {
  changes?: unknown;
}

/**
 * Turn the model's answer into a plan.
 *
 * The model's "before" values are ignored on purpose: the card shows what
 * the project actually holds now, so a model that misremembers the old
 * wording cannot make the card lie about it.
 */
export function normalizeModelChanges(
  parsed: unknown,
  input: RemakeEditPlanInput,
): LocalRemakeEditChange[] {
  const raw = parsed as RawModelChanges;
  const list = Array.isArray(raw?.changes) ? raw.changes : [];
  const byId = new Map(input.shots.map((shot) => [shot.id, shot]));
  const changes: LocalRemakeEditChange[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const shotId = Number(record.shot_id);
    const current = byId.get(shotId);
    if (!current) continue;
    const captionAfter = clampText(record.caption_after, MAX_CAPTION);
    const dialogueAfter = clampText(record.dialogue_after, MAX_DIALOGUE);
    if (!captionAfter && !dialogueAfter) continue;
    changes.push({
      shotId,
      captionBefore: current.caption,
      captionAfter: captionAfter || current.caption,
      dialogueBefore: current.dialogue,
      dialogueAfter: dialogueAfter || current.dialogue,
      rationale: clampText(record.rationale, 200),
    });
  }
  return changes;
}

function clampText(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, limit);
}

/**
 * Ask the model to plan the wording changes.
 *
 * Returns null when the model cannot be reached or its answer cannot be
 * used, so the caller can fall back to the rules.
 */
export async function planRemakeEditsWithModel(
  credentials: RemakeEditCredentials,
  input: RemakeEditPlanInput,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<LocalRemakeEditPlan | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = `${credentials.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  let content: string;
  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${credentials.apiKey}`,
      },
      body: JSON.stringify({
        model: credentials.model,
        messages: [
          { role: "system", content: "You answer with one JSON object and nothing else." },
          { role: "user", content: buildEditSummaryPrompt(input) },
        ],
        temperature: 0.2,
        max_tokens: 2048,
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? PLAN_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const raw = body.choices?.[0]?.message?.content;
    content = typeof raw === "string" ? raw : "";
    if (!content.trim()) return null;
  } catch {
    return null;
  }
  const parsed = extractJsonObject(content);
  if (!parsed) return null;
  const changes = normalizeModelChanges(parsed, input);
  if (!changes.length) return null;
  return { ok: true, changes, issues: [], source: "model" };
}

/**
 * The rules fallback.
 *
 * It cannot rewrite prose, but it can find the shots the request talks about
 * and clear their wording, which is enough to keep the feature working on a
 * machine with no active model.
 */
export function planRemakeEditsWithRules(input: RemakeEditPlanInput): LocalRemakeEditPlan {
  const targets = matchShots(input.intent, input.shots);
  if (!targets.length) {
    return {
      ok: false,
      changes: [],
      issues: [
        "没能从这句话里看出要改哪几个镜头。说「第 N 个镜头」「每个字幕」，或直接引用镜头里的原句。",
      ],
      source: "rules",
    };
  }
  const changes = targets.map((shot) => ({
    shotId: shot.id,
    captionBefore: shot.caption,
    captionAfter: "",
    dialogueBefore: shot.dialogue,
    dialogueAfter: "",
    rationale: "本地规则匹配到的镜头。",
  }));
  return { ok: true, changes, issues: [], source: "rules" };
}

/**
 * Which shots the request is about.
 *
 * "第一个镜头" and "the third shot" both name a position, so the ordinal
 * words are read as numbers rather than looked for in the wording.
 */
export function matchShots(
  intent: string,
  shots: RemakeEditSummaryShot[],
): RemakeEditSummaryShot[] {
  // "每个字幕都加上…" means every shot, not one of them.
  if (namesEveryShot(intent)) return shots.slice();
  const ordinals: Array<[RegExp, number]> = [
    [/第\s*([一二三四五六七八九十两\d]+)\s*(?:个|条|段)?\s*(?:镜头|分镜|片段)/, 0],
    [/(?:shot|scene)\s*#?\s*(\d+)/i, 0],
  ];
  const chineseNumbers: Record<string, number> = {
    一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
  };
  const matched: RemakeEditSummaryShot[] = [];
  for (const [pattern] of ordinals) {
    const found = pattern.exec(intent);
    if (!found) continue;
    const token = found[1] ?? "";
    const index = /^\d+$/.test(token)
      ? Number(token)
      : chineseNumbers[token] ?? 0;
    const shot = shots[index - 1];
    if (shot) matched.push(shot);
  }
  if (matched.length) return matched;
  // No ordinal: fall back to the shots whose wording the request quotes.
  const quoted = shots.filter(
    (shot) =>
      (shot.caption.trim() && intent.includes(shot.caption.trim())) ||
      (shot.dialogue.trim() && intent.includes(shot.dialogue.trim())),
  );
  return quoted;
}

/** The wording a change card compares, taken from the draft as it stands. */
export function summaryFromDraft(draft: LocalRemakeDraft): RemakeEditSummaryShot[] {
  return draft.shots.map((shot) => ({
    id: shot.id,
    caption: shot.caption,
    dialogue: shot.dialogue,
  }));
}
