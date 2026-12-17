/**
 * The relay-backed edit planner.
 *
 * The studio can execute an edit, but it cannot decide *which* edit a user
 * means by "把第三个镜头的角色变形修一下" — that sentence is a natural-language
 * intent, and turning it into a concrete shot plus a concrete prompt is what
 * an agent does.
 *
 * The planner therefore runs on the Octop side: the shell already holds the
 * server's model credentials (it injects them into the studio as `CREW_*`
 * and into rea-video as `REA_VLM_*`), so it calls the same relay with the
 * same model and the same credentials the studio would have used. The studio
 * is left with what it is good at: executing the edit.
 *
 * The rule-based planner in `capsule-agent.ts` stays the fallback. A machine
 * with no active model, a gateway that answers with prose, or a reply that
 * names a shot that does not exist must not leave the user without a plan —
 * they get the rules instead, and the UI says which one produced it.
 */

import {
  editCapability,
  estimateCost,
  matchShot,
  type CapsuleAgentPlanResult,
  type CapsuleEditProposal,
  type CapsuleSnapshot,
} from "./capsule-agent";

/** The coordinates of the model that writes the plan. */
export interface CapsuleLlmCredentials {
  /** OpenAI-compatible base URL, without a trailing slash. */
  baseUrl: string;
  /** The token for that endpoint. */
  apiKey: string;
  /** The model id to request. */
  model: string;
}

/** What the planner needs to know about the workspace being edited. */
export interface CapsuleLlmPlanInput {
  /** What the user asked for, in their own words. */
  intent: string;
  /** The workspace the studio reported. */
  snapshot: CapsuleSnapshot;
  /** The shot the user had already picked, when they picked one. */
  selectedShotId?: string;
}

/** How the planner reaches the model. */
export interface CapsuleLlmPlanOptions {
  /** The HTTP client to use; the real one by default. */
  fetchImpl?: typeof fetch;
  /** How long the model may take. */
  timeoutMs?: number;
}

/**
 * How long the model may take.
 *
 * The studio's own planner gets an hour for a whole production run. A single
 * edit proposal is a much smaller job, but the relay is a shared endpoint and
 * a thinking model may reason for a while before it answers, so the budget is
 * generous rather than tight.
 */
const PLAN_TIMEOUT_MS = 120_000;

/** The kinds of edit the studio can execute. */
const EDIT_KINDS = ["image_region", "video", "voice", "voice_captions"] as const;

/** How a plan says which planner produced it. */
export type CapsulePlanSource = "model" | "rules";

/** The shape the model is asked to answer with. */
interface RawModelPlan {
  kind?: string;
  shot_id?: string;
  prompt?: string;
  rect?: { x?: number; y?: number; width?: number; height?: number };
  voice_id?: string;
  language?: string;
  dialogue?: Record<string, string> | Array<{ id?: string; text?: string }>;
  rationale?: string;
  scope?: string;
}

const timecode = (ms: number): string => {
  const seconds = Math.floor(ms / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
};

/**
 * Pull one JSON object out of a reply.
 *
 * Models answer with prose around the JSON even when told not to, and a
 * gateway may wrap it in a code fence. Braces are matched rather than cut, so
 * a `}` inside a string does not end the object early.
 */
export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced?.[1] ?? trimmed;
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{") {
      if (depth === 0) start = index;
      depth += 1;
      continue;
    }
    if (char === "}") {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        try {
          return JSON.parse(body.slice(start, index + 1));
        } catch {
          return null;
        }
      }
      if (depth < 0) return null;
    }
  }
  return null;
}

/**
 * Describe the workspace to the model.
 *
 * Only what the model needs to choose an edit is included: the shots with
 * their timecodes and labels, the text of each shot, and the voices that are
 * actually installed. The studio's asset paths are not sent — the model has
 * no use for them, and they are the user's files.
 */
