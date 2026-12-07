# P0A 接口与代码审查记录

更新时间：2026-12-02  
审查基线：Octop-electron/develop @ `53ed4000f9dd6ddda2abb1ece3b817697618300c`

## 1. rea-video

已确认：

- `rea_video/api.py` 是 CLI 与 MCP 共用的唯一接口契约来源。
- `scripts/rea_video_mcp.py` 使用 stdio MCP，工具注册依据 `api.OPERATIONS` 动态生成；具体操作数随锁定源码版本变化。
- 返回统一信封：成功为 `{ok, op, data}`，失败为 `{ok, op, error:{code,message}}`。
- 长拆解采用 `start_breakdown` 返回 `job_id`，再由 `get_job` 轮询；不应在 Octop 中用长超时同步等待。
- 本次核对的 `rea_video/api.py` 源码快照中，`api.OPERATIONS` 当前登记 19 个操作，涵盖拆解、任务管理、拆解包读取、复核/纠错、复刻方案、模型和偏好。操作集合以锁定版本的源码注册表为准；后续审查应从 `api.OPERATIONS` 读取/计算数量，不把 19 写成固定接口契约。
- `rea_video/stepcache.py` 对 stems、ASR、OCR 三个高耗时步骤提供可失效缓存。
- `rea_video/integrations/capsule_cinema.py` 已存在交接适配方向。

Octop 现状（以现有 `docs/rea-video-integration-parameters.md` 为准）：

- Octop 当前已接入：`start_breakdown`、`get_job`、`capabilities`；其他操作按 `api.OPERATIONS` 与 Octop 的调用映射逐项核对，不用固定数量描述差距。
- 现有 Octop 外部应用 MCP 管理器已经支持 stdio、会话复用、超时和通用 `tools/call`，应优先扩展现有桥，不另造协议客户端。
- 集成时必须把输出目录、缓存目录和组件运行时路径改为 Octop 受控目录，不能继续默认写入组件仓库目录。

结论：rea-video 已具备可复用的正式集成面，当前专项重点是路径/运行时隔离、版本锁定、取消与结果读取补齐，而不是重写 API 或 MCP。

## 2. capsule-cinema

已确认：

- `package.json` 版本为 `2.0.0)，Node 要求 `>=20.0.0)，许可证为 Apache-2.0。
- `index.js` 是 OpenClaw Skill 主入口，负责把工作流路由到仓库内 Python 脚本，并对环境变量做白名单传递。
- 已有工作流入口包括完整视频、仅分镜、拼接、反馈/局部返工和视频转配方。
- `index.js` 可以收集工作区中的 storyboard、图片、镜头视频和最终视频等产物。
- 已核验的 Capsule Cinema 仓库中不存在 `scripts/mcp_server.py`，也没有可直接使用的现成 MCP stdio 服务；不得把该路径配置为内置 MCP 入口。统一 MCP 调用需要由 Octop 侧增加轻量适配层，或先确认并调用其真实 CLI/Node 入口。

结论：

- Capsule 当前应先按“独立 CLI/Node 入口”审查和调用。
- 如果 Octop 需要统一 MCP，需要增加一个位于 Octop 组件管理范围内的轻量适配层，或调用现有 Node 入口；适配层不得把核心工作流复制进 Octop。
- 适配层必须明确工具名、参数、工作区、产物清单、进度、取消和错误映射。
- 在确认入口前，不应把 Capsule 配置成 `python scripts/mcp_server.py`，也不应把它包装成 DLL。

### 内置 external-apps 预设边界

- 内置预设仅保留 rea-video 的旧版手工安装回退：探测历史上的 `D:\\rea-video`、`C:\\rea-video` 克隆目录。它不是绿色版受管组件路径，也不代表首次安装或便携部署方案。
- 受管组件路径只从注入的版本清单经 `managed-components.ts` 解析，统一以 Octop 应用数据目录为根；不得把受管路径追加到旧盘符候选列表。
- Capsule Cinema 暂不注册为内置 MCP 预设。当前仓库没有 `scripts/mcp_server.py`；Octop 侧适配层及真实调用契约确认后，才可新增对应预设。
- 已保存的用户手工 external-apps 配置仍由现有配置存储、验证和调用流程处理；本次只收紧内置预设，不迁移或删除用户配置。

## 3. Octop 可复用基础设施

当前 develop 已有：

- `docs/desktop-external-apps-mcp.md)：外部应用配置、stdio JSON-RPC、会话复用、超时和动作行。
- `docs/rea-video-integration-parameters.md`：rea-video 操作参数与接入差距；操作集合及数量应以对应版本 `rea_video/api.py` 的 `OPERATIONS` 为准。
- `docs/desktop-component-download-post-deploy-check.md`、`docs/desktop-runtime-layered-download-*.md`：组件下载/运行时分层设计。
- `docs/windows-green-directory.md`、`docs/windows-minimal-download-plan.md`：绿色目录和最小下载规划。

本专项应补齐组件清单、SHA-256、健康检查、Capsule 适配协议和真实 Windows 验收，不重复建设已有的通用 MCP 客户端和下载器能力。

## 4. P0A 输出与下一步

已完成事实核验。下一步按顺序：

1. 将 rea-video 的 3 个已接操作迁移到受控工作目录并做真实 MCP stdio 测试。
2. 选定 Capsule 的稳定调用入口，写出适配层接口，不先假设其已有 MCP。
3. 将两个组件的版本、入口、运行时和校验值写入 Octop 的组件清单；rea-video 的操作数从锁定版本源码读取，Capsule 的 MCP 适配层尚待实现。
4. 在 Windows 普通用户权限下验证中文路径、移动目录、取消和结果回传。

## 5. 第二批：受管 rea-video 注册入口

已核对 `ExternalAppManager` 的生产构造点位于 `desktop/src/main/index.ts`；`appDataDir` 已在该作用域可用。当前以可选的 `ManagedComponentRegistry` 注入 manager，并提供 `listManagedComponents()` 查询受管组件状态。

- rea-video manifest 锁定仓库、源码 commit、版本、MCP 脚本入口和 Python runtime。
- 管理器按 manifest 与 `appDataDir` 生成 MCP 配置：Python runtime 为 command，`scripts/rea_video_mcp.py` 为参数，工作目录位于版本目录。
- 受管配置与已保存的用户 external-apps 分开；`list()`、`save()`、`remove()` 和既有 MCP 会话管理不变。
- 文件未安装时返回 `missing` 状态、缺失路径和 manifest 派生配置，不回退到 C:/D:。Capsule Cinema 未注册。
- 当前没有新增 renderer IPC；后续如需界面展示/安装，需要单独设计状态 IPC 和安装流程。本批不包含下载器。

