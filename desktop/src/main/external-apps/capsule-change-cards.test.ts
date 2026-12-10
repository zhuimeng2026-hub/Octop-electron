import assert from "node:assert/strict";
import test from "node:test";

import {
  buildChangeCardsPrompt,
  changeShotsFromSnapshot,
  executableCards,
  matchChangeShots,
  normalizeChangeCards,
  planChangeCardsWithModel,
  planChangeCardsWithRules,
  type CapsuleChangeShot,
} from "./capsule-change-cards";
import type { CapsuleSnapshot } from "./capsule-agent";

const snapshot: CapsuleSnapshot = {
  revision: "rev-1",
  duration_ms: 9000,
  shots: [
    { id: "shot_001", start_ms: 0, end_ms: 3000, label: "橘猫特写" },
    { id: "shot_002", start_ms: 3000, end_ms: 6000, label: "摊位全景" },
    { id: "shot_003", start_ms: 6000, end_ms: 9000, label: "夜色街道" },
  ],
  dialogue: [
    { id: "shot_001", start_ms: 0, end_ms: 3000, text: "今天也营业。" },
    { id: "shot_002", start_ms: 3000, end_ms: 6000, text: "欢迎光临。" },
  ],
  captions: [{ id: "shot_001", start_ms: 0, end_ms: 3000, text: "今天也营业" }],
  assets: [{ id: "asset_1", kind: "image", path: "shots/shot_001.png" }],
  capabilities: { image_region: { enabled: true } },
  voices: [{ id: "windows/Xiaoxiao", language: "zh" }],
};

const shots: CapsuleChangeShot[] = changeShotsFromSnapshot(snapshot);

function reply(content: string): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { content } }] }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

test("the prompt carries the shots, the wording and the intent", () => {
  const prompt = buildChangeCardsPrompt({ intent: "把第三个镜头的角色修一下", shots });
  assert.match(prompt, /shot_001/);
  assert.match(prompt, /shot_003/);
  assert.match(prompt, /今天也营业。/);
  assert.match(prompt, /把第三个镜头的角色修一下/);
});

test("the prompt carries no local path", () => {
  const prompt = buildChangeCardsPrompt({ intent: "把第三个镜头的角色修一下", shots });
  assert.doesNotMatch(prompt, /[A-Za-z]:\\|\/home\/|\/Users\//);
});

test("the prompt carries no assets", () => {
  const prompt = buildChangeCardsPrompt({ intent: "把第三个镜头的角色修一下", shots });
  assert.doesNotMatch(prompt, /assets/);
  assert.doesNotMatch(prompt, /shot_001\.png/);
});

test("a model reply becomes one card per shot, with its fields", () => {
  const cards = normalizeChangeCards(
    {
      cards: [
        {
          shot_id: "shot_001",
          caption_after: "今天也照常营业",
          dialogue_after: "今天也照常营业。",
          rationale: "第一镜的台词太生硬。",
        },
        {
          shot_id: "shot_003",
          image_prompt_after: "修复角色手部变形",
          rationale: "第三镜的角色手部变形。",
        },
      ],
    },
    shots,
  );

  assert.equal(cards.length, 2);
  const first = cards[0];
  assert.ok(first);
  assert.equal(first.shotId, "shot_001");
  assert.equal(first.shotLabel, "橘猫特写");
  assert.deepEqual(first.changes, [
    // The subtitle is re-burned from the line the edit writes, so the card
    // shows that line: it may not promise a wording it cannot write.
    { field: "caption", before: "今天也营业", after: "今天也照常营业。" },
    { field: "dialogue", before: "今天也营业。", after: "今天也照常营业。" },
  ]);
  assert.equal(first.rationale, "第一镜的台词太生硬。");

  const second = cards[1];
  assert.ok(second);
  assert.equal(second.shotId, "shot_003");
  assert.deepEqual(second.changes, [
    { field: "image_prompt", before: "", after: "修复角色手部变形" },
  ]);
});

test("the before wording comes from the shot, not from the model", () => {
  const cards = normalizeChangeCards(
    {
      cards: [
        {
          shot_id: "shot_001",
          caption_after: "今天也照常营业",
          dialogue_after: "今天也照常营业。",
          // A model that misremembers the old wording must not make the card
          // lie about it.
          caption_before: "模型记错的旧字幕",
          dialogue_before: "模型记错的旧文案",
        },
      ],
    },
    shots,
  );

  const card = cards[0];
  assert.ok(card);
  assert.equal(card.changes[0]?.before, "今天也营业");
  assert.equal(card.changes[1]?.before, "今天也营业。");
});

test("a reply naming a shot the workspace does not have is dropped", () => {
  const cards = normalizeChangeCards(
    { cards: [{ shot_id: "shot_999", caption_after: "改一下" }] },
    shots,
  );
  assert.equal(cards.length, 0);
});

test("a card that changes nothing is dropped", () => {
  const cards = normalizeChangeCards(
    { cards: [{ shot_id: "shot_001", rationale: "没什么要改的" }] },
    shots,
  );
  assert.equal(cards.length, 0);
});

test("an unreachable model yields no plan, so the rules can take over", async () => {
  const plan = await planChangeCardsWithModel(
    { baseUrl: "https://relay.example/v1", apiKey: "sk-secret", model: "m-1" },
    { intent: "把第三个镜头的角色修一下", shots },
    {
      fetchImpl: async () => {
        throw new Error("network down");
      },
    },
  );
  assert.equal(plan, null);

  // The rules still locate the shot the request names.
  const fallback = planChangeCardsWithRules({ intent: "把第三个镜头的角色修一下", shots });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.source, "rules");
  assert.equal(fallback.cards.length, 1);
  assert.equal(fallback.cards[0]?.shotId, "shot_003");
});

