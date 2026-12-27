# 交接文档：图生视频资源边界与「真实视频 + 静帧」闭环（2026-12-26）

> 类型：交接 / 进度
> 状态：进行中（已完成链路修复与真实冒烟问题定位；新资源边界尚未落代码与文档）
> 最新核实：2026-12-26 11:08（北京时间）
> 面向：接手的 LLM / 实现者
> 适用仓库：`C:\workspace\Octop-electron`（桌面端 + 影棚 checkout）、
> `C:\workspace\octop_blender`（公共后台源）、生产机 `/opt/octop_server` 实际运行目录

---

## 1. 本轮要完成的任务与进度总览

| # | 任务 | 状态 | 说明 |
|---|---|---|---|
| 1 | 影棚读取 `capsule_params.image_engine / video_engine` 覆盖 | ✅ 完成（未提交） | 运行日志已证实命中 `gateway-minimax-hailuo-2.3` 与 `minimax-image-01` |
| 2 | 后台 media relay 增加 `/content` 下载路由与网关字段透传 | ✅ 完成并上线 | `octop_blender` `ced4d82f` 已 push；生产实际目录 `/opt/octop_server` 同步并本地提交 `837ad5a`（未 push），`octop.service` 重启后 health 200 |
| 3 | 桌面 relay 二进制下载 / loopback `/content` `与 child-env 媒体环境放行 | ✅ 完成（未提交） | 桌面端测试 34/34 通过 |
| 4 | 影棚并发下载同名覆盖修复 | ✅ 完成（未提交） | 文件名加入秒级时间戳 + 随机 8 位，测试通过 |
| 5 | 规划器限制单日 3 镜头（`MAX_SHOTS=3`） | ✅ 已升级为 T1 模型 | 已改为「视频镜头 6–10 秒 + ≤3 个 / 静帧镜头」，见 §5 T1 |
| 6 | 真机冒烟「15 秒城市通勤视频」 | ⚠️ 演示片已出（非影棚产物） | 手工复用 2 段真实视频 + 1 张静帧 + pyttsx3 旁白，15.0s 成片；影棚正式跑通仍需配额 |
| 7 | 把「单镜最低 6 秒 / 每日 3 镜头 / 15 秒 = 2×6s 视频 + 3s 静帧」写入规划与文档 | ✅ 完成（未提交） | T1 代码 + T3 文档（PRD §3.2.1、本文 §15.2） |
| 8 | 用已有真实视频 + 文生图静帧完成一个可用视频 | ✅ 完成（演示片） | `capsule-cinema/output/demo_城市通勤_15s/`，客户端可见；不声称通过 release checkpoint |
| 9 | （可选）新建符合新边界的 15 秒分镜规划 | ⏳ 待用户确认 | 新项目 `4e3dcd82` 仍是旧 3×5s 草稿 |

> 用户最新口径（2026-12-26）：
> 1. 图生视频单镜至少 6 秒；上游每天最多 3 个真实视频镜头。15 秒任务应规划为 **2 个 6 秒图生视频镜头 + 3 秒静帧**，不能拆成多段 2–3 秒镜头。
> 2. 当前既然已有可用视频，就用「文生图构建静态帧」补齐并完成一个可用视频，确认技术路线能闭环；必要时可新建分镜规划。

---

## 2. 已完成工作明细

### 2.1 影棚引擎覆盖（capsule-cinema，未提交）
- `lib/src/video_generation_config.py`：新增 `resolve_engine_overrides(...)`，读取 `capsule_params.image_engine / video_engine`。
- `scripts/run_video.py`：调用上述解析，覆盖默认引擎选择。
- 测试：`tests/test_engine_override_params.py`（5 项）+ `tests/test_produce_video_storyboard.py` 共 10/10 通过；真实运行日志已确认使用 `gateway-minimax-hailuo-2.3`、`minimax-image-01`。
- 注意：`capsule-cinema/.gitignore:90 /tests/*` 忽略了 tests 目录，新增测试文件未被 git 跟踪（见 §6）。

### 2.2 后台 media relay（已上线）
- `octop_blender` 提交 `ced4d82f` 已推送 `origin/develop` 并部署到 `/opt/octop_blender`。
- 发现生产 systemd 实际运行目录是 `/opt/octop_server`；已同步代码到该目录，`.venv/bin/python -m pytest tests/unit/api/test_runtime_media.py -q` → 8 passed；本地提交 `837ad5a`（仅服务器本地提交，未 push），重启 `octop.service`。
- 验证：`http://127.0.0.1:8088/videogen/api/health` 200；OpenAPI 已出现 `/api/llm/media/videos/{task_id}/content`。
- 修改点：`runtime_media.py` 新增 `/content` 下载路由、task_id 校验、网关请求字段透传、512MB 下载上限、`relay_requests_total` 指标修复；测试追加 4 项。

### 2.3 桌面端中继与内容下载（Octop-electron，未提交）
- `desktop/src/main/billing/relay-client.ts`、`service.ts`、`loopback-adaptor.ts`：`forwardMedia` 返回二进制 `Uint8Array`；`MEDIA_GET_RE` 支持 `/content`；测试覆盖 401、content 200、类型与字节比对。
- `desktop/src/main/billing/child-env.ts`：补全 `OVERRIDE_ENV_ALLOWLIST` 的媒体中继变量（`MINIMAX_IMAGE_USE_GATEWAY`、`MINIMAX_IMAGE_BASE_URL`、`MINIMAX_IMAGE_MODEL`、`MINIMAX_API_KEY`、`NEW_API_BASE`、`NEW_API_TOKEN`、`NEW_API_MINIMAX_VIDEO_MODEL`、`CAPSULE_CINEMA_DEFAULT_IMAGE_ENGINE`），允许 `NEW_API_TOKEN`/`MINIMAX_API_KEY` 作为任务票据；`child-env.test.ts` 已更新。
- 桌面 `tsc --noEmit` 通过；`node --test`（planner/capsule-create/production/conversation/child-env/loopback-adaptor）34/34 通过。

### 2.4 影棚下载文件名冲突修复（未提交）
- `lib/local_channels/minimax_gateway_video.py`：输出名改为 `{engine}_{int(time.time())}_{uuid.uuid4().hex[:8]}.mp4`，修复同一秒并发下载互相覆盖。
- 新增 `tests/test_gateway_video_unique_output.py`；`test_gateway_video_unique_output + test_engine_override_params + test_produce_video_storyboard` 共 11/11 OK。
- **历史遗留**：旧运行已发生覆盖，无法从磁盘恢复第三段独立视频（见 §4）。

### 2.5 规划器旧改动（未提交）
- `desktop/src/main/video/capsule-create-planner.ts`：`MAX_SHOTS` 30 → 3，提示词补充每日 3 镜头配额；新增 4 镜拒绝/3 镜通过测试。
- 该实现将被「视频镜头 6–10 秒 + 静帧镜头」新模型取代或扩展。

---

## 3. 真机运行进展（如实记录）

### 3.1 旧项目 `0ee2685b-3ffc-496f-846f-83a376f1e5c2`
- 新发现边界前的 6 镜头方案（2/2/3/3/3/2 秒，16:9）已真实跑完影棚流程：
  - 文生图：6/6 成功（`minimax-image-01`）。
  - 图生视频：3 次生成成功（`gateway-minimax-hailuo-2.3`），当日 3 镜头额度耗尽。
  - 其余 3 镜被静帧兜底（zoom/ken_burns fallback）。
- 产物目录：`C:\workspace\Octop-electron\capsule-cinema\output\general_video_20261226_104806_878288`。
  - 最终文件存在：`release\做一个15秒的城市通勤视频_20261226_105418.mp4`（2.5MB），但**不可交付**。
  - 真实失败原因（已核实 `qa/local_video_qa.json`）：`audio_not_silent` 不通过，`mean/max_volume_db = -91`（音轨静音）；同时成片时长 19.229s、非 15s。
  - 根因线索：`audio_generation_result` 非空字典但 `outputs` 全空，`audio_generated` 被 `bool(dict)` 误判为 true，导致 QA `expect_audio=true`。
  - 旧命名冲突导致实际磁盘只有 2 个不同画面的原始视频：
    - `work/videos/gateway-minimax-hailuo-2_3_1798253318.mp4`（5.875s，画面：晨光街道奔跑/公交）
    - `work/videos/gateway-minimax-hailuo-2_3_1798253512.mp4`（5.875s，画面：地铁车厢内景）
    - `storyboard.json` 中 s1、s2 指向同一个 `...1798253318.mp4`，`scene_00_trimmed.mp4` 与 `scene_01_trimmed.mp4` SHA256 相同；s4 指向 `...1798253512.mp4`。**即 3 个视频场景槽位，但仅 2 段独立画面。**
  - 文生图静帧 6 张均存在：`work/images/scene_00.png` ~ `scene_05.png`。
- 已按 UI 流程「核对产物 → 放弃未知任务」，旧项目两个 job 状态为 `blocked / RECONCILE_ABANDONED`，项目已解锁。
- 该产物未导出、不算成功。

### 3.2 新项目 `4e3dcd82-bce3-4c2b-ab88-9680aa09b73a`
- 当前草稿：3 镜 × 5 秒、16:9（LLM 真实规划已结算，0.911 积分）。
- 状态：已确认分镜，未开始生成视频，`jobs: []`。
- **按新边界不合规**（5 秒视频镜头低于 6 秒下限）；不应直接生产，需重新规划或改版。

### 3.3 运行中的开发版
- 之前通过 `C:/workspace/Octop-electron/desktop/src/scripts/dev-hot.ps1 -NoWatch -ElectronArgs '--remote-debugging-port=9222'` 启动，CDP 在 `127.0.0.1:9222`，停在项目 `4e3dcd82` 页面（交接时可能已变化，使用前自查）。
- CDP 临时脚本在 `C:/workspace/Octop-electron/.smoke/`（未跟踪；删除曾受本地安全策略阻止）。
- 后台任务记录：`bg_dcc9951a...` failed、`bg_db0bd688...` failed、`bg_034e6d58...` canceled（均为此前探索/构建类任务，未读结果）。

---

## 4. 当前阻塞与关键事实

1. **视频日配额已用尽**：2026-12-26 已消耗 3/3 次真实图生视频；在配额重置前不要再触发付费视频生成，否则会失败/浪费。
2. **旧项目实际只有 2 段独立真实视频**（s1/s2 同文件；第三段在旧命名冲突时被覆盖），但 3 个视频场景槽位与原 6 张文生图静帧均在磁盘上；需要如实向用户说明。
3. **规划器与影棚尚不支持静帧镜头语义**：
   - `Shot` 仅 `id/seconds/description`，无 `kind`（video/still）。
   - `lockedDocument` 把所有镜头写成 `video_generation_type: "image_to_video"`。
   - 影棚 `video_generator.py` 对所有场景调用视频引擎，失败后才走 zoom/ken_burns 静帧兜底；`post_processor` 会按分镜时长裁剪视频（5s 镜头会生成 6s 再裁剪，仍耗 1 次额度）。
4. **静帧兜底是否可交付**：`flow.py::_allows_static_video_fallback` / 交付承诺 `motion_led` 对静帧兜底敏感；若把静帧作为**显式规划镜头**（`still_image`，不经兜底）需要影棚显式跳过视频引擎并从文生图图片生成静态片段。
5. **音频 QA 误判**：`audio_generated` 目前取 `bool(audio_generation_result)`，空 outputs 也判 true；导致没有配音时 QA 仍要求非静音音轨。需改为检查实际音频输出（或显式设置无配音）。
6. **打包版限制**：打包版生产仍硬阻断 `TASK_BUDGET_UNAVAILABLE`；开发版可生产。不要绕过该保护。
7. **提交约束**：除非用户明确要求，不要 commit/push；若提交用 `git commit --no-verify`，不要 `make install-hooks`。避免在生产机跑前端构建。

---

## 5. 下一步任务（按顺序，含验收标准）

### T1. 升级分镜规划逻辑与共享类型（桌面端）
- 修改 `desktop/src/shared/capsule-conversation.ts`：`Shot` 增加 `kind: "video" | "still"`（保持 `id/seconds/description`）；同步类型与旧数据兼容策略。
- 修改 `desktop/src/main/video/capsule-create-planner.ts`：
  - `video` 镜头：`6 <= seconds <= 10`（Hailuo 2.3 能力边界 6–10s），且每份方案 `video` 镜头 ≤ 3（每日额度）；建议方案至少有 1 个视频镜头、总镜头数上限合理（例如 ≤ 6 或沿用可解释上限），合计 ≤ 300 秒。
  - `still` 镜头：`seconds > 0`，由文生图静帧补齐剩余时长，不占视频额度。
  - 提示词明确：不得规划 2–3 秒视频镜头；示例：15 秒 = 2×6s `video` + 1×3s `still`；输出 JSON 形状 `{"shots":[{"id":"s1","kind":"video","seconds":6,"description":"..."}]}`。
  - 解析校验新增失败码（如 `SHOT_KIND`、`SHOT_VIDEO_SECONDS`、`VIDEO_SHOT_COUNT`）；兼容旧草稿无 `kind` 时按安全策略归一（不能把 <6s 当视频）。
- 修改 `desktop/src/main/video/capsule-create-storyboard.ts`：`LockedScene.video_generation_type` 放宽为 `"image_to_video" | "still_image"`；`still` 镜头写 `still_image`。
- 更新/新增测试：`capsule-create-planner.test.ts`（15s→2×6+3 still、拒绝 5s 视频、拒绝 4 个视频镜头、仍可编辑等）、相关 locked document 测试。
- 验收：`desktop/src` 下 `node node_modules/typescript/bin/tsc --noEmit --pretty false` 通过；`node --test` 聚焦测试全过。

### T2. 影棚支持显式静帧镜头（capsule-cinema）
- `lib/src/runtime/general_video_crew/video_generator.py`：
  - 对 `video_generation_type == "still_image"` 的场景不调用视频引擎、不消耗额度；从已生成的场景图片用 `ImageToVideoFallbackTool` 以 `animation_type="static"` 生成对应时长静态片段（16:9 传 1920x1080、9:16 传 1080x1920，避免旧兜底输出 1080x1920 再被拉伸）。
  - 真实视频镜头仍走现有 `image_to_video` 引擎；`force_image_fallback` 路线保持原样。
- `lib/src/contracts/storyboard_contract.py` / 锁定分镜校验：确认 `still_image` 合法且 `duration > 0`。
- 修复 `audio_generated` 误判（`flow.py` 构建结果与 `_write_artifact_manifest`，以及 `run_video.py` 的 `expect_audio` 判定都只在有真实音频输出时为 true）。
- 补单元测试：静帧场景不触发视频引擎调用、静态片段时长/分辨率正确、混合分镜 summary 正确。
- 验收：聚焦 unittest 通过；不要真实调用付费视频引擎。

### T3. 把能力边界写入文档
- `C:\workspace\Octop-electron\docs\PRD.md`（§3.2 素材与视频）：新增小节，写明图生视频单镜 6–10 秒、每日 3 个真实视频镜头、静帧补齐规则、15 秒示例 2×6s+3s。
- `C:\workspace\Octop-electron\docs\capsule-conversation-implementation.md`：新增 `### 15.2 分镜规划的资源能力边界（2026-12-26）`，记录实现映射（`kind` → `video_generation_type`）与不变式；同时修正 §14.1 中"规划器只接收 1–30 镜"的过期口径，避免与现状矛盾。
- 可选：`docs/capsule-hailuo2.3-gateway-path.md` §4 补一句每日 3 镜头配额及规划影响；`AGENTS.md` 补工程约束。遵守「四个产品阶段不可改名/扩成五阶段」。
- 验收：文档内容与代码/测试口径一致。

### T4. 用已有视频 + 文生图静帧完成一个可用视频（路线闭环验证）
- 前提：今日视频额度 0 剩余；只复用既有 2 段独立真实视频（`...1798253318.mp4`、`...1798253512.mp4`，各 5.875s，需补齐到 6s 或说明实际时长）与已有文生图静帧 `work/images/scene_*.png`（或经用户同意再调用文生图生成新静帧，不要调用视频引擎）。
- 目标成片：16:9、约 15 秒、可播放 MP4（建议 2 段真实视频 + 1 段 3 秒文生图静帧；如需保留 3 个视频槽位，要如实处理重复画面问题）。
- 需通过影棚本地 QA 与 release checkpoint（修复音频误判或提供实际音频），并确认 `local_video_qa.json` / `release_checkpoint.json` pass；如走桌面端导出，遵守真实 UI/bridge 流程，不伪造项目 job/哈希。
- 产物若落在 `capsule-cinema/output/...`，交付时给出绝对路径与已验证证据；不要将静帧兜底产物谎称为真实运动成片。
- 若需要新的合规分镜规划（15s = 2×6s+3s）：需用户确认费用后通过真实 LLM 规划（当前新项目 `4e3dcd82` 的 3×5s 需弃用/重规划）。

---

## 6. 关键文件与命令

### 未提交改动（交接时核实）
- `Octop-electron`（develop，HEAD `05827c56`）：
  - M `desktop/src/main/billing/{child-env.ts,child-env.test.ts,loopback-adaptor.ts,loopback-adaptor.test.ts,relay-client.ts,service.ts}`
  - M `desktop/src/main/video/{capsule-create-planner.ts,capsule-create-planner.test.ts}`
  - ?? `.smoke/`
- `capsule-cinema`（detached HEAD `55bf4b8`）：
  - M `lib/local_channels/minimax_gateway_video.py`
  - M `lib/src/video_generation_config.py`
  - M `scripts/run_video.py`
  - ?? `.uv-cache/`
  - 新增测试文件存在但被 `.gitignore:90 /tests/*` 忽略：`tests/test_gateway_video_unique_output.py`、`tests/test_engine_override_params.py`。

### 常用验证命令
- 桌面类型检查：
  `Set-Location C:/workspace/Octop-electron/desktop/src; node node_modules/typescript/bin/tsc --noEmit --pretty false`
- 桌面聚焦测试：
  `Set-Location C:/workspace/Octop-electron/desktop/src; node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test main/video/capsule-create-planner.test.ts main/video/capsule-create.test.ts main/video/capsule-create-production.test.ts main/video/capsule-conversation.test.ts main/billing/child-env.test.ts main/billing/loopback-adaptor.test.ts`（此前 34 pass）
- 影棚聚焦测试：
  `Set-Location C:/workspace/Octop-electron/capsule-cinema; .venv/Scripts/python.exe -m unittest tests.test_gateway_video_unique_output tests.test_engine_override_params tests.test_produce_video_storyboard -v`（此前 11 OK）
- 生产机检查（SSH `ssh -p 13122 -o BatchMode=yes root@ocdev.aixifs.com`）：
  - 服务：`octop.service`，WorkingDirectory `/opt/octop_server`，端口 8088
  - 健康：`http://127.0.0.1:8088/videogen/api/health`
  - 公网后端：`https://ocbot.aixifs.com/videogen`

### 关键路径
- 旧产物：`C:\workspace\Octop-electron\capsule-cinema\output\general_video_20261226_104806_878288`
  - `storyboard.json`、`qa/local_video_qa.json`、`release/release_checkpoint.json`
  - 真实视频：`work\videos\gateway-minimax-hailuo-2_3_1798253318.mp4`、`...1798253512.mp4`
  - 文生图静帧：`work\images\scene_00.png` ~ `scene_05.png`
- 项目状态：`C:\workspace\Octop-electron\.octop\users\u-d5b30d6e3227e48f\video-jobs\40a967e76486c112\capsule-create\`
  - 旧项目 `0ee2685b-...json`，新项目 `4e3dcd82-...json`
- 规划/生产桥：`desktop/src/main/video/capsule-create-planner.ts`、`capsule-create-storyboard.ts`、`capsule-create-production.ts`、`desktop/src/shared/capsule-conversation.ts`
- 影棚执行：`capsule-cinema/lib/video_workflows/general_video/flow.py`、`lib/src/runtime/general_video_crew/{video_generator,post_processor}.py`、`lib/custom_tools/video_processing/image_to_video_fallback_tool.py`、`scripts/local_video_qa.py`、`scripts/release_checkpoint.py`

---

## 7. 接手注意事项
- **不要**在今日视频配额恢复前调用 `gateway-minimax-hailuo-2.3` / 任何付费视频生成；不要绕过配额或把静帧兜底检测关掉充数。
- **不要**把旧项目 `general_video_20261226_104806_878288` 的 19.229s 静音成片当作成功交付。
- 旧运行中 3 次视频调用实际只剩 2 个不同文件，交付/汇报必须如实说明，不要宣称有 3 段独立真实视频。
- 真实冒烟与付费调用需用户授权；规划 LLM 调用与生图也会产生小额费用，先确认再触发。
- 文档权威口径：产品需求在 `docs/PRD.md` 与专题 PRD；工程约束在 `AGENTS.md`；四阶段模型不可改名/扩成五阶段。
