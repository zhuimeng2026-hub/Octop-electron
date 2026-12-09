import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildEditSummaryPrompt,
  matchShots,
  normalizeModelChanges,
  planRemakeEditsWithRules,
  summaryFromDraft,
  type RemakeEditPlanInput,
} from "./remake-edit-planner";

const shots = [
  { id: 1, caption: "登机箱也能装下一周行李", dialogue: "这是第一句" },
  { id: 2, caption: "第二镜的字幕", dialogue: "这是第二句" },
  { id: 3, caption: "第三镜的字幕", dialogue: "这是第三句" },
];

const input: RemakeEditPlanInput = { intent: "把第一个镜头的字幕改成「登机箱 25 寸」", shots };

describe("remake edit planner", () => {
  it("sends only the wording to the model", () => {
    const prompt = buildEditSummaryPrompt(input);
    assert.match(prompt, /登机箱也能装下一周行李/);
    assert.match(prompt, /这是第一句/);
    // Nothing that points at the user's files may leave the machine.
    assert.doesNotMatch(prompt, /[A-Za-z]:\\|\/home\/|\/Users\//);
  });

  it("takes the before wording from the project, not from the model", () => {
    const changes = normalizeModelChanges(
      {
        changes: [
          {
            shot_id: 2,
            caption_before: "模型以为的旧字幕",
            caption_after: "新的字幕",
            dialogue_before: "模型以为的旧台词",
            dialogue_after: "",
            rationale: "按要求改写",
          },
        ],
      },
      input,
    );
    assert.equal(changes.length, 1);
    assert.equal(changes[0]?.shotId, 2);
    // The card must show what the project holds now.
    assert.equal(changes[0]?.captionBefore, "第二镜的字幕");
    assert.equal(changes[0]?.captionAfter, "新的字幕");
    assert.equal(changes[0]?.dialogueBefore, "这是第二句");
    assert.equal(changes[0]?.dialogueAfter, "这是第二句");
  });

  it("drops changes for shots that are not in the project", () => {
    const changes = normalizeModelChanges(
      { changes: [{ shot_id: 99, caption_after: "不存在" }, { shot_id: 1, caption_after: "" }] },
      input,
    );
    assert.equal(changes.length, 0);
  });

  it("reads an ordinal as a shot position", () => {
    assert.deepEqual(matchShots("把第一个镜头改一下", shots).map((shot) => shot.id), [1]);
    assert.deepEqual(matchShots("改第 3 个镜头", shots).map((shot) => shot.id), [3]);
    assert.deepEqual(matchShots("改第二个镜头", shots).map((shot) => shot.id), [2]);
    assert.deepEqual(matchShots("shot 2 please", shots).map((shot) => shot.id), [2]);
  });

  it("falls back to the quoted wording when no ordinal is given", () => {
    const matched = matchShots("把「第三镜的字幕」改短一点", shots);
    assert.deepEqual(matched.map((shot) => shot.id), [3]);
  });

  it("reports when the request names no shot at all", () => {
    const plan = planRemakeEditsWithRules({ intent: "帮我优化一下", shots });
    assert.equal(plan.ok, false);
    assert.equal(plan.changes.length, 0);
    assert.equal(plan.source, "rules");
  });

  it("takes the wording to plan from the draft as it stands", () => {
    const summary = summaryFromDraft({
      aspect: "16:9",
      resolution: 720,
      fit: "pad",
      dialogueVolume: 1,
      musicVolume: 0.2,
      musicSource: "none",
      shots: [
        { id: 1, duration: 2, caption: "现在的字幕", video: "source", dialogue: "现在的台词", dialogueSource: "original" },
      ],
    });
    assert.deepEqual(summary, [{ id: 1, caption: "现在的字幕", dialogue: "现在的台词" }]);
  });
});
