# P0A 接口与代码审查记录

更新时间：2026-12-02  
审查基线：Octop-electron/develop @ `53ed4000f9dd6ddda2abb1ece3b817697618300c`

## 1. rea-video

已确认：

- `rea_video/api.py` 是 CLI 与 MCP 共用的唯一接口契约来源。
- `scripts/rea_video_mcp.py` 使用 stdio MCP，工具名与 `api.OPERATIONS` 一一对应。
- 返回统一信封：成功为 `{ok, op, data}`，失败为 `{ok, op, error:{code,message}}`。
- 长拆解采用 `start_breakdown` 返回 `job_id`，再由 `get_job` 轮询；不应在 Octop 中用长超时同步等待。
- 当前契约共 17 个操作，包含拆解、任务管理、拆解包读取、复核/纠错、复刻方案、模型和偏好。
- `rea_video/stepcache.py` 对 stems、ASR、OCR 三个高耗时步骤提供可失效缓存。
- `rea_video/integrations/capsule_cinema.py` 已存在交接适配方向。

Octop 现状（以现有 `docs/rea-video-integration-parameters.md` 为准）：

- 已接入：`start_breakdown`、`get_job`、`capabilities`。
- 尚未提供用户入口：`probe_video`、`cancel_job`、`get_breakdown`、`list_pack`、`get_pack`、复核/纠错和复刻方案等 14 个操作。
- 现有 Octop 外部应用 MCP 管理器已经支持 stdio、会话复用、超时和通用 `tools/call`，应优先扩展现有桥，不另造协议客户端。
- 集成时必须把输出目录、缓存目录和组件运行时路径改为 Octop 受控目录，不能继续默认写入组件仓库目录。

结论：rea-video 已具备可复用的正式集成面，当前专项重点是路径/运行时隔离、版本锁定、取消与结果读取补齐，而不是重写 API 或 MCP。

## 2. capsule-cinema

已确认：

- `package.json` 版本为 `2.0.0)，Node 要求 `>=20.0.0)，许可证为 Apache-2.0。
- `index.js` 是 OpenClaw Skill 主入口，负责把工作流路由到仓库内 Python 脚本，并对环境变量做白名单传递。
- 已有工作流入口包括完整视频、仅分镜、拼接、反馈/局部返工和视频转配方。
- `index.js` 可以收集工作区中的 storyboard、图片、镜头视频和最终视频等产物。
- 仓库根目录及已核验路径中没有 `scripts/mcp_server.py`；不能假设 Capsule 已提供与 rea-video 相同的 MCP stdio 服务。

结论：

- Capsule 当前应先按“独立 CLI/Node 入口”审查和调用。
- 如果 Octop 需要统一 MCP，需要增加一个位于 Octop 组件管理范围内的轻量适配层，或调用现有 Node 入口；适配层不得把核心工作流复制进 Octop。
- 适配层必须明确工具名、参数、工作区、产物清单、进度、取消和错误映射。
- 在确认入口前，不应把 Capsule 配置成 `python scripts/mcp_server.py`，也不应把它包装成 DLL。

## 3. Octop 可复用基础设施

当前 develop 已有：

- `docs/desktop-external-apps-mcp.md)：外部应用配置、stdio JSON-RPC、会话复用、超时和动作行。
- `docs/rea-video-integration-parameters.md`：rea-video 17 个操作及当前接入差距。
- `docs/desktop-component-download-post-deploy-check.md`、`docs/desktop-runtime-layered-download-*.md`：组件下载/运行时分层设计。
- `docs/windows-green-directory.md`、`docs/windows-minimal-download-plan.md`：绿色目录和最小下载规划。

本专项应补齐组件清单、SHA-256、健康检查、Capsule 适配协议和真实 Windows 验收，不重复建设已有的通用 MCP 客户端和下载器能力。

## 4. P0A 输出与下一步

已完成事实核验。下一步按顺序：

1. 将 rea-video 的 3 个已接操作迁移到受控工作目录并做真实 MCP stdio 测试。
2. 选定 Capsule 的稳定调用入口，写出适配层接口，不先假设其已有 MCP。
3. 将两个组件的版本、入口、运行时和校验值写入 Octop 的组件清单。
4. 在 Windows 普通用户权限下验证中文路径、移动目录、取消和结果回传。
