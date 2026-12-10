/**
 * The multi-shot change card for the studio's edit panel.
 *
 * The studio's single-shot proposal answers one question: which edit should
 * the studio run? A change card answers a different one, per shot: what does
 * this shot carry now, and what would it carry after the change. The user
 * confirms each card before anything runs, so a card is a proposal, never an
 * action.
 *
 * The data boundary is the studio's: the request body carries a shot summary
 * — ids, labels and the wording each shot carries — and never a path, an
 * asset or a file name. The wording has to travel, because a rewrite is only
 * possible when the model can read what it rewrites.
 *
 * "Before" always comes from the snapshot. A model that misremembers the old
 * wording cannot make the card lie about it.
 */

import { extractJsonObject, type CapsuleLlmCredentials } from "./capsule-agent-llm";
import {
  defaultVoice,
  detectLanguage,
  isFreeVoice,
  namesEveryShot,
} from "./capsule-agent";
import type { CapsuleSnapshot } from "./capsule-agent";

/** One shot, with the wording it carries. */
export interface CapsuleChangeShot {
  /** The shot id, aligned with `snapshot.shots[].id`. */
  id: string;
  /** The shot's label; empty when the studio named it nothing. */
  label: string;
  /** The subtitle text the shot carries now. */
  caption: string;
  /** The dialogue text the shot carries now. */
  dialogue: string;
  /**
   * What the shot shows, when the studio says so.
   *
   * A request that picks shots by what is in the picture can only be judged
   * when something says what is in the picture. The studio's current shape
   * carries no such description, so this is usually empty.
   */
  visual?: string;
}

/** The field of a shot a change touches. */
export type CapsuleChangeFieldName = "caption" | "dialogue" | "image_prompt" | "video";

/** One field's before / after pair. */
export interface CapsuleChangeField {
  field: CapsuleChangeFieldName;
  /** What the shot carries now. Always taken from the shot, never from the model. */
  before: string;
  /** What the change would write. */
  after: string;
}

/** One shot's proposed change. */
export interface CapsuleChangeCard {
  shotId: string;
  shotLabel: string;
  /** The fields this shot's change touches. */
  changes: CapsuleChangeField[];
  /** Why the agent proposes this change. */
  rationale: string;
  /**
   * The voice that would speak the new wording.
   *
   * The studio refuses an edit that names no voice, so the card carries the
   * one the edit would run with. Empty when the workspace has no voice for
   * the wording's language: the user then picks one in the edit form.
   */
  voiceId?: string;
  /** The language of the new wording. */
  language?: "en" | "zh";
  /**
   * Whether adopting this card may spend money.
   *
   * Adopting is the step that spends, so the user has to see it before.
   */
  paid?: boolean;
  /** Which provider would be called. */
  provider?: string;
}

/** The result of planning change cards. */
export interface CapsuleChangeCardsResult {
  /** Whether the plan can be adopted as it stands. */
  ok: boolean;
  /** Why the plan cannot be adopted, when it cannot. */
  status?: "ready" | "no_shot" | "capability_missing";
  /** The planned cards, one per shot. */
  cards: CapsuleChangeCard[];
  /** Why the plan is not usable, when it is not. */
  issues: string[];
  /** Whether the plan came from the model or from the local fallback rules. */
  source: "model" | "rules";
}

/** What the planner needs to know about the workspace being edited. */
export interface CapsuleChangeCardsInput {
  /** What the user asked for, in their own words. */
  intent: string;
  /** The shots of the workspace, with the wording they carry. */
  shots: CapsuleChangeShot[];
  /** The voices the workspace can speak with. */
  voices?: { id: string; language: string }[];
  /** What the workspace can do, as the studio reports it. */
  capabilities?: Record<string, { enabled: boolean; reason?: string }>;
  /** The candidates this workspace has already confirmed. */
  candidates?: { id: string; kind: string; shot_id?: string; state?: string }[];
}

const MAX_CAPTION = 300;
const MAX_DIALOGUE = 1000;
const MAX_IMAGE_PROMPT = 1000;
const MAX_VIDEO = 1000;
const MAX_RATIONALE = 200;
const PLAN_TIMEOUT_MS = 120_000;

