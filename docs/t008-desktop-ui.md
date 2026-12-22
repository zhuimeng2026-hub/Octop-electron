# T-008 R2 独立 UI 导航线任务书

> 目的：为桌面极简壳补齐微短剧导航和审核态，不进入 A（内容/账号）或 B（主进程/媒体生产）分工。本文只描述可由另一位 UI 开发者独立认领的前端线；现状能力以代码为准，提案不得写成已实现能力。

## 现状核对与调度

2026-12-22 核对 GitHub develop 的 7a2f65a9。开工以最新 origin/develop 为准，勿从落后的本地 develop 或首轮工作树起步。

- 完整版 sidebarNav.tsx 已有 nav.microDrama（微短剧），routes/index.tsx 已注册 /micro-drama 和 /micro-drama/review，后者直达审核。极简版独立渲染 DesktopMinimalNav，缺入口，useDesktopMinimalMode 也未放行这两条路径。
- 旧 feature/t008-integration 涉及完整侧栏、A 的页面、B 的主进程和 docs/todo.md。由集成人先列出需保留的差异，分别交 A、B 对照吸收，避免把旧分支整体覆盖到 R2。它与后续 feature/t008-r2-integration 分开管理。
- 华为笔记本 A4–A8、台式机 B4–B8 继续按 docs/todo.md 执行。仅新增一个 C 会话，可在任一机器另开工作树。没有空闲会话时排队，先完成原任务。

## 认领方式（可复制）

```text
你负责 Octop-electron T-008 R2 C 组。先读 docs/todo.md 的 R2，核对远端分支和 docs/progress/T008-C.md 认领记录。从最新 origin/develop 新建独立工作树和 feature/t008-r2-desktop-ui。只改 DesktopMinimalNav.tsx、useDesktopMinimalMode.ts、各自同名测试和 C 进度文件。复用 nav.microDrama 增加一个入口，点击打开 /micro-drama，放行该路径和 /micro-drama/review，两页共用选中态。保留原默认首页。不动完整侧栏、语言包、路由表、短剧页面、配音和主进程。只在 dashboard 执行 npx tsc -b，记录结果，提交本组文件并提 PR 到 develop 待审，不自动合并。
```

建议开工：

```powershell
git fetch origin
git worktree add ..\Octop-electron-t008-desktop-ui -b feature/t008-r2-desktop-ui origin/develop
Set-Location ..\Octop-electron-t008-desktop-ui
```

若远端分支、同名工作树或认领记录已存在，先核对负责人，不重复认领。首次只向 docs/progress/T008-C.md 记录设备、基线 SHA、分支、负责人和阶段，推送该分支可见后开工。若推送发生竞争，停止重复认领，不强推。阶段结束补充提交、编译结果、阻塞和下一步。

## 文件边界与共享文件归属

本线可改：

- `dashboard/src/layouts/MainLayout/DesktopMinimalNav.tsx`
- `dashboard/src/layouts/MainLayout/DesktopMinimalNav.test.tsx`
- `dashboard/src/hooks/useDesktopMinimalMode.ts`
- `dashboard/src/hooks/useDesktopMinimalMode.test.tsx`
- `docs/progress/T008-C.md`（C 独占）

路由表、语言包、docs/todo.md 均只读。

共享文件单人归属和等待条件：

| 文件/区域 | 归属 | 本线规则 |
|---|---|---|
| `dashboard/src/pages/MicroDrama/**`、其 hooks、页面业务和直接测试 | A：`feature/t008-r2-content` | 不改；需要业务 label、状态或 action 时先等 A 提供稳定 key/props |
| `dashboard/src/utils/desktopBridge.ts` | A | 不改；只调用现有公开 API，不扩展 bridge 契约 |
| `desktop/src/main/micro-drama/**`、main/preload、媒体队列/工具 | B：`feature/t008-r2-production` | 不改、不绕过 IPC |
| `desktop/src/shared/ipc-contract.ts` | B | 不改；新增能力须等 B 合并并由集成任务处理 |
| `dashboard/src/layouts/sidebarNav.tsx` | R2 现有完整版 owner | C 禁止修改|
| `dashboard/src/layouts/Sidebar.tsx`、`SidebarNavCustomizer.tsx`、`sidebarNavStorage*` | `feature/t008-integration` / 完整侧栏 owner | C 禁止修改；只消费已存在的导航定义 |
| `dashboard/src/layouts/MainLayout/**` 中非 `DesktopMinimalNav*` 文件 | 主布局 owner | 不改；若必须改，先暂停并取得明确认领 |

