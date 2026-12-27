# 新增视频模型接入指南（对话式制作链路）

> 类型：参考
> 状态：活文档
> 最新核实：2026-12-27

本文总结「对话式制作」视频链路接入新视频模型时**必须打通与容易漏掉的环节**，以及 2026-12-27 真实生产排查得出的实测结论，供后续新增模型（以及排查同类问题）直接对照。链路为：桌面端锁定分镜 → capsule-cinema 影棚 → 本地网关适配层 → 远端 `/v1/videos`。

---

## 1. 接入清单（按调用顺序）

### 1.1 模型下发与报价错误透传
- 桌面端只使用服务端下发的视频引擎与模型，不要在客户端硬编码新模型名或占位默认值。
- 计划/报价失败时，只有**可解释的错误码**才透传给用户：桌面端 `desktop/src/main/video/capsule-create.ts` 的 `EXPLAINED_QUOTE_FAILURES` / `quoteFailureCode()`，以及 Dashboard 的 `ERROR_KEYS` 与 `locales/{zh,en}.json` 文案需要同步新增；其余错误回落 `QUOTE_UNAVAILABLE`。

### 1.2 时长能力必须写进引擎契约并全程透传
- 引擎时长范围定义在 `capsule-cinema/lib/config/video_engines.yaml`（`duration_range` / `allowed_durations` / `default_duration`）与 `capsule-cinema/lib/src/video_engines.py`；网关适配层 `lib/local_channels/minimax_gateway_video.py` 的 `_seconds()` 通过 `get_engine_spec(engine).validate_duration(value, model=model)` 校验。
- **场景 `duration` 必须从分镜一路传到请求体**：`VideoGenerator._generate_video_batch`（`audio_generator` 之后的 step 2.4）→ `GenerateAllVideosTool.generate` → 单镜工具 `_run` → 网关 `_seconds()`。漏传会静默回落到 `default_duration`：Hailuo 2.3 默认 6 秒档，实测成片 5.88s；补传后 10 秒档实测 **10.125s**（768x1364）。
- 新增模型先核对 `allowed_durations` 是否覆盖用户需求的目标秒数，再验证 `new_api_videos.build_payload` 输出的 `seconds` 字段。
- **提交前按引擎/模型约束拟合场景时长**：`VideoGenerator._fit_duration_for_engine` 会把低于模型下限的分镜抬到下限（例如 H3-Max 4s → 5s），并在配音长于分镜时把付费镜头请求时长抬到下一个合法档（H3/Seedance 连续档取 `ceil(配音+0.2)`；Hailuo 2.3 离散档 6→10），避免先付费生成再被发布校验打回。H3 网关适配器 `_H3GatewayTool._run` 也用 `model=selected_model` 复验并夹取。

### 1.3 分辨率按模型解析，不能用引擎并集
- 引擎目录里的 `resolutions` 是**该引擎键下所有模型的并集**。H3 网关键同时覆盖 H3（768P/2K）与 H3-Lite / H3-Max / H3-Highspeed（480P/768P），所以按并集末项取默认值会给 H3-Lite 选到它并不拥有的 2K 档。
- 模型级档位写在 `video_engines.yaml` 的 `model_resolutions` / `model_default_resolution`，由 `VideoEngineSpec.resolutions_for_model()` / `default_resolution_for_model()` 读取；网关适配器按**该模型**校验并夹取档位（`minimax_h3_gateway_video.py` 的 `_default_resolution` 与 `_run`）。
- 服务端可下发可选档位（`GET /api/llm/media/config` 的 `video.resolution`，设置项 `capsule_video_resolution`）；桌面端 `capsule_params.video_resolution` → 影棚 `resolve_video_resolution` → `flow` → `VideoGenerator` → 批量工具 → 引擎请求体。未下发时由引擎目录按模型决定（H3-Lite 480P、H3 2K）。
- 只有声明了 `resolutions` 的引擎才接收该参数（`video_generation_tool.py` 的 `_engine_accepts_resolution`），其余引擎按原行为忽略，避免把未知参数塞给不支持的适配器。

### 1.4 网关输出文件必须唯一命名
- 网关保存文件使用 `{engine}_{unix}_{uuid8}.mp4`（V1 在 `minimax_gateway_video.py`，H3 V2 在 `minimax_h3_gateway_video.py`）。只带秒级时间戳会让并发/同秒的多个镜头写入同一文件，后一个覆盖前一个，表现为「两个镜头共用同一段视频」。