const LIMITS: Record<CapsuleChangeFieldName, number> = {
  caption: MAX_CAPTION,
  dialogue: MAX_DIALOGUE,
  image_prompt: MAX_IMAGE_PROMPT,
  video: MAX_VIDEO,
};

/**
 * Why the model could not plan the cards.
 *
 * A machine with no active model and a model that answered with something
 * unusable are different problems, and the user has to hear which one it is.
 */
export type CapsuleChangeCardsModelFailure =
  | "no_credentials"
  | "unreachable"
  | "bad_response"
  | "unreadable_answer"
  | "no_cards";

/** What the user reads about a failure of the model path. */
const MODEL_FAILURE_TEXT: Record<CapsuleChangeCardsModelFailure, string> = {
  no_credentials: "本机拿不到模型凭据（未配置模型，或当前账号没有读取模型供应商的权限）",
  unreachable: "模型服务连不上",
  bad_response: "模型服务返回了错误",
  unreadable_answer: "模型没有返回可用的 JSON",
  no_cards: "模型没能定位到要改的镜头",
};

/** The sentence the user reads about a failure of the model path. */
export function describeModelFailure(reason: CapsuleChangeCardsModelFailure): string {
  return MODEL_FAILURE_TEXT[reason];
}

const clampText = (value: unknown, limit: number): string =>
  typeof value === "string" ? value.trim().slice(0, limit) : "";

/**
 * The shots of a workspace, with the wording they carry.
 *
 * The wording is joined by line: a shot may carry several dialogue or
 * subtitle lines, and the card shows the whole wording rather than the last
 * line only.
 */
export function changeShotsFromSnapshot(snapshot: CapsuleSnapshot): CapsuleChangeShot[] {
  const join = (lines: { id: string; text: string }[], id: string): string =>
    lines
      .filter((line) => line.id === id)
      .map((line) => line.text)
      .join("\n");
  return (snapshot.shots ?? []).map((shot) => ({
    id: shot.id,
    label: shot.label ?? "",
    caption: join(snapshot.captions ?? [], shot.id),
    dialogue: join(snapshot.dialogue ?? [], shot.id),
    // What the studio says the shot shows, when it says anything: a request
    // that picks shots by what is in the picture can only be judged from it.
    visual: visualDescription(shot.image_prompt),
  }));
}

/**
 * Describe the shots to the model.
 *
 * Only the wording and the shot numbers leave the machine. Paths, file names
 * and asset locations stay behind: the model has no use for them and they
 * are the user's files.
 */
export function buildChangeCardsPrompt(input: CapsuleChangeCardsInput): string {
  const lines = input.shots.map(
    (shot) =>
      `- ${shot.id}: ${shot.label || "(no label)"}${shot.caption ? ` | caption: ${shot.caption}` : ""}${shot.dialogue ? ` | dialogue: ${shot.dialogue}` : ""}${shot.visual ? ` | shows: ${shot.visual}` : ""}`,
  );
  const capabilities = Object.entries(input.capabilities ?? {})
    .map(([kind, capability]) =>
      capability.enabled
        ? `- ${kind}: available`
        : `- ${kind}: unavailable (${capability.reason || "not reported"})`,
    )
    .join("\n");
  const voices = (input.voices ?? [])
    .map((voice) => `- ${voice.id} (${voice.language})`)
    .join("\n");
  const candidates = (input.candidates ?? [])
    .map(
      (candidate) =>
        `- ${candidate.id} (${candidate.kind}${candidate.shot_id ? `, shot ${candidate.shot_id}` : ""})`,
    )
    .join("\n");
  return [
    "You plan edits to a video workspace.",
    "",
    "Shots:",
    ...(lines.length ? lines : ["(none)"]),
    "",
    "Candidates already confirmed in this workspace:",
    candidates || "(none)",
    "",
    "Capabilities of this workspace:",
    capabilities || "(not reported — assume every kind is available)",
    "",
    "Installed voices:",
    voices || "(none)",
    "",
    "The user's request:",
    input.intent,
    "",
    "Answer with one JSON object and nothing else:",
    '{"cards":[{"shot_id":"shot_001","caption_after":"...","dialogue_after":"...","image_prompt_after":"...","video_after":"...","rationale":"..."}],"note":"one sentence, only when you cannot plan"}',
    "",
    "Rules:",
    "- Return one card per shot the request touches; the request may touch several shots at once.",
    "- Only change the shots the request touches.",
    "- Leave a field empty when the request does not change that field.",
    "- caption_after is the new subtitle text, dialogue_after the new spoken text.",
    "- image_prompt_after describes the picture the shot should show.",
    "- video_after describes the motion the shot should have; it regenerates the clip from the shot's own still.",
    "- Never propose a change the workspace cannot run: if the request needs a capability that is switched off, propose what is available and say what is missing in the rationale.",
    "- A candidate that is already confirmed is done: do not propose it again.",
    "- Never repeat the current wording; only the new wording belongs in the _after fields.",
    "- You can judge a shot only by what its line carries: the label, the subtitle, the dialogue and the 'shows' note when there is one.",
    "- If the request picks shots by what is in the picture and no line says what is in the picture, do not guess: answer with no cards and put the reason in note.",
  ].join("\n");
}