export function buildPlanPrompt(input: CapsuleLlmPlanInput): string {
  const { snapshot, intent, selectedShotId } = input;
  const shots = snapshot.shots ?? [];
  const dialogueByShot = new Map(
    (snapshot.dialogue ?? []).map((line) => [line.id, line.text] as const),
  );
  const captionsByShot = new Map(
    (snapshot.captions ?? []).map((line) => [line.id, line.text] as const),
  );
  const lines: string[] = [];
  for (const shot of shots) {
    const label = shot.label ? `${shot.label} ` : "";
    lines.push(
      `- ${shot.id}: ${label}${timecode(shot.start_ms)}-${timecode(shot.end_ms)}`,
    );
    const dialogue = dialogueByShot.get(shot.id);
    if (dialogue) lines.push(`    narration: ${dialogue}`);
    const caption = captionsByShot.get(shot.id);
    if (caption && caption !== dialogue) lines.push(`    subtitle: ${caption}`);
  }
  const voices = (snapshot.voices ?? [])
    .map((voice) => `- ${voice.id} (${voice.language})`)
    .join("\n");
  const candidates = (snapshot.candidates ?? [])
    .map(
      (candidate) =>
        `- ${candidate.id} (${candidate.kind}${candidate.shot_id ? `, shot ${candidate.shot_id}` : ""})`,
    )
    .join("\n");
  const capabilities = Object.entries(snapshot.capabilities ?? {})
    .map(([kind, capability]) =>
      capability.enabled
        ? `- ${kind}: available`
        : `- ${kind}: unavailable (${capability.reason || "not reported"})`,
    )
    .join("\n");
  const selected = selectedShotId
    ? `\nThe user has already chosen the shot ${selectedShotId}. Target that shot.`
    : "";
  return [
    "You plan edits to an existing video workspace.",
    "",
    "Shots:",
    lines.join("\n") || "(none)",
    "",
    "Installed voices:",
    voices || "(none)",
    "",
    "Capabilities of this workspace:",
    capabilities || "(not reported — assume every kind is available)",
    "",
    "Candidates already confirmed in this workspace:",
    candidates || "(none)",
    selected,
    "",
    "Choose exactly one edit and describe it:",
    'kind "image_region": repaint part of a shot image. Needs shot_id, prompt, rect {x,y,width,height} in 0..1.',
    'kind "video": regenerate a shot video. Needs shot_id, prompt and mode ("image" or "text").',
    'kind "voice": re-record the narration. Needs voice_id, language ("zh" or "en") and dialogue {shot_id: new text}.',
    'kind "voice_captions": re-record the narration and re-burn the subtitles. Needs the same fields as voice.',
    "",
    "Never propose a kind the workspace cannot run: if the request needs one that is switched off, propose what is available and say what is missing in the rationale.",
    "A candidate that is already confirmed is done: do not propose it again, and do not propose an edit that contradicts it.",
    "",
    `The user's request: ${intent}`,
    "",
    "Answer with one JSON object and nothing else:",
    '{"kind":"...","shot_id":"...","prompt":"...","rect":{"x":0,"y":0,"width":1,"height":1},',
    '"voice_id":"...","language":"zh","dialogue":{"shot_id":"text"},"rationale":"one sentence"}',
  ].join("\n");
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * A rectangle inside the frame.
 *
 * The studio rejects a rectangle that leaves the frame or has no area, so a
 * rectangle that would fail is replaced by the whole frame instead. The user
 * can still drag it in the editor afterwards.
 */
function normalizeRect(value: unknown): { x: number; y: number; width: number; height: number } {
  const rect = asRecord(value);
  const numbers = ["x", "y", "width", "height"].map((key) => rect[key]);
  if (!numbers.every((entry) => typeof entry === "number" && Number.isFinite(entry))) {
    return { x: 0, y: 0, width: 1, height: 1 };
  }
  const candidate = {
    x: rect.x as number,
    y: rect.y as number,
    width: rect.width as number,
    height: rect.height as number,
  };
  const inside =
    candidate.x >= 0 &&
    candidate.y >= 0 &&
    candidate.width > 0 &&
    candidate.height > 0 &&
    candidate.x + candidate.width <= 1 + 1e-9 &&
    candidate.y + candidate.height <= 1 + 1e-9;
  return inside ? candidate : { x: 0, y: 0, width: 1, height: 1 };
}

/**
 * Turn the model's reply into a proposal the studio can execute.
 *
 * Everything the studio will check later is checked here first, so a bad
 * reply becomes a readable message instead of an opaque failure inside the
 * studio. Returns null when the reply names something the workspace does not
 * have — the caller then asks the rules instead.
 */
export function normalizeModelPlan(
  raw: unknown,
  snapshot: CapsuleSnapshot,
): {
  proposal?: CapsuleEditProposal;
  ambiguous?: boolean;
  /** The workspace cannot run the kind the model asked for. */
  capabilityMissing?: { kind: string; reason: string };
} {
  const plan = asRecord(raw);
  const kind = asText(plan.kind);
  if (!kind || !(EDIT_KINDS as readonly string[]).includes(kind)) return {};
  const editKind = kind as CapsuleEditProposal["kind"];
  if (asText(plan.scope) === "workspace") {
    return {
      proposal: {
        kind: "image_region",
        scope: "workspace",
        route: /节奏|剪辑|顺序|故事板/.test(asText(plan.rationale))
          ? "plan_capsule"
          : "produce_video",
        paid: false,
        rationale: asText(plan.rationale) || "整体级意图不生成片段 edit。",
      },
    };
  }

  const shots = snapshot.shots ?? [];
  const shotId = asText(plan.shot_id);
  const shot = shots.find((entry) => entry.id === shotId);
  // The studio reports what this workspace can do. A kind that is switched
  // off cannot be executed, so the plan names the missing capability instead
  // of proposing an edit that fails inside the studio.
  const capability = editCapability(snapshot, editKind);
  if (!capability.enabled) {
    return {
      capabilityMissing: {
        kind: editKind,
        reason: capability.reason || "该能力当前不可用",
      },
    };
  }
  const rationale = asText(plan.rationale);
  const prompt = asText(plan.prompt);

  if (editKind === "image_region" || editKind === "video") {
    if (!shot) return { ambiguous: true };
    if (!prompt) return {};
    const proposal: CapsuleEditProposal = {
      kind: editKind,
      shot_id: shot.id,
      shot_label: `${shot.label ?? shot.id} · ${timecode(shot.start_ms)}-${timecode(shot.end_ms)}`,
      prompt,
      paid: false,
      rationale: rationale || "由模型规划的修改。",
    };
    if (editKind === "image_region") {
      proposal.rect = normalizeRect(plan.rect);
    } else {
      const mode = asText(plan.mode);
      proposal.mode = mode === "image" ? "image" : "text";
    }
    return { proposal: estimateCost(proposal, snapshot) };
  }

  const voiceId = asText(plan.voice_id);
  const language = asText(plan.language) === "en" ? "en" : "zh";
  const voices = snapshot.voices ?? [];
  const voice = voices.find(
    (entry) => entry.id === voiceId && entry.language === language,
  );
  if (!voice) return {};
  const dialogue: Record<string, string> = {};
  const rawDialogue = plan.dialogue;
  if (Array.isArray(rawDialogue)) {
    for (const entry of rawDialogue) {
      const line = asRecord(entry);
      const id = asText(line.id);
      if (id) dialogue[id] = asText(line.text);
    }
  } else {
    for (const [id, text] of Object.entries(asRecord(rawDialogue))) {
      dialogue[id] = asText(text);
    }
  }
  if (!Object.keys(dialogue).length) {
    const original = (snapshot.dialogue ?? []).find((line) => line.id === shotId);
    if (original) dialogue[original.id] = original.text;
  }
  if (!Object.keys(dialogue).length) return {};
  const proposal: CapsuleEditProposal = {
    kind: editKind,
    voice_id: voice.id,
    language,
    dialogue,
    burned_in: editKind === "voice_captions" ? true : undefined,
    paid: false,
    rationale: rationale || "由模型规划的配音修改。",
  };
  return { proposal: estimateCost(proposal, snapshot) };
}

/**
 * Ask the model to plan an edit.
 *
 * Returns null when the model cannot be reached or its answer cannot be
 * used. The caller falls back to the rule-based planner in that case, so a
 * missing model degrades the plan instead of removing the feature.
 */
export async function planCapsuleEditWithModel(
  credentials: CapsuleLlmCredentials,
  input: CapsuleLlmPlanInput,
  options: CapsuleLlmPlanOptions = {},
): Promise<CapsuleAgentPlanResult | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? PLAN_TIMEOUT_MS;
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
          { role: "user", content: buildPlanPrompt(input) },
        ],
        temperature: 0.2,
        max_tokens: 2048,
      }),
      signal: AbortSignal.timeout(timeoutMs),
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
  const normalized = normalizeModelPlan(parsed, input.snapshot);
  if (normalized.proposal) {
    return {
      ok: true,
      status: "ready",
      data: {
        revision: input.snapshot.revision ?? "",
        proposal: normalized.proposal,
        source: "model" as const,
      },
      issues: [],
    };
  }
  if (normalized.capabilityMissing) {
    // The workspace cannot run what the model asked for. Saying so beats a
    // plan the studio would refuse.
    return {
      ok: false,
      status: "capability_missing",
      data: { revision: input.snapshot.revision ?? "" },
      issues: [
        `这个工作区做不了「${normalized.capabilityMissing.kind}」：${normalized.capabilityMissing.reason}`,
      ],
    };
  }
  if (normalized.ambiguous) {
    // The model saw the request but could not settle on one shot. The rules
    // know how to ask the user which one it meant, and they carry the same
    // candidates the studio would accept.
    const matched = matchShot(
      input.intent,
      input.snapshot.shots ?? [],
      input.selectedShotId,
      input.snapshot,
    );
    if (!matched.shot && matched.candidates) {
      return {
        ok: false,
        status: "needs_disambiguation",
        data: {
          revision: input.snapshot.revision ?? "",
          candidates: matched.candidates,
          source: "model" as const,
        },
        issues: ["没听清是哪个镜头，请点选后再重试。"],
      };
    }
  }
  return null;
}