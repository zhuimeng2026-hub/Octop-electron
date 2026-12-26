import type {
  DramaCharacter,
  DramaKind,
  DramaPolicyFact,
  DramaProject,
  DramaScene,
} from "../../utils/desktopBridge";
import {
  P1_ITEM_KEYS,
  type DramaP1Item,
  type DramaSeries,
  type DramaSpecTemplate,
} from "./types";
import { CURRENT_POLICY_VERSION } from "./validation";

const DEMO_DIALOGUE: Array<[string, string]> = [
  ["我想了解办理条件。", "我们先核对一下材料。"],
  ["需要准备哪些材料？", "请按照服务指南列明的材料清单准备。"],
  ["这项业务适用于哪些情况？", "适用范围以服务指南和窗口核对结果为准。"],
  ["我可以在这里一次办完吗？", "符合条件并材料齐全的，可以按流程受理。"],
  [
    "办理过程中需要补充材料吗？",
    "如需补正，工作人员会一次性告知需要补正的内容。",
  ],
  ["结果什么时候可以领取？", "办理时限以服务指南公布的信息为准。"],
  ["如果本人不能到场怎么办？", "可以按服务指南说明的委托方式办理。"],
  ["线上可以查询进度吗？", "可以通过政务服务渠道查询办理进度。"],
  ["有疑问可以向哪里咨询？", "可以到服务大厅咨询窗口或拨打公开服务热线。"],
  ["谢谢您的解答。", "不客气，请按指南准备材料。"],
];

const CAMERA_MOVES = [
  "全景缓推",
  "中景跟随",
  "双人中景",
  "近景切换",
  "过肩镜头",
  "正反打",
];

export function makeP1Items(): DramaP1Item[] {
  return P1_ITEM_KEYS.map((key) => ({
    key,
    value: "",
    confirmed_by: "",
    not_applicable: false,
  }));
}

export function defaultTemplate(): DramaSpecTemplate {
  return {
    content_mode: "standalone",
    aspect_ratio: "9:16",
    width: 1080,
    height: 1920,
    fps: 25,
    duration_sec: 60,
    shot_count: 10,
    language: "普通话",
    delivery_bitrate_kbps: 8000,
    currency: "CNY",
    quote_per_episode: null,
    quote_per_minute: null,
    over_round_fee: null,
    settlement_note: "",
    production_mode: "undetermined",
    review_round_limit: 3,
    signers: {
      business: "业务口径审核人",
      script: "剧本分镜审核人",
      sample: "样片审核人",
      release: "发布版审核人",
    },
    p1_items: makeP1Items(),
  };
}

export function sampleCharacters(): DramaCharacter[] {
  return [
    {
      id: "c1",
      name: "小周",
      voice_id: "voice_a",
      reference_image: "fixture://characters/c1-reference.png",
      costume: "蓝色志愿者马甲",
      locked: { reference_image: true, costume: true, voice_id: true },
    },
    {
      id: "c2",
      name: "李老师",
      voice_id: "voice_b",
      reference_image: "fixture://characters/c2-reference.png",
      costume: "深色政务制服",
      locked: { reference_image: true, costume: true, voice_id: true },
    },
  ];
}

export function samplePackaging() {
  return {
    opening: "政务服务大厅统一片头",
    ending: "政策服务一分钟结束卡",
    watermark: "政务服务大厅样片",
    subtitle_font: "思源黑体 36px",
  };
}

export function defaultSeries(): DramaSeries {
  return {
    series_id: "ser_demo_001",
    project_id: "prj_demo_001",
    title: "政策服务一分钟",
    characters: sampleCharacters(),
    packaging: samplePackaging(),
  };
}

