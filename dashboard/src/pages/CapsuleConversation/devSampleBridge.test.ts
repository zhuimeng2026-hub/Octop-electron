import { describe, expect, it } from "vitest";
import { runDevSampleConversation } from "./devSampleBridge";

describe("dev sample conversation", () => {
  it("returns the same distinct storyboard beats as the shell handler", () => {
    const reply = runDevSampleConversation({
      op: "draft",
      brief: "做一个15秒的城市通勤视频。",
      aspectRatio: "9:16",
    });
    expect(reply).toEqual({
      ok: true,
      simulation: true,
      draft: {
        revision: 1,
        brief: "做一个15秒的城市通勤视频。",
        aspectRatio: "9:16",
        shots: [
          {
            id: "s1",
            seconds: 5,
            description:
              "开场全景：交代「城市通勤」的时间、地点与氛围，镜头缓慢推近，主体进入画面",
          },
          {
            id: "s2",
            seconds: 5,
            description:
              "中段跟拍：围绕「城市通勤」展开核心过程，用中近景捕捉动作与关键细节",
          },
          {
            id: "s3",
            seconds: 5,
            description:
              "结尾定格：呈现「城市通勤」的结果与落点，镜头拉远收束，留出标题或行动引导",
          },
        ],
      },
    });
  });
});