### 1.5 静帧镜头走本地，不调用付费引擎
- 锁定分镜里标为 `video_generation_type: still_image` 的镜头由 `VideoGenerator._generate_still_videos` 用本地 FFmpeg（`ImageToVideoFallbackTool` 的 `static` 模式）生成 `scene_XX_still.mp4`，并从付费引擎的 `missing_indices` 排除；分镜编辑器/卡片用 `shot.kind` 展示「视频 / 静帧」标签（旧草稿无 `kind` 时兼容）。
- **静帧时长要取 `max(分镜 duration, 配音时长 + 0.2s)`**：配音长于视频会触发发布校验 `scene_audio_fits_video`（容差 0.35s）。配音在 step 2.1 已生成，调用 `generate_videos(..., audio_outputs=audio_outputs)` 即可探测。
- 画幅按 1080x1920 / 1920x1080 生成；最终拼接会统一到首个视频的分辨率（Hailuo 2.3 实测为 768x1364）。

### 1.6 字幕与配音文本来源（同一个字段两处消费）
- 桌面锁定分镜 `desktop/src/main/video/capsule-create-storyboard.ts` 的 `subtitleTextFor()` 从分镜描述中提取叠字文案，写入 `subtitle_text`：支持 `叠字：` / `文案：` / `字幕：` 前缀，带引号优先取引号内文本，否则取到句末标点，清理引号与句末句号，最多 30 字。
- 影棚 `post_processor.py` 取字幕文案的顺序：`subtitle_text` → `narration[:30]` → description 兜底并记日志；三者全空才跳过并警告。`generation_summary.subtitles_added` 以 `subtitled_video_result.summary.successful > 0` 为准。
- **注意**：TTS 读的也是 `narration / subtitle / subtitle_text`（`lib/src/utils/audio_generation_helper.py`）。如果 `subtitle_text` 回退成描述首句（含「9:16竖屏连续跟拍：」这类前缀），配音会变长甚至超过分镜，同时字幕内容也不是用户想看的文案。因此规划器描述建议始终使用 `叠字：` 或 `文案：` 前缀，接入新模型时先检查提取结果。

### 1.7 发布门禁与桌面端状态
- `scripts/validate_edit_plan.py` 检查 `scene_audio_fits_video`（error 级）等；`scripts/release_checkpoint.py` 输出 `release/release_checkpoint.json`（`status: pass | needs_review | blocked`、`release_ready`、`blockers`）。
- `scripts/run_video.py` 仅在 `result.success` 且 `deliverable is True` 时退出 0，否则退出 1。桌面端把 MCP 非零退出记成 job `unknown / RECONCILE_REQUIRED`，界面用警示气泡与对账横幅提示「核对产物 / 确认放弃」，不会直接展示成失败。
- `deliverable` 的判定：成片存在、编辑计划校验通过、本地视频 QA 通过，且 `release_checkpoint` 不是 `blocked`。`needs_review` 不阻断交付（`deliverable=true`、`run_status=deliverable`），同时输出 `release_review_required=true` 供上层提示待复核；通用路线不生成 `qa/video_quality_score.json` 时 checkpoint 固定落为 `needs_review`，属于正常可交付状态。只有 `blocked`（含 `blockers` 非空或 `quality_status=fail`）或缺少成片/QA/校验证据才退出 1。
- 排查「成片明明已生成，界面却显示结果未知」时，先看 `capsule-cinema/output/general_video_*/release/release_checkpoint.json` 的 `status` / `blockers` / `checks`，再看 `edit_plan.json` 的 `scene_map`（`video_duration` vs `audio_duration`）。

### 1.8 依赖与运行时边界
- capsule-cinema 使用 mcp 1.x（`lib/requirements.txt` 锁 `mcp>=1.30.0,<2`；`mcp.server.fastmcp.FastMCP`），rea-video 使用 mcp 2.x，两者各自独立 venv，不可混用。Windows 的 capsule-cinema venv 没有 pip，安装用 `uv pip install --python <venv python>`。

---

## 2. 常见故障 → 根因 → 定位

| 现象 | 根因 | 先看哪里 |
|---|---|---|
| 分镜要 10s，成片只有约 6s（5.88s） | 场景 `duration` 未透传到网关，回落到 `default_duration` | `video_generator.py` 的 scenes 构造、`video_generation_tool.py`、`minimax_gateway_video.py` 的 `_seconds()` |
| 静帧镜头也提交了 `/videos`，多扣一次费 | `still_image` 未被识别，走了付费引擎 | `video_generator.py` 的 `_is_still_scene` / still 索引排除 |
| 两个镜头成片完全一样 | 网关输出文件名同秒冲突被覆盖 | `minimax_gateway_video.py` 输出命名 |
| 所有镜头字幕被跳过 | 分镜缺 `subtitle_text`/`narration` 且 `post_processor` 两者都空即跳过 | `post_processor.py` 的 `add_subtitles`、桌面 `subtitleTextFor` |
| 字幕显示的是描述前缀（如「9:16竖屏连续跟拍…」） | 描述使用「文案：」但提取正则只认「叠字：」 | `capsule-create-storyboard.ts` 的 `OVERLAY_TEXT_PATTERN` |
| 发布校验失败 `scene_audio_fits_video` | 配音比场景视频长（TTS 读了过长文案，或静帧没按配音延长） | `qa/edit_plan_validation.json` 的 checks、`edit_plan.json` scene_map |
| 成片已生成但桌面端记 `unknown / RECONCILE_REQUIRED` | `release_checkpoint` 为 `blocked`，或缺成片/校验/本地 QA 证据，`run_video.py` 退出 1（2026-12-28 前的旧版影棚还会把 `needs_review` 当阻断，需更新组件） | `release/release_checkpoint.json` 的 `status` / `blockers` / `checks` |
| 报价失败只提示「暂不可用」 | 错误码未列入可解释清单 | 桌面 `EXPLAINED_QUOTE_FAILURES`、Dashboard `ERROR_KEYS` 与 locales |
| H3-Lite 请求被上游拒为「分辨率不支持」 | 默认档位取了引擎并集末项（2K），而该模型只有 480P/768P | `video_engines.yaml` 的 `model_resolutions` / `model_default_resolution`、`minimax_h3_gateway_video.py` 的 `_default_resolution` |
| 新模型下发后影 studio 报「网关没有该模型的渠道」 | 服务端 `h3.allowed_models` 未包含该模型 | 服务端设置 `capsule_h3_allowed_models`（缺省跟随当前 `video_model`） |