test("a reply the studio could not execute yields no plan", async () => {
  const plan = await planChangeCardsWithModel(
    { baseUrl: "https://relay.example/v1", apiKey: "sk-secret", model: "m-1" },
    { intent: "把第三个镜头的角色修一下", shots },
    { fetchImpl: async () => reply("I am not sure what you mean.") as never },
  );
  assert.equal(plan, null);
});

test("a card says what it would cost", () => {
  const picture = normalizeChangeCards(
    { cards: [{ shot_id: "shot_001", image_prompt_after: "橘猫在雨中的街道" }] },
    shots,
  );
  assert.equal(picture[0]?.paid, true);
  assert.equal(picture[0]?.provider, "seedream");

  const motion = normalizeChangeCards(
    { cards: [{ shot_id: "shot_001", video_after: "让橘猫跑起来" }] },
    shots,
  );
  assert.equal(motion[0]?.paid, true);
  assert.equal(motion[0]?.provider, "seedance");

  // A wording change with a free system voice spends nothing.
  const wording = normalizeChangeCards(
    { cards: [{ shot_id: "shot_001", dialogue_after: "今天也照常营业。" }] },
    shots,
    snapshot.voices,
  );
  assert.equal(wording[0]?.paid, false);
});

test("the prompt tells the model what is already confirmed", () => {
  const prompt = buildChangeCardsPrompt({
    intent: "把第二个镜头的台词改口语一点",
    shots,
    candidates: [{ id: "preview-1", kind: "image_region", shot_id: "shot_001" }],
  });
  assert.match(prompt, /preview-1/);
  assert.match(prompt, /image_region/);
});

test("a card can carry a motion change for the shot's own still", () => {
  const cards = normalizeChangeCards(
    { cards: [{ shot_id: "shot_001", video_after: "让橘猫从画面左侧跑向右侧" }] },
    shots,
  );

  const card = cards[0];
  assert.ok(card);
  assert.deepEqual(card.changes, [
    { field: "video", before: "", after: "让橘猫从画面左侧跑向右侧" },
  ]);
});

test("a change the workspace cannot run is dropped and named", () => {
  const cards = normalizeChangeCards(
    {
      cards: [
        {
          shot_id: "shot_001",
          caption_after: "今天也照常营业",
          dialogue_after: "今天也照常营业。",
          image_prompt_after: "橘猫在雨中的街道",
        },
      ],
    },
    shots,
  );
  assert.equal(cards.length, 1);

  // The workspace cannot repaint a shot, so that change is dropped and the
  // user is told which capability is missing.
  const executable = executableCards(cards, { image_region: { enabled: false, reason: "没有配置改图供应商" } }, snapshot.voices);
  assert.deepEqual(executable.cards[0]?.changes.map((change) => change.field), [
    "caption",
    "dialogue",
  ]);
  assert.equal(executable.issues.length, 1);
  assert.match(executable.issues[0] ?? "", /image_region/);
  assert.match(executable.issues[0] ?? "", /没有配置改图供应商/);
});

test("a wording change without a voice for its language is dropped and named", () => {
  const cards = normalizeChangeCards(
    { cards: [{ shot_id: "shot_001", dialogue_after: "今天也照常营业。" }] },
    shots,
  );

  const executable = executableCards(cards, undefined, []);
  assert.equal(executable.cards.length, 0);
  assert.equal(executable.issues.length, 1);
  assert.match(executable.issues[0] ?? "", /音色/);
});

test("a request about every shot covers every shot", () => {
  const plan = planChangeCardsWithRules({
    intent: "把每个字幕都加上「新系统测试式样」",
    shots,
  });

  assert.equal(plan.ok, true);
  assert.equal(plan.cards.length, shots.length);
  assert.equal(plan.cards[0]?.changes[0]?.field, "caption");
});