/**
 * Turn the model's answer into cards.
 *
 * The model's own "before" values are ignored on purpose: the card shows what
 * the project actually holds now, so a model that misremembers the old
 * wording cannot make the card lie about it. A card naming a shot the
 * workspace does not have is dropped, and so is a card that changes nothing.
 */
export function normalizeChangeCards(
  raw: unknown,
  shots: CapsuleChangeShot[],
  voices?: { id: string; language: string }[],
): CapsuleChangeCard[] {
  const parsed = raw as { cards?: unknown };
  const list = Array.isArray(parsed?.cards) ? parsed.cards : [];
  const byId = new Map(shots.map((shot) => [shot.id, shot]));
  const cards: CapsuleChangeCard[] = [];
  const index = new Map<string, number>();
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const shotId = clampText(record.shot_id, 200);
    const shot = byId.get(shotId);
    if (!shot) continue;
    const changes: CapsuleChangeField[] = [];
    const captionAfter = clampText(record.caption_after, MAX_CAPTION);
    if (captionAfter) changes.push({ field: "caption", before: shot.caption, after: captionAfter });
    const dialogueAfter = clampText(record.dialogue_after, MAX_DIALOGUE);
    if (dialogueAfter) changes.push({ field: "dialogue", before: shot.dialogue, after: dialogueAfter });
    // The studio re-records the line and re-burns the subtitle from one
    // proofread text, so there is only one wording to write. The card may not
    // promise a subtitle the edit cannot write: the subtitle is the line.
    const dialogueChange = changes.find((change) => change.field === "dialogue");
    const captionChange = changes.find((change) => change.field === "caption");
    if (dialogueChange && captionChange) captionChange.after = dialogueChange.after;
    const promptAfter = clampText(record.image_prompt_after, MAX_IMAGE_PROMPT);
    if (promptAfter) {
      // The studio keeps the frame, not the prompt that produced it, so there
      // is no earlier wording to compare the picture against.
      changes.push({ field: "image_prompt", before: "", after: promptAfter });
    }
    const videoAfter = clampText(record.video_after, MAX_VIDEO);
    if (videoAfter) {
      // The clip is regenerated from the shot's own still, so there is no
      // earlier wording to compare the motion against either.
      changes.push({ field: "video", before: "", after: videoAfter });
    }
    if (!changes.length) continue;
    const rationale = clampText(record.rationale, MAX_RATIONALE);
    const existing = index.get(shotId);
    if (existing !== undefined) {
      // One card per shot: a model that split a shot across two entries has
      // still described one shot.
      const card = cards[existing];
      if (card) {
        for (const change of changes) {
          if (!card.changes.some((item) => item.field === change.field)) card.changes.push(change);
        }
        if (!card.rationale) card.rationale = rationale;
        Object.assign(card, cardVoice(card, voices));
        Object.assign(card, cardCost(card));
      }
      continue;
    }
    index.set(shotId, cards.length);
    const card: CapsuleChangeCard = {
      shotId,
      shotLabel: shot.label || shotId,
      changes,
      rationale,
    };
    cards.push({ ...card, ...cardVoice(card, voices), ...cardCost(card) });
  }
  return cards;
}

