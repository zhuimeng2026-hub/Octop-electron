/** Read-only snapshot returned by `read_editable_project`. */
export interface CapsuleSnapshot {
  revision: string;
  duration_ms?: number;
  shots: {
    id: string;
    start_ms: number;
    end_ms: number;
    label?: string;
    /**
     * What the shot shows, when the studio describes it.
     *
     * The studio's current shape does not carry it; a newer one may. The
     * change-card planner reads it when it is there, so a request that picks
     * shots by what is in the picture can be judged.
     */
    image_prompt?: string;
  }[];
  dialogue?: { id: string; start_ms: number; end_ms: number; text: string }[];
  captions?: { id: string; start_ms: number; end_ms: number; text: string }[];
  assets?: { id: string; kind: string; path: string }[];
  capabilities?: Record<string, { enabled: boolean; reason?: string }>;
  voices?: { id: string; language: string }[];
  /**
   * The candidates this workspace has already confirmed.
   *
   * The studio keeps them under the workspace's `edits/` directory and
   * reports their summaries here, so the Agent knows what it may build on
   * instead of proposing a second take of a shot that is already done.
   */
  candidates?: { id: string; kind: string; shot_id?: string; state?: string }[];
}

export type CapsuleEditProposal = {
  kind: "image_region" | "video" | "voice" | "voice_captions";
  shot_id?: string;
  shot_label?: string;
  prompt?: string;
  rect?: { x: number; y: number; width: number; height: number };
  voice_id?: string;
  language?: "en" | "zh";
  dialogue?: Record<string, string>;
  burned_in?: boolean;
  mode?: "image" | "text";
  paid: boolean;
  provider?: string;
  rationale: string;
  /** Set when a whole-workspace request must be routed to an existing entry point. */
  scope?: "workspace";
  route?: "plan_capsule" | "produce_video" | "repair_scene";
};

export type CapsuleAgentPlanResult = {
  ok: boolean;
  status:
    | "ready"
    | "needs_disambiguation"
    | "capability_missing"
    | "invalid_request"
    | "failed";
  data?: {
    revision: string;
    proposal?: CapsuleEditProposal;
    candidates?: { shot_id: string; label: string; start_ms: number; end_ms: number }[];
    /**
     * Which planner produced this plan.
     *
     * "model" is the relay-backed planner; "rules" is the local matcher.
     * The user is told which one ran, because a rule-based plan is a guess
     * and a model plan is a reading of what they asked for.
     */
    source?: "model" | "rules";
  };
  issues: string[];
};

export type CapsuleAgentInput = {
  intent: string;
  snapshot: CapsuleSnapshot;
  selectedShotId?: string;
};

/** A shot candidate presented to the user for disambiguation. */
export type ShotCandidate = {
  shot_id: string;
  label: string;
  start_ms: number;
  end_ms: number;
};

const WHOLE_WORKSPACE = /整条|整部|全部|整片|这条视频|整个视频|整体/;
const KIND_PATTERNS: { kind: CapsuleEditProposal["kind"]; pattern: RegExp }[] = [
  { kind: "voice_captions", pattern: /字幕.*(烧|嵌入|内嵌|burn)|(烧|嵌入).*字幕|captions?.*burn/i },
  { kind: "image_region", pattern: /变形|修复|局部|重绘|画面|镜头里|穿帮|瑕疵|美术|角色/ },
  { kind: "video", pattern: /运镜|镜头运动|推近|拉远|摇镜|换.*(镜头|视频|画面)|重做.*镜/ },
  { kind: "voice", pattern: /配音|旁白|声音|音色|女声|男声|台词|静音|语音/ },
];