export function samplePolicyFacts(): DramaPolicyFact[] {
  return [
    {
      id: "f1",
      assertion: "申请人可按服务指南列明的材料清单准备材料。",
      source_fingerprint: "fixture://policy-service-guide-v1#sha256:5c1e9d7a",
      source_version: CURRENT_POLICY_VERSION,
      quote: "申请人应当按照政务服务事项服务指南列明的材料清单准备申请材料。",
      scope: "本市各级政务服务大厅",
      effective_date: "2026-01-01",
      status: "verified",
      verified_by: "fixture-reviewer",
      verified_at: "2026-12-22T09:00:00+08:00",
    },
    {
      id: "f2",
      assertion: "办理时限以服务指南公布的信息为准。",
      source_url: "fixture://policy-service-guide-v1#time-limit",
      source_version: CURRENT_POLICY_VERSION,
      quote: "政务服务事项办理时限以服务指南公布的内容为准。",
      scope: "本市各级政务服务大厅",
      effective_date: "2026-01-01",
      status: "unverified",
    },
  ];
}

export function sampleOutline() {
  return {
    source_question: "群众想了解政务服务事项的办理条件与材料。",
    logline: "小周在服务大厅向李老师咨询办理条件，按照服务指南核对材料。",
    beats: [
      "群众提出办理条件与材料问题",
      "工作人员引导核对服务指南",
      "确认适用范围与办理流程",
      "提示按指南准备材料并查询进度",
    ],
  };
}

export function buildScenes(
  shotCount: number,
  durationSec: number,
  characterIds: string[],
): DramaScene[] {
  const count = Math.max(1, Math.round(shotCount));
  const total = Math.max(count, Math.round(durationSec));
  const base = Math.floor(total / count);
  const remainder = total - base * count;
  const first = characterIds[0] ?? "c1";
  const second = characterIds[1] ?? first;
  return Array.from({ length: count }, (_, index) => {
    const duration = base + (index < remainder ? 1 : 0);
    const pair = DEMO_DIALOGUE[index % DEMO_DIALOGUE.length];
    const dialogue = [
      { character_id: first, text: pair[0] },
      { character_id: second, text: pair[1] },
    ];
    const subtitle = index % 2 === 0 ? pair[0] : pair[1];
    return {
      id: `s${index + 1}`,
      duration_sec: duration,
      location: "服务大厅",
      dialogue,
      action:
        index % 2 === 0
          ? "群众上前咨询，工作人员回应"
          : "工作人员指向服务指南并说明流程",
      camera: CAMERA_MOVES[index % CAMERA_MOVES.length],
      subtitle,
    };
  });
}

export interface CreateProjectOptions {
  template: DramaSpecTemplate;
  kind: DramaKind;
  title: string;
  project_id: string;
  episode_id: string;
  series?: DramaSeries;
}

export function createProjectFromTemplate(
  options: CreateProjectOptions,
): DramaProject {
  const { template, kind, title, project_id, episode_id, series } = options;
  const characters =
    kind === "episode" && series ? series.characters : sampleCharacters();
  const scenes = buildScenes(
    template.shot_count,
    template.duration_sec,
    characters.map((character) => character.id),
  );
  return {
    project_id,
    series_id: kind === "episode" && series ? series.series_id : "",
    episode_id,
    kind,
    title,
    aspect_ratio: template.aspect_ratio,
    duration_sec: template.duration_sec,
    characters,
    scenes,
    status: "fact_pending",
    render: { provider: "minimax", job_id: null, attempt: 0 },
    cost: {
      currency: template.currency,
      quoted: template.quote_per_episode,
      actual: null,
    },
    revision: 1,
    width: template.width,
    height: template.height,
    fps: template.fps,
    policy_facts: samplePolicyFacts(),
    outline: sampleOutline(),
    reviews: [],
    packaging: series ? { ...series.packaging } : samplePackaging(),
  };
}

export function uniqueId(prefix: string): string {
  const stamp = Date.now().toString(36);
  const suffix = Math.floor(Math.random() * 46656)
    .toString(36)
    .padStart(3, "0");
  return `${prefix}_${stamp}${suffix}`;
}