/**
 * The changes the studio cannot run.
 *
 * A card may propose more than this workspace can execute: one with the
 * picture capability switched off cannot repaint a shot, and one without a
 * voice for the wording's language cannot re-record a line. Those changes are
 * dropped and named, so the user is told what is missing instead of pressing
 * a button that fails inside the studio.
 */
export function executableCards(
  cards: CapsuleChangeCard[],
  capabilities: Record<string, { enabled: boolean; reason?: string }> | undefined,
  voices: { id: string; language: string }[] | undefined,
): { cards: CapsuleChangeCard[]; issues: string[] } {
  const issues: string[] = [];
  const note = (message: string) => {
    if (!issues.includes(message)) issues.push(message);
  };
  const kept = cards.flatMap((card) => {
    const changes: CapsuleChangeField[] = [];
    for (const change of card.changes) {
      const needed =
        change.field === "image_prompt"
          ? "image_region"
          : change.field === "video"
          ? "video"
          : "voice_captions";
      const capability = capabilities?.[needed];
      if (capability && !capability.enabled) {
        note(
          `这个工作区做不了「${needed}」：${capability.reason || "该能力当前不可用"}`,
        );
        continue;
      }
      if (needed === "voice_captions") {
        const wording = change.after.trim();
        if (wording) {
          const language = detectLanguage(wording);
          if (!(voices ?? []).some((voice) => voice.language === language)) {
            note(
              `这个工作区没有能读${language === "zh" ? "中文" : "英文"}的音色，配音改动无法执行`,
            );
            continue;
          }
        }
      }
      changes.push(change);
    }
    if (!changes.length) return [];
    return [{ ...card, changes }];
  });
  return { cards: kept, issues };
}

/**
 * What a card would cost.
 *
 * A picture change calls the studio's image provider, a motion change its
 * video provider, and a wording change is free while the voice is a free
 * system voice. The user sees this before adopting, because adopting is the
 * step that spends.
 */
function cardCost(card: CapsuleChangeCard): { paid: boolean; provider?: string } {
  if (card.changes.some((change) => change.field === "image_prompt")) {
    return { paid: true, provider: "seedream" };
  }
  if (card.changes.some((change) => change.field === "video")) {
    return { paid: true, provider: "seedance" };
  }
  const voiceId = card.voiceId ?? "";
  if (voiceId && !isFreeVoice(voiceId)) {
    return { paid: true, provider: "system" };
  }
  return { paid: false };
}

/**
 * The voice and the language a card would run with.
 *
 * The studio re-records the line and re-burns the subtitle from one proofread
 * text, so a card that changes the wording writes one text, and that text is
 * what the voice has to speak: a Chinese line needs a Chinese voice. An edit
 * without a voice cannot be previewed at all, so the card carries the voice
 * rather than leaving the user to guess.
 */
function cardVoice(
  card: CapsuleChangeCard,
  voices: { id: string; language: string }[] | undefined,
): { voiceId?: string; language?: "en" | "zh" } {
  const dialogue = card.changes.find((change) => change.field === "dialogue");
  const caption = card.changes.find((change) => change.field === "caption");
  const wording = dialogue?.after ?? caption?.after ?? "";
  if (!wording.trim()) return {};
  const language = detectLanguage(wording);
  const voiceId = defaultVoice(voices, language);
  return { language, ...(voiceId ? { voiceId } : {}) };
}

/** What the model said when it could not plan the cards. */
function readNote(raw: unknown): string {
  const record = raw as { note?: unknown };
  return clampText(record?.note, MAX_RATIONALE);
}

/**
 * Ask the model to plan the change cards.
 *
 * Returns null when the model cannot be reached or its answer cannot be
 * used, so the caller can fall back to the rules.
 */