---

## 3. 新增视频模型自检清单

- [ ] 服务端下发引擎/模型，并确认 `duration_range` / `allowed_durations` / `default_duration` 与网关校验一致。
- [ ] 模型级分辨率档位写入 `model_resolutions` / `model_default_resolution`，并确认默认档属于该模型（不要用引擎并集末项）。
- [ ] 新模型在服务端无需改代码：白名单跟随当前 `video_model`，必要时用设置项 `capsule_h3_allowed_models` 覆盖。
- [ ] 场景 `duration` 透传链路有测试（参考 capsule-cinema 本地测试 `tests/test_video_duration_passthrough.py`）。
- [ ] 网关输出命名不冲突；真实拉取后 `ffprobe` 核对目标时长（Hailuo 2.3：6s 档 5.88s、10s 档 10.125s）。
- [ ] 静帧镜头不产生 `/videos` 请求，且静帧时长覆盖配音时长（本地测试 `tests/test_video_generator_still_scenes.py`）。
- [ ] 字幕与配音文本提取正确，字幕至少成功 1 个镜头（本地测试 `tests/test_subtitles_fallback.py`）。
- [ ] 计费可解释错误码在桌面、Dashboard、i18n 三处同步。
- [ ] 真实生产后检查：`logs/desktop.log` 里 `/videos` 提交次数、`release/release_checkpoint.json`、成片时长/分辨率/音轨、`work/videos/subtitled/`。

---

## 4. 2026-12-27 实测记录（Hailuo 2.3 / 对话式制作）

- 运行 `general_video_20261227_223343_781909`（job `ed9950c2`）：10 秒档实测 10.125s（768x1364）；仅 1 次 `/videos` 付费提交（41 次请求中含轮询与下载）；静帧本地生成 5.0s；字幕成功 2/2。
- 暴露的新阻断：scene 2 静帧 5.0s、配音 6.6s，`scene_audio_fits_video` 超 1.6s → `release_checkpoint: blocked` → `run_video.py` 退出 1 → 桌面端记 `unknown / RECONCILE_REQUIRED`。
- 对应修复：桌面端扩展文案提取（取到「新的一天，从从容启程」/「下一站，更靠近理想生活」），影棚静帧时长按配音延长（6.6s → 6.8s）。下一次真实生产需复核完整闭环。
- H3 / H3-Max 加固（2026-12-27，零额度测试）：H3-Max 模型级下限 5s 在网关适配器与视频生成器两处生效；H3 网关输出文件名加 uuid；付费视频镜头按配音时长预调请求时长（连续档/离散档分别处理）。H3 通路尚未做真实付费验证。
- H3-Lite 480P 补齐（2026-12-28，零额度测试）：分辨率改为按模型解析，H3-Lite 默认 480P（此前按引擎并集取 2K，模型并不拥有该档）；服务端 `h3.allowed_models` 改为跟随当前 `video_model`（设置项可覆盖），新增 H3 成员不再需要改服务端代码；桌面端支持服务端下发档位并透传到引擎。本地单测 24 项、服务端 31 项、桌面 32 项通过；**H3-Lite 真实付费出片未验证**。
- 通用路线交付判定修复（2026-12-28）：`general_video_20261228_053307_041851`（15 秒城市通勤，1 个付费镜头 + 1 个静帧）成片、`edit_plan_validation`、`local_video_qa` 均通过，checkpoint 为 `needs_review`（缺 `qa/video_quality_score.json`），旧版 `run_video.py` 将其当阻断 → 退出 1 → MCP `MCP_TOOL_FAILED` → 桌面记 `unknown / RECONCILE_REQUIRED`。已改为仅 `blocked` 阻断，`needs_review` 保持可交付并标记 `release_review_required=true`；影棚新增 `tests/test_run_video_delivery_status.py`。
