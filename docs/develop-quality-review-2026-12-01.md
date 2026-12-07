# develop 代码质量评估 · 2026-12-01

> 类型：参考
> 状态：活文档
> 最新核实：2026-12-01
> 评估基线：`zhuimeng2026-hub/Octop-electron` 的 `develop@bf0ae3c806db7c159b33fb148c6c6b7b8a490fbc`

本轮抽查 OAuth、Electron 桥、绿色包、运行时分层下载、素材与视频任务、发布验证。代码已有后端 OAuth 一次性兑换、隔离授权窗、渲染任务按服务与账号跨重启恢复、发布候选按完整 SHA 对证等基础。主要风险集中在组件之间的接线、并发和实际交付包。适合分批修复并逐项验收。

## 第三阶段 · 登录之外的代码质量

| 优先级 | 发现 | 建议及验证 |
|---|---|---|
| P1 | [绿色包打包](../utils/build-exe.ps1#L129-L173) 会重建 Electron 壳，Dashboard 静态产物的前置检查只要求 `index.html` 存在。壳与 Dashboard 可能来自不同的提交，产物仍可打出。现有 [发布预检](../utils/release_preflight.py#L122-L153) 校验测试报告与候选 SHA，并不读取 Windows 绿色包内部的构建来源。 | 在前端构建阶段生成可核对的候选 SHA 与资产清单，打包阶段对齐壳和 Dashboard，并把包摘要绑定候选证据。验证旧 Dashboard 搭配新壳时打包立即失败，同源资产成功。构建与检查放在前端和打包环境。 |
| P1 | [桌面 M1 CI](../.github/workflows/m1-desktop-smoke.yml) 目前覆盖多平台类型检查、Node 单测和 Dashboard 生产构建。缺少启动 Windows 绿色候选包、执行实际 preload 与显示登录窗的烟测。认证源文件也未列入该工作流的路径触发范围。 | 给 Windows 候选包增加无真实账号的运行烟测，验证 preload 单次暴露、远程连通性提示、本地素材入口与授权窗打开。把直接影响登录合同的文件纳入相应路径触发。快登、扫码和账号数据仍由 [T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验) 独立核验。 |
| P1 | [分片 RuntimeManager](../desktop/src/main/runtime/manager.ts#L120-L182) 的安装去重在加载 manifest 之前检查，在等待之后才登记。并发请求可能都进入安装，已登记时的后续请求则提前返回成功。状态快照按 part ID 判断已安装，未核对该 ID 对应的版本与校验值。此项针对通用分片管理器，视频环境有自己的 [就绪判据](../desktop/src/main/video/environment.ts#L74-L97)。 | 同一组件请求共享同一个安装结果，快照匹配当前 manifest 的安装记录。验收覆盖同时触发、失败重试和相同组件 ID 升级。保留启动时的基本框架与按需下载策略。 |
| P1 | [视频任务懒加载](../desktop/src/main/video/job-manager.ts#L255-L262) 在等待磁盘读取前标记该账号已加载。并发读取可能先得到空任务列表，读取或中断状态回写发生异常时，本进程也可能不再尝试加载。当前 [任务存储](../desktop/src/main/video/job-store.ts#L45-L93) 已具备恢复中断任务的基础。 | 让同一账号等待同一个加载结果，成功后再记为已加载，失败后允许重试。验收用两个并发请求读到同一任务列表，再模拟首次加载失败后成功恢复，校验账号隔离。 |
| P2 | [Login 页面](../dashboard/src/pages/Login/index.tsx#L95-L140) 初始化时吞掉状态请求异常，界面按空提供方渲染。远程后台暂时不可达和管理员未启用微信可能表现相同，登录按钮消失后用户没有重试入口。 | 区分加载、远程不可达和未配置，补「重试」与明确的文案。测试模拟状态请求先失败再恢复，确认按钮重新出现，同时保留首次安装的 setup 流程。 |
| P2 | [Electron 主模块](../desktop/src/main/index.ts) 把启动、协议转发、IPC 注册、更新、会话和主窗口拼在一起，超过 1,700 行。现有视频和素材桥已有独立注册模块，可作为拆分参照。 | 在登录修复后按功能边界逐步提取注册逻辑，先处理授权相关 IPC，再考虑高频改动区。每批验证调用方、窗口来源和应用启动行为。 |

远端微信重新授权与旧有本地账号自动续期是不同需求。现有 [B-005](./backlog.md#b-005--桌面端会话续期blob--stream--probe-三条路径接上续期) 跟踪本地账号三类请求的续期缺口，绿色执行版的外部 HTTPS 登录按 [PRD S7](./PRD.md#411-禁用本机后台s7的执行口径) 处理。

## 验证记录

| 检查 | 结果 |
|---|---|
| `desktop/src` 内 Node 聚焦 SSO 测试 `main/sso/desktop-sso.test.ts`、`main/sso-validation.test.ts` | 17 通过 |
| `uv run --locked pytest -q tests/unit/auth/test_wechat_open_adapter.py` | 12 通过。首次依赖构建缺少 clang，改用已安装的 gcc 后完成 |
| `uv run --locked pytest -q tests/integration/test_auth_oauth.py tests/unit/test_docs_stale_path_references.py` | 合计 306 通过，有两条依赖弃用警告 |
| `desktop/src` 内 Node 聚焦 `main/runtime/manager.test.ts`、`main/video/job-manager.test.ts` | 使用锁文件对应的 `adm-zip@0.6.1`，14 通过。覆盖就绪辅助判断、任务字段、账号隔离和重启后中断任务恢复 |
| Windows 候选包、已登录 Windows 微信、远端真实 HTTPS 回调 | 尚未执行。以 [T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验) 记录实测 |
| 全仓测试及发布验证 | 此轮为文档评估，执行了上列聚焦测试 |

## 断点继续

1. [第一阶段](./wechat-open-login.md#第一阶段--免扫码可行性) 固定评估基线，核实电脑微信确认、官方二维码回退和远程后台 OAuth 的关系。
2. [第二阶段](./wechat-open-login.md#第二阶段--登录代码质量与修复顺序) 记录两个快登阻断点、授权窗改进和 Windows 真机验收。
3. 本阶段完成外围代码抽查。后续改代码时，先处理第二阶段的两个 P0 并在绿色候选包实测，再补构建产物和候选包验收。分片并发和视频任务恢复可以各开一批。

截至本报告，登录、构建、分片与渲染改进均处于评估阶段。