test("a card carries the voice and the language of the wording it writes", () => {
  const cards = normalizeChangeCards(
    { cards: [{ shot_id: "shot_001", dialogue_after: "今天也照常营业。" }] },
    shots,
    snapshot.voices,
  );

  const card = cards[0];
  assert.ok(card);
  assert.equal(card.language, "zh");
  assert.equal(card.voiceId, "windows/Xiaoxiao");
});

test("an English line asks for an English voice", () => {
  const cards = normalizeChangeCards(
    { cards: [{ shot_id: "shot_001", dialogue_after: "Open today." }] },
    shots,
    [
      { id: "windows/Xiaoxiao", language: "zh" },
      { id: "windows/en-US-Jenny", language: "en" },
    ],
  );

  const card = cards[0];
  assert.ok(card);
  assert.equal(card.language, "en");
  assert.equal(card.voiceId, "windows/en-US-Jenny");
});

test("a card that changes no wording asks for no voice", () => {
  const cards = normalizeChangeCards(
    { cards: [{ shot_id: "shot_003", image_prompt_after: "修复角色手部变形" }] },
    shots,
    snapshot.voices,
  );

  const card = cards[0];
  assert.ok(card);
  assert.equal(card.language, undefined);
  assert.equal(card.voiceId, undefined);
});

test("the rules locate shots by their position and by the wording they quote", () => {
  assert.deepEqual(
    matchChangeShots("第二个镜头", shots).map((shot) => shot.id),
    ["shot_002"],
  );
  assert.deepEqual(
    matchChangeShots("第一个和第三个镜头", shots).map((shot) => shot.id),
    ["shot_001", "shot_003"],
  );
  assert.deepEqual(
    matchChangeShots("把「今天也营业。」这句改口语一点", shots).map((shot) => shot.id),
    ["shot_001"],
  );
});

test("a request that names no shot yields no card", () => {
  const plan = planChangeCardsWithRules({ intent: "随便改改", shots });
  assert.equal(plan.ok, false);
  assert.equal(plan.cards.length, 0);
  assert.equal(plan.issues.length, 1);
});

test("the model request carries the model, the token and the prompt", async () => {
  // A holder object rather than a plain variable: the assignment happens in a
  // callback, and TypeScript narrows a plain `let` to `null` after the
  // declaration, which makes every later read a type error.
  const seen: {
    value: { url: string; auth: string | null; body: Record<string, unknown> } | null;
  } = { value: null };
  const plan = await planChangeCardsWithModel(
    { baseUrl: "https://relay.example/v1/", apiKey: "sk-secret", model: "m-1" },
    { intent: "把第三个镜头的角色修一下", shots },
    {
      fetchImpl: async (url: string | URL | Request, init?: RequestInit) => {
        seen.value = {
          url: String(url),
          auth: new Headers(init?.headers).get("Authorization"),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        };
        return reply(
          JSON.stringify({
            cards: [{ shot_id: "shot_003", image_prompt_after: "修复角色手部变形" }],
          }),
        ) as never;
      },
    },
  );

  assert.ok(seen.value);
  assert.equal(seen.value.url, "https://relay.example/v1/chat/completions");
  assert.equal(seen.value.auth, "Bearer sk-secret");
  assert.equal(seen.value.body.model, "m-1");
  assert.equal(plan?.source, "model");
  assert.equal(plan?.cards.length, 1);
});

test("a request that picks shots by a word finds the shots carrying it", () => {
  const withAngel: CapsuleChangeShot[] = [
    { id: "shot_001", label: "Scene 1", caption: "看看小天使", dialogue: "看那是什么" },
    { id: "shot_002", label: "Scene 2", caption: "夜幕下的街道", dialogue: "风吹过" },
    { id: "shot_003", label: "Scene 3", caption: "天使掠过湖面", dialogue: "真美" },
  ];
  assert.deepEqual(
    matchChangeShots(
      "带天使的镜像统一加上「看看小天使」这样的字幕内容",
      withAngel,
    ).map((shot) => shot.id),
    ["shot_001", "shot_003"],
  );
});