export async function planChangeCardsWithModel(
  credentials: CapsuleLlmCredentials,
  input: CapsuleChangeCardsInput,
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    /** Told why the model could not plan, so the caller can say so. */
    onFailure?: (reason: CapsuleChangeCardsModelFailure) => void;
  } = {},
): Promise<CapsuleChangeCardsResult | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const fail = (reason: CapsuleChangeCardsModelFailure): null => {
    options.onFailure?.(reason);
    return null;
  };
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
          { role: "user", content: buildChangeCardsPrompt(input) },
        ],
        temperature: 0.2,
        max_tokens: 2048,
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? PLAN_TIMEOUT_MS),
    });
    if (!response.ok) return fail("bad_response");
    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const raw = body.choices?.[0]?.message?.content;
    content = typeof raw === "string" ? raw : "";
    if (!content.trim()) return fail("unreadable_answer");
  } catch {
    return fail("unreachable");
  }
  const parsed = extractJsonObject(content);
  if (!parsed) return fail("unreadable_answer");
  const cards = normalizeChangeCards(parsed, input.shots, input.voices);
  if (!cards.length) {
    // The model looked and could not pick the shots. Its own words say more
    // than the rules' fallback message, so they are what the user reads.
    const note = readNote(parsed);
    if (note) {
      return {
        ok: false,
        status: "no_shot",
        cards: [],
        issues: [note],
        source: "model",
      };
    }
    return fail("no_cards");
  }
  const executable = executableCards(cards, input.capabilities, input.voices);
  if (!executable.cards.length) {
    // Nothing here can run. The rules cannot do better, so the caller gets
    // the reason instead of an empty plan.
    return {
      ok: false,
      status: "capability_missing",
      cards: [],
      issues: executable.issues,
      source: "model",
    };
  }
  return {
    ok: true,
    status: "ready",
    cards: executable.cards,
    issues: executable.issues,
    source: "model",
  };
}

const CHINESE_DIGITS: Record<string, number> = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

/** Read a Chinese or Arabic ordinal such as 「三」 or 「12」. */
function parseOrdinal(token: string): number {
  if (/^\d+$/.test(token)) return Number(token);
  if (token === "十") return 10;
  if (token.length === 2 && token.startsWith("十")) return 10 + (CHINESE_DIGITS[token[1]!] ?? 0);
  if (token.length === 2 && token.endsWith("十")) return (CHINESE_DIGITS[token[0]!] ?? 0) * 10;
  if (token.length === 3 && token[1] === "十") {
    return (CHINESE_DIGITS[token[0]!] ?? 0) * 10 + (CHINESE_DIGITS[token[2]!] ?? 0);
  }
  return CHINESE_DIGITS[token] ?? 0;
}

/**
 * Which shots the request is about.
 *
 * "第二个镜头" and "shot 3" both name a position, so the ordinal words are
 * read as numbers rather than looked for in the wording. A request that
 * quotes a shot's own wording names that shot instead.
 */
export function matchChangeShots(
  intent: string,
  shots: CapsuleChangeShot[],
): CapsuleChangeShot[] {
  return resolveShots(intent, shots, shotSelection(intent)).shots;
}

/**
 * The shots the request is about, and why there are none when there are none.
 *
 * The order matters: a position beats a word, and a word beats "all of them".
 * "带天使的镜头统一加上…" names the angel shots, not every shot.
 */