## C 组实施范围

在“开始制作”中将微短剧放在视频制作之后、本机素材库之前。只加一个按钮，使用现有翻译和不同于视频制作的图标。点击进入 /micro-drama，保留默认首页 /local-video-wizard。审核页从业务流程或深链接进入。缺少既有路由或翻译时记录基线差异并交 A 处理。

### 子页高亮与启动重定向

- `isDesktopMinimalPath` 应覆盖首页、资源库、视频工具及两条微短剧路径；查询串和尾斜杠按现有路由规范处理。
- 当前路径是微短剧子页时，极简壳不得因 `useDesktopMinimalLanding` 再次 replace 到首页。
- `useDesktopMinimalLanding` 是一次性冷启动/刷新落地检查：桥首次就绪时若当前路径不是允许路径才 replace；成功落地后不应在每次点击或普通子页导航时再次重定向。
- 导航高亮应按“当前路径属于该入口的子树”判断（精确路径仍适用于互不嵌套的入口），避免编辑、审核、交付子页全部高亮成错误项。
- action 行不应出现 `aria-current="page"`；路由行应有可访问名称和唯一 `aria-current`。

## 后续任务（本轮不认领）

| 顺序 | 负责人和前置条件 | 交付与验收 |
|---|---|---|
| D1 | C 合入，A 释放语言包，完整侧栏差异已处理，由一人负责 MainLayout、极简导航和语言包 | 接入修改配音的现有弹窗及回调，点击不改变路由。创作工作台放短剧制作和视频制作，资源管理放素材管理，视频工具放视频拆解、重新渲染、修改配音，系统管理放环境检测和外部应用。账号固定底部，验证小窗口可滚动。 |
| D2 | A 合入后由页面负责人独占 MicroDrama，可与 D1 并行，语言包由 D1 统一合入 | 首页提供新建单集、新建系列、继续制作。最近项目显示进度和审核状态，恢复到当前账号上次编辑的剧集与阶段。 |
| D3 | D2 与 B 接口稳定后由页面负责人接续 | 项目设定 → 剧本创作 → 角色与场景 → 分镜设计 → 视频生成 → 审核与导出。左侧项目树、中间编辑和 AI 对话、右侧预览。先映射现有项目与规格、内容编辑、审核签核三页。改版使旧签核失效，按 R2 区分样片与量产，真实质检和签核通过后方可交付。 |
| D4 | 两类项目的账号、存储、恢复协议确认后单独立项 | 统一“我的项目”，按类型回到原工作区，验证切换账号无串读。此前不放空入口。 |

所有后续功能均为提案。模拟结果须标注，不能代替实际产物或计费凭证。

## 门禁与验收

门禁只做最小前端检查：`cd dashboard; npx tsc -b`。本机不跑测试，测试用例和真机检查交专业机执行，不改后端，不调用真实供应商，不提交伪造产物。

验收清单：

- 极简壳能看到唯一微短剧入口，原有工具行为不变，冷启动、刷新、桥延迟注入时均验证两条路径，普通浏览器行为不变。
- 两条经代码核实的微短剧页面路由可导航，且启动时不会被重定向回 `/local-video-wizard`。
- 默认首页、短剧主页、审核页、资源库、视频环境的高亮状态正确；子页只高亮所属入口。
- `DesktopMinimalNav.test.tsx` 覆盖入口、`aria-current` 和 action；`useDesktopMinimalMode.test.tsx` 覆盖两条路径和 landing 不重定向。
- 无新增 IPC 字段、无 fake job/output/preview/deliver 结果；现有未接入能力有清楚文案。
- 回报改动文件、核实的两条实际路径、typecheck 命令结果和未验证项。

## 回退与集成顺序

本线只需回退独立分支或撤销该分支提交即可，不回退 A/B 分支。若发现路径、key 或 bridge 契约不稳定，停止扩展，保留已验证的导航修复并记录阻塞点。联调前先核对与 A/B 业务文件的差异；集成顺序为 B → A → 本 UI 线（每步先解决共享契约再合并），再进入 `feature/t008-r2-integration`。冲突优先保留完整版 sidebar 的 key/权限语义，极简壳只消费它们，不反向改写业务契约。