const timecode = (ms: number): string => {
  const seconds = Math.floor(ms / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
};

const candidate = (shot: CapsuleSnapshot["shots"][number]): ShotCandidate => ({
  shot_id: shot.id,
  label: shot.label ? `${shot.label} · ${timecode(shot.start_ms)}–${timecode(shot.end_ms)}` : timecode(shot.start_ms),
  start_ms: shot.start_ms,
  end_ms: shot.end_ms,
});

const allCandidates = (shots: CapsuleSnapshot["shots"]): ShotCandidate[] => shots.map(candidate);

/**
 * Resolve an intent to a single shot.
 *
 * `undefined` means "no unique match" — callers MUST ask the user instead of
 * guessing; the returned candidates are what the UI shows for that choice.
 */
export function matchShot(
  intent: string,
  shots: CapsuleSnapshot["shots"],
  selectedShotId?: string,
  snapshot?: CapsuleSnapshot,
): { shot?: CapsuleSnapshot["shots"][number]; candidates?: ShotCandidate[] } {
  if (selectedShotId) {
    const found = shots.find((shot) => shot.id === selectedShotId);
    if (found) return { shot: found };
    return { candidates: allCandidates(shots) };
  }

  const ordinals: number[] = [];
  const digit = /第\s*(\d+)\s*(个|镜|镜头|段)?|镜头\s*(\d+)|(\d+)\s*号镜头/g;
  for (const match of intent.matchAll(digit)) {
    const value = match[1] ?? match[3] ?? match[4];
    if (value) ordinals.push(Number(value));
  }
  const chineseDigit: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 零: 0 };
  const chinese = intent.match(/第\s*([一二两三四五六七八九十零]+)\s*(个|镜|镜头|段)?/g) ?? [];
  for (const match of chinese) {
    const digits = match.replace(/第|\s|个|镜|段/g, "");
    if (digits.length === 1 && digits in chineseDigit) ordinals.push(chineseDigit[digits]!);
    else if (digits === "十") ordinals.push(10);
    else if (digits.startsWith("十") && digits.length === 2 && digits[1]! in chineseDigit) ordinals.push(10 + chineseDigit[digits[1]!]!);
  }
  if (ordinals.length === 1) {
    const shot = shots[ordinals[0]! - 1];
    if (shot) return { shot };
  }

  // Text search runs on label + this shot's dialogue + captions only. The
  // ordinal pattern is stripped so "第三个镜头的橘猫" doesn't match every
  // shot that merely says "镜头".
  const text = intent.replace(/第\s*(\d+|[一二两三四五六七八九十零]+)\s*(个|镜|镜头|段)?/g, "");
  if (text.trim()) {
    const matches = shots.filter((shot) => {
      const parts = [shot.label ?? ""];
      for (const line of snapshot?.dialogue ?? []) if (line.id === shot.id) parts.push(line.text);
      for (const line of snapshot?.captions ?? []) if (line.id === shot.id) parts.push(line.text);
      return parts.some((part) => part.includes(text.trim()));
    });
    if (matches.length === 1) return { shot: matches[0] };
    if (matches.length > 1) return { candidates: matches.map(candidate) };
  }

  return { candidates: allCandidates(shots) };
}

/** True for built-in system voices; calling those is free. */
export const isFreeVoice = (voiceId: string): boolean => voiceId.startsWith("windows/");

/**
 * Whether a request means *every* shot rather than one of them.
 *
 * "每个字幕都加上…"、"所有镜头"、"整条视频的文案" name the whole project.
 * A matcher that only understands ordinals and quoted wording would answer
 * "I cannot tell which shots you mean" — when it can: all of them.
 */
export function namesEveryShot(intent: string): boolean {
  return /每个|每一|所有|全部|整条|整片|全片/.test(intent);
}

/**
 * Whether the workspace can run an edit kind.
 *
 * The studio reports one entry per kind. A workspace that reports nothing is
 * assumed to be able to do everything: that is what an older studio means,
 * and refusing an edit there would break a machine that could run it.
 */
export function editCapability(
  snapshot: CapsuleSnapshot | undefined,
  kind: CapsuleEditProposal["kind"],
): { enabled: boolean; reason?: string } {
  const capability = snapshot?.capabilities?.[kind];
  if (!capability) return { enabled: true };
  return { enabled: capability.enabled, reason: capability.reason };
}

/** Annotate a proposal with the provider and whether it may incur a paid call. */
export function estimateCost(
  proposal: CapsuleEditProposal,
  snapshot: CapsuleSnapshot,
): CapsuleEditProposal {
  if (proposal.kind === "image_region" || proposal.kind === "video") {
    const capability = snapshot.capabilities?.[proposal.kind];
    const enabled = capability ? capability.enabled : true;
    if (!enabled) {
      return {
        ...proposal,
        paid: false,
        provider: undefined,
        rationale: `${proposal.rationale}（该能力当前不可用：${capability?.reason || "未提供"}）`,
      };
    }
    return {
      ...proposal,
      paid: true,
      provider: proposal.kind === "image_region" ? "seedream" : "seedance",
    };
  }
  const voiceId = proposal.voice_id ?? "";
  const language = proposal.language ?? "zh";
  const available = (snapshot.voices ?? []).some(
    (voice) => voice.id === voiceId && voice.language === language,
  );
  if (!available) {
    return {
      ...proposal,
      paid: false,
      provider: undefined,
      rationale: `${proposal.rationale}（音色 ${voiceId || "(未指定)"} 不在可用列表，需更换后预览）`,
    };
  }
  return { ...proposal, paid: !isFreeVoice(voiceId), provider: isFreeVoice(voiceId) ? undefined : "system" };
}

/**
 * The language a line of wording is written in.
 *
 * The studio records what it is given, so a Chinese line has to be read by a
 * Chinese voice and an English line by an English one.
 */
export function detectLanguage(text: string): "en" | "zh" {
  return /[一-龥]/.test(text) ? "zh" : "en";
}