function resolveShots(
  intent: string,
  shots: CapsuleChangeShot[],
  selection: ShotSelection | null,
): { shots: CapsuleChangeShot[]; reason?: string } {
  const byPosition = matchByPosition(intent, shots);
  if (byPosition.length) return { shots: byPosition };

  // "带天使的镜头" names the shots by a word: the ones whose wording carries
  // that word are the ones meant.
  if (selection) {
    const byWord = shots.filter((shot) => shotText(shot).includes(selection.word));
    if (byWord.length) return { shots: byWord };
    return {
      shots: [],
      reason:
        `镜头的字幕与对白里没有出现「${selection.word}」，认不出哪些镜头符合。说「第 N 个镜头」指认，或先在这些镜头上写好字幕。`,
    };
  }

  // "每个字幕都加上…" and "统一改成…" mean every shot.
  if (namesEveryShot(intent) || namesEveryShotUniformly(intent)) {
    return { shots: shots.slice() };
  }

  const byQuote = shots.filter(
    (shot) =>
      (shot.caption.trim() && intent.includes(shot.caption.trim())) ||
      (shot.dialogue.trim() && intent.includes(shot.dialogue.trim())),
  );
  if (byQuote.length) return { shots: byQuote };

  return {
    shots: [],
    reason:
      "没能从这句话里看出要改哪几个镜头。说「第 N 个镜头」「每个字幕」，或直接引用镜头里的原句。",
  };
}

/**
 * The ways a request names a position.
 *
 * Two patterns, because "第一个和第三个镜头" names two shots and only the
 * last one carries the shot word: "第 N 个" alone still names a position.
 */
const ORDINAL_PATTERNS = [
  /第\s*(\d+|[一二两三四五六七八九十]+)\s*(?:个)?\s*(?:镜头|分镜|片段)/g,
  /第\s*(\d+|[一二两三四五六七八九十]+)\s*个/g,
  /(?:镜头|分镜)\s*(\d+)/g,
  /(\d+)\s*号镜头/g,
  /(?:shot|scene)\s*#?\s*(\d+)/gi,
];

/** The shots the request names by position. */
function matchByPosition(
  intent: string,
  shots: CapsuleChangeShot[],
): CapsuleChangeShot[] {
  const matched = new Map<string, CapsuleChangeShot>();
  for (const pattern of ORDINAL_PATTERNS) {
    for (const match of intent.matchAll(pattern)) {
      const token = match[1];
      if (!token) continue;
      const shot = shots[parseOrdinal(token) - 1];
      if (shot) matched.set(shot.id, shot);
    }
  }
  return shots.filter((shot) => matched.has(shot.id));
}

/** The word a request uses to pick shots, and the phrase that carried it. */
interface ShotSelection {
  /** The word the shots are picked by. */
  word: string;
  /** The phrase that named it, so the rest of the request can be read without it. */
  phrase: string;
}

/**
 * The word a request uses to pick shots by what they carry.
 *
 * "带天使的镜头" names the shots by a word rather than by a position: the
 * ones whose wording carries that word are the ones meant. The word is short
 * on purpose — a whole clause is not a word.
 */
