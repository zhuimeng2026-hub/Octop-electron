import type {
  DramaCharacter,
  DramaOutline,
  DramaPolicyFact,
  DramaScene,
} from "../../utils/desktopBridge";
import type { DramaSpecTemplate } from "./types";

type StorySpec = Pick<DramaSpecTemplate, "duration_sec" | "shot_count">;

const CAMERA_MOVES = [
  "全景缓推",
  "中景跟随",
  "双人中景",
  "近景切换",
  "过肩镜头",
  "正反打",
];

function splitDuration(total: number, count: number): number[] {
  const safeCount = Math.max(1, Math.round(count));
  const safeTotal = Math.max(safeCount, Math.round(total));
  const base = Math.floor(safeTotal / safeCount);
  const remainder = safeTotal - base * safeCount;
  return Array.from(
    { length: safeCount },
    (_, index) => base + (index < remainder ? 1 : 0),
  );
}

/**
 * Deterministic local story generator (no LLM call).
 * It only reuses the public question and verified policy quotes; it never
 * invents amounts or deadlines.
 */
export function generateStoryFromQuestion(
  question: string,
  facts: DramaPolicyFact[],
  characters: DramaCharacter[],
  template: StorySpec,
): { outline: DramaOutline; scenes: DramaScene[] } {
  const sourceQuestion =
    question.trim() || "群众想了解政务服务事项的办理条件与材料。";
  const first = characters[0]?.id ?? "c1";
  const second = characters[1]?.id ?? first;
  const names = [
    characters[0]?.name ?? "群众",
    characters[1]?.name ?? "工作人员",
  ];
  const factLines = facts.filter((fact) => fact.quote.trim());
  const beats = [
    `群众提出诉求：${sourceQuestion}`,
    "工作人员引用政策原文核对适用范围与生效日期",
    "逐项说明材料清单与办理流程",
    "提示以服务指南和窗口核对结果为准",
    ...factLines.slice(0, 2).map((fact) => `政策依据：${fact.assertion}`),
  ];
  const logline = `围绕“${sourceQuestion}”，${names[0]}在服务大厅向${names[1]}咨询，${names[1]}按政策原文逐项说明。`;
  const durations = splitDuration(template.duration_sec, template.shot_count);
  const scenes: DramaScene[] = durations.map((duration, index) => {
    const fact =
      factLines.length > 0 ? factLines[index % factLines.length] : null;
    let firstLine: string;
    let secondLine: string;
    if (index === 0) {
      firstLine = sourceQuestion;
      secondLine = "我们先按政策原文逐项核对。";
    } else if (index === 1 && fact) {
      firstLine = `关于“${fact.assertion}”，依据是什么？`;
      secondLine = fact.quote;
    } else if (fact) {
      firstLine = index % 2 === 0 ? "还有哪些需要留意？" : "适用哪些范围？";
      secondLine = index % 3 === 0 ? fact.quote : `依据政策原文：${fact.quote}`;
    } else if (index % 2 === 0) {
      firstLine = "需要准备哪些材料？";
      secondLine = "请按照服务指南列明的材料清单准备。";
    } else {
      firstLine = "我可以在这里办理吗？";
      secondLine = "符合条件并材料齐全的，可以按流程受理。";
    }
    return {
      id: `s${index + 1}`,
      duration_sec: duration,
      location: "服务大厅",
      dialogue: [
        { character_id: first, text: firstLine },
        { character_id: second, text: secondLine },
      ],
      action:
        index % 2 === 0
          ? "群众上前咨询，工作人员回应"
          : "工作人员指向服务指南并说明流程",
      camera: CAMERA_MOVES[index % CAMERA_MOVES.length],
      subtitle: index % 2 === 0 ? firstLine : secondLine,
      fact_ids: fact ? [fact.id] : [],
    };
  });
  return {
    outline: { source_question: sourceQuestion, logline, beats },
    scenes,
  };
}