test("a word no shot carries is named in the issue", () => {
  const plan = planChangeCardsWithRules({
    intent: "带天使的镜头统一加上「看看小天使」这样的字幕内容",
    shots,
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.cards.length, 0);
  assert.match(plan.issues[0] ?? "", /天使/);
});

test("a request that asks for a uniform wording covers every shot", () => {
  const plan = planChangeCardsWithRules({
    intent: "统一把字幕改成「新系统测试式样」",
    shots,
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.cards.length, shots.length);
});

test("the model path says why it could not plan", async () => {
  const offline: { value: string | null } = { value: null };
  const unreachable = await planChangeCardsWithModel(
    { baseUrl: "https://relay.example/v1", apiKey: "sk-secret", model: "m-1" },
    { intent: "把第三个镜头的角色修一下", shots },
    {
      fetchImpl: async () => {
        throw new Error("network down");
      },
      onFailure: (reason) => {
        offline.value = reason;
      },
    },
  );
  assert.equal(unreachable, null);
  assert.equal(offline.value, "unreachable");

  const errored: { value: string | null } = { value: null };
  const rejected = await planChangeCardsWithModel(
    { baseUrl: "https://relay.example/v1", apiKey: "sk-secret", model: "m-1" },
    { intent: "把第三个镜头的角色修一下", shots },
    {
      fetchImpl: async () => new Response("boom", { status: 500 }) as never,
      onFailure: (reason) => {
        errored.value = reason;
      },
    },
  );
  assert.equal(rejected, null);
  assert.equal(errored.value, "bad_response");

  const garbled: { value: string | null } = { value: null };
  const unreadable = await planChangeCardsWithModel(
    { baseUrl: "https://relay.example/v1", apiKey: "sk-secret", model: "m-1" },
    { intent: "把第三个镜头的角色修一下", shots },
    {
      fetchImpl: async () => reply("I am not sure what you mean.") as never,
      onFailure: (reason) => {
        garbled.value = reason;
      },
    },
  );
  assert.equal(unreadable, null);
  assert.equal(garbled.value, "unreadable_answer");
});

test("a model that cannot pick the shots says why", async () => {
  const plan = await planChangeCardsWithModel(
    { baseUrl: "https://relay.example/v1", apiKey: "sk-secret", model: "m-1" },
    { intent: "带天使的镜头统一加上字幕", shots },
    {
      fetchImpl: async () =>
        reply(
          JSON.stringify({
            cards: [],
            note: "字幕与对白里没有「天使」，认不出哪些镜头带天使。",
          }),
        ) as never,
    },
  );
  assert.ok(plan);
  assert.equal(plan.ok, false);
  assert.equal(plan.source, "model");
  assert.match(plan.issues[0] ?? "", /天使/);
});

test("what the studio says a shot shows reaches the prompt and the matcher", () => {
  const described = changeShotsFromSnapshot({
    ...snapshot,
    shots: snapshot.shots.map((shot) =>
      shot.id === "shot_002" ? { ...shot, image_prompt: "一只白天使飞过集市上方" } : shot,
    ),
  });

  const prompt = buildChangeCardsPrompt({ intent: "带天使的镜头", shots: described });
  assert.match(prompt, /白天使飞过集市上方/);
  assert.deepEqual(
    matchChangeShots("带天使的镜头", described).map((shot) => shot.id),
    ["shot_002"],
  );
});

test("a request that says every shot does not ask for a picture", () => {
  const every = planChangeCardsWithRules({
    intent: "每个镜头的字幕都加上「新系统测试式样」",
    shots,
  });
  assert.deepEqual(every.cards[0]?.changes.map((change) => change.field), ["caption"]);
});

test("the shot a request names is not a picture change it asked for", () => {
  // "第 1 个镜头" says which shot to change; the request asks for a subtitle.
  const captionOnly = planChangeCardsWithRules({
    intent: "第1个镜头的字幕统一加上「新系统测试式样」",
    shots,
  });
  assert.deepEqual(captionOnly.cards[0]?.changes.map((change) => change.field), ["caption"]);

  // A request that really asks for a picture keeps that field.
  const picture = planChangeCardsWithRules({
    intent: "把第三个镜头的角色修一下",
    shots,
  });
  assert.deepEqual(picture.cards[0]?.changes.map((change) => change.field), ["image_prompt"]);
});

test("a request that points at one shot is not a request about every shot", () => {
  assert.deepEqual(
    matchChangeShots("这个镜头看着都不错，把字幕改一下", shots).map((shot) => shot.id),
    [],
  );
  const plan = planChangeCardsWithRules({
    intent: "这个镜头看着都不错，把字幕改一下",
    shots,
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.cards.length, 0);
});

test("a path in the studio's description never reaches the prompt", () => {
  const withPath = changeShotsFromSnapshot({
    ...snapshot,
    shots: snapshot.shots.map((shot) =>
      shot.id === "shot_002"
        ? { ...shot, image_prompt: "D:\\capsule\\output\\shots\\shot_002.png" }
        : shot,
    ),
  });

  const prompt = buildChangeCardsPrompt({ intent: "带天使的镜头", shots: withPath });
  assert.doesNotMatch(prompt, /[A-Za-z]:\\|\/home\/|\/Users\//);
  assert.doesNotMatch(prompt, /shot_002\.png/);
});