function shotSelection(intent: string): ShotSelection | null {
  const patterns = [
    /带\s*[“"「『]?([^”"」』\s，,。！？!?]{1,12})[”"」』]?\s*的\s*(?:镜头|分镜|片段|镜像|画面|图|视频)/,
    /(?:含有|包含|出现|带有)\s*[“"「『]?([^”"」』\s，,。！？!?]{1,12})[”"」』]?\s*的\s*(?:镜头|分镜|片段|镜像|画面|图|视频)/,
    /([^“"”「」『』\s，,。！？!?]{1,12})\s*的\s*(?:镜头|分镜|片段|镜像|画面|视频)/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(intent);
    const word = match?.[1]?.trim();
    // A quantifier names no shot: "这个镜头" is not a word a shot carries.
    if (!match || !word || /^(这|那|哪|该|某|每|其)/.test(word)) continue;
    return { word, phrase: match[0] };
  }
  return null;
}

/**
 * What the studio says the shot shows, when that is a description.
 *
 * A path is not a description, and no path of this machine leaves it: the
 * request body carries wording only.
 */
function visualDescription(text: string | undefined): string | undefined {
  const value = text?.trim();
  if (!value) return undefined;
  if (/[A-Za-z]:[\\/]/.test(value) || /^[\\/]/.test(value) || value.includes("\\")) {
    return undefined;
  }
  return value;
}

/** Everything a request may be matched against, in one string. */
function shotText(shot: CapsuleChangeShot): string {
  return [shot.label, shot.caption, shot.dialogue, shot.visual ?? ""]
    .filter((part) => part.trim())
    .join(" ");
}

/**
 * Whether the request means every shot in a way the shared helper does not
 * cover.
 *
 * "统一改成…" names every shot as surely as "每个字幕" does.
 */
function namesEveryShotUniformly(intent: string): boolean {
  // "这个镜头" points at one shot: a request that names a single shot is not
  // a request about every shot, however it is worded.
  if (/[这那此该]\s*(?:个|条|段)?\s*(?:镜头|分镜|片段)/.test(intent)) return false;
  return /统一|全都|都/.test(intent);
}

/**
 * The ways a request says "every shot" without naming one.
 *
 * They name the shots as surely as an ordinal does, so they are stripped the
 * same way: "每个镜头的字幕" asks for subtitles, not for a new picture.
 */
const QUANTIFIER_SHOT_PATTERNS = [
  /(?:每个|每一|所有|全部|全片|整条)\s*(?:镜头|分镜|片段)/g,
];

/**
 * The request without the phrases that name the shots.
 *
 * "第 1 个镜头" and "带天使的镜头" say which shots to change; they do not ask
 * for a new picture. Reading the fields without them keeps a subtitle request
 * from carrying a picture change it never made.
 */
function stripShotReferences(intent: string, selection: ShotSelection | null): string {
  let text = selection ? intent.replace(selection.phrase, " ") : intent;
  for (const pattern of ORDINAL_PATTERNS) text = text.replace(pattern, " ");
  for (const pattern of QUANTIFIER_SHOT_PATTERNS) text = text.replace(pattern, " ");
  return text;
}

/** The fields the request talks about. */
function requestedFields(intent: string): CapsuleChangeFieldName[] {
  const fields: CapsuleChangeFieldName[] = [];
  if (/字幕|caption|字幕/i.test(intent)) fields.push("caption");
  if (/配音|对白|台词|旁白|声音|语音|dialogue|voice|narration/i.test(intent)) fields.push("dialogue");
  if (/画面|镜头|修复|变形|重绘|穿帮|瑕疵|美术|picture|image/i.test(intent)) {
    fields.push("image_prompt");
  }
  return fields;
}

/**
 * The rules fallback.
 *
 * It cannot rewrite prose, but it can find the shots the request talks
 * about, which is enough to keep the feature working on a machine with no
 * active model. The cards it produces say so rather than pretending the
 * wording was rewritten.
 */
export function planChangeCardsWithRules(input: CapsuleChangeCardsInput): CapsuleChangeCardsResult {
  const selection = shotSelection(input.intent);
  const resolved = resolveShots(input.intent, input.shots, selection);
  const targets = resolved.shots;
  if (!targets.length) {
    return {
      ok: false,
      status: "no_shot",
      cards: [],
      issues: [
        resolved.reason ??
          "没能从这句话里看出要改哪几个镜头。说「第 N 个镜头」「每个字幕」，或直接引用镜头里的原句。",
      ],
      source: "rules",
    };
  }
  // The phrases that picked the shots are not requests to change them: "带天使
  // 的镜头" asks for the subtitle, not for a new picture. When the request
  // says nothing else about the fields, the original wording decides.
  const wanted = requestedFields(stripShotReferences(input.intent, selection));
  const fields = wanted.length ? wanted : requestedFields(input.intent);
  const cards: CapsuleChangeCard[] = targets.map((shot) => {
    const changeFields = fields.length ? fields : (["caption", "dialogue"] as CapsuleChangeFieldName[]);
    return {
      shotId: shot.id,
      shotLabel: shot.label || shot.id,
      changes: changeFields.map((field) => ({
        field,
        before: field === "caption" ? shot.caption : field === "dialogue" ? shot.dialogue : "",
        after: "",
      })),
      rationale: "本地规则只定位到镜头，没有改写文案。",
    };
  });
  const executable = executableCards(cards, input.capabilities, input.voices);
  return {
    ok: true,
    status: "ready",
    cards: executable.cards,
    issues: [
      "本地规则无法改写文案，请让模型补写后再采纳。",
      ...executable.issues,
    ],
    source: "rules",
  };
}