/**
 * The voice that speaks a line.
 *
 * A free system voice is preferred; when the workspace has none, any voice of
 * that language is better than none, because an edit without a voice cannot
 * be previewed at all.
 */
export function defaultVoice(
  voices: { id: string; language: string }[] | undefined,
  language: "en" | "zh",
): string {
  const preferred = (voices ?? []).find(
    (voice) => voice.language === language && isFreeVoice(voice.id),
  );
  return preferred?.id ?? (voices ?? []).find((voice) => voice.language === language)?.id ?? "";
}

function promptFromIntent(intent: string, fallback: string): string {
  const cleaned = intent
    .replace(/第\s*(\d+|[一二两三四五六七八九十零]+)\s*(个|镜|镜头|段)?/g, "")
    .replace(/这一个?|这段|这镜|这个/g, "")
    .replace(/[，。,.!！?？]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallback;
}

/**
 * Turn a natural-language intent into a structured edit proposal.
 *
 * This function is pure: it never calls MCP, never writes files, and never
 * invokes a paid provider. Execution only happens after the user adopts the
 * proposal in `CapsuleEditDialog`.
 */
export function planCapsuleEdit(input: CapsuleAgentInput): CapsuleAgentPlanResult {
  const { intent, snapshot, selectedShotId } = input;
  const trimmed = intent.trim();
  if (!trimmed || !snapshot || !Array.isArray(snapshot.shots) || snapshot.shots.length === 0) {
    return { ok: false, status: "invalid_request", data: { revision: snapshot?.revision ?? "" }, issues: ["请先输入意图，并确认工作区中至少有一个镜头"] };
  }

  const revision = snapshot.revision ?? "";
  if (WHOLE_WORKSPACE.test(trimmed)) {
    return {
      ok: true,
      status: "ready",
      data: {
        revision,
        proposal: {
          kind: "image_region",
          scope: "workspace",
          route: /节奏|剪辑|顺序|故事板/.test(trimmed) ? "plan_capsule" : "produce_video",
          paid: false,
          rationale: "整体级意图不生成片段 edit；请从现有的整体入口（规划 / 生产 / 重做单个分镜）继续。",
        },
      },
      issues: [],
    };
  }

  const kind = KIND_PATTERNS.find((item) => item.pattern.test(trimmed))?.kind ?? "image_region";
  const matched = matchShot(trimmed, snapshot.shots, selectedShotId, snapshot);
  if (!matched.shot) {
    const candidates = matched.candidates ?? allCandidates(snapshot.shots);
    return {
      ok: false,
      status: "needs_disambiguation",
      data: { revision, candidates },
      issues: ["没听清是哪个镜头，请点选后再重试。"],
    };
  }
  const shot = matched.shot;
  const shotLabel = shot.label ?? shot.id;
  const timecodeText = `${timecode(shot.start_ms)}–${timecode(shot.end_ms)}`;
  const originalDialogue = (snapshot.dialogue ?? []).find((line) => line.id === shot.id)?.text ?? "";

  let proposal: CapsuleEditProposal;
  if (kind === "voice" || kind === "voice_captions") {
    const language = detectLanguage(trimmed);
    const voiceId = defaultVoice(snapshot.voices, language);
    const dialogue: Record<string, string> = originalDialogue
      ? { [shot.id]: originalDialogue }
      : { [shot.id]: "" };
    proposal = {
      kind,
      shot_id: shot.id,
      shot_label: `${shotLabel} · ${timecodeText}`,
      voice_id: voiceId,
      language,
      dialogue,
      burned_in: kind === "voice_captions" ? true : undefined,
      paid: false,
      rationale: `识别到配音相关意图（${shotLabel} ${timecodeText}）；默认采用该语言下的免费系统音色并保留原对白。`,
    };
  } else if (kind === "video") {
    proposal = {
      kind,
      shot_id: shot.id,
      shot_label: `${shotLabel} · ${timecodeText}`,
      prompt: promptFromIntent(trimmed, "换一种运镜"),
      mode: "text",
      paid: false,
      rationale: `识别到运镜 / 换镜头意图（${shotLabel} ${timecodeText}）；默认使用文字提示生成。`,
    };
  } else {
    proposal = {
      kind: "image_region",
      shot_id: shot.id,
      shot_label: `${shotLabel} · ${timecodeText}`,
      prompt: promptFromIntent(trimmed, "修正画面问题"),
      rect: { x: 0, y: 0, width: 1, height: 1 },
      paid: false,
      rationale: `识别到画面修复意图（${shotLabel} ${timecodeText}）；默认作用于整帧。`,
    };
  }

  proposal = estimateCost(proposal, snapshot);
  return { ok: true, status: "ready", data: { revision, proposal }, issues: [] };
}
