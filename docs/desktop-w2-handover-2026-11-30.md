# W2 交接文档 — 2026-11-30

> 面向接手 W2（Wails Go 壳 → Electron 迁移）的下一位执行者。
> 本文汇总**本次会话的全部待办**：已完成到哪、还剩什么、每项的准确入口和验收口径。
> 详细进度表见 [`desktop-w2-minimal-removal-checklist.md`](./desktop-w2-minimal-removal-checklist.md)，本文只讲「接下来做什么」。

> **状态更新（2026-11-30 接手会话）**：§3.1「最高优先：主干未推」**已完成** —— 11 个提交已推至
> `origin/main`，`git status -sb` 显示 `## main...origin/main`，无 ahead/behind。
> 当前基线为 `665d19fb`。`pnpm run typecheck` 0 错；聚焦测试 25/25 通过。
> 下一段可推进的是 G3，但它需要 manifest URL / 平台命名 / 进度 UI 等决策输入；
> G4（dev SSO 去留）、G5（逐项能力取舍）同理需产品决策；D1–D5 仍被 G1–G5 闸门阻断。

> **Git 架构更新（2026-12-01，优先级高于下文所有旧状态描述）**：本机 remote 已改为
> **GitHub 为唯一可写源** —— `origin = git@github.com:zhuimeng2026-hub/Octop-electron.git`，
> `cnb` 降级为只读镜像且直推被哨兵 URL 拦截；所有本地分支 upstream 已改到 `origin/*`。
> **日常 `git push` 只推 GitHub，CNB 由流水线同步，不要再建双向流水线。**
> 配置细节、例外恢复规则、两端引用证据见 [`cnb-mirror.md`](./cnb-mirror.md) §7.2。
> 当前 `main` / `develop` 显示 behind 90 / 62 是长期未 fetch GitHub 的历史快照，不是远端异常；
> 推送前先 `git fetch && git rebase origin/<branch>`。

---

## 一、当前状态速览

| 项 | 状态 |
|---|---|
| 仓库 | `C:\Octop-electron`，分支 `main` |
| 本地 main | `91964239`，**ahead origin/main 10，未推主干** |
| 工作树 | `build-exe.ps1` 有未提交改动（exe 构建工作流，与 W2 无关）；`.build-downloads/` 为未跟踪构建缓存 |
| 类型检查 | `pnpm run typecheck` 0 错 |
| 全量测试 | **283 tests / 259 pass / 0 fail / 24 skip** |
| 构建 | `pnpm build` 成功 |

**接手第一步**：

```bash
cd /c/Octop-electron
git fetch && git status -sb
git log --oneline -12
```

确认 main 是否仍 ahead 10。若 remote 已被人推过，先 rebase 再继续。

---

## 二、本次会话已完成（无需再做，但要知道存在）

### 2.1 G2 素材库桥 —— 全部四块完成并合入 main

| 子项 | 内容 | 提交 |
|---|---|---|
| G2a | 公共类型 + 存储层（`library-types.ts` / `store.ts`） | `6652c61f` |
| G2b | 渲染桥接 `render.ts`（来自远端 `feature/g2-render-impl` = `765cc468` + `8513af06`） | merge `5a424731` |
| G2c | 识别客户端 `recognize.ts` | merge `1b98ce1c` |
| G2d | 接线：`bridge.ts` + `bridge-ipc.ts` + `ipc-contract.ts` + `preload/index.ts` + `main/index.ts` | `1c2132d4` |

关键事实：

- 远端 `feature/g2-render-impl` 是此前 PR #3 那台卡在 push 权限的机器最终提交上来的实现，**成果已落到远端**，原阻塞解除。
- 实现方用 snake_case 写 manifest（`template_version` / `project_id` / `script_sha256`），与 `remotion/project.mjs:validatePackage` 一致 —— **是对的**；原任务书 `docs/g2-render-task.md` 里的 camelCase 描述有误，不要照它改。
- `dashboard` 侧**不需要改动**：`vite-env.d.ts` 里 `octopDesktopLibrary` 声明早已存在，`api/localLibrary.ts` 的调用契约与新桥接天然吻合。
- owner 解析走 `/api/auth/me`，**绝不信页面自称的 owner**（`main/index.ts` 的 `libraryOwner`）。

### 2.2 本次会话修掉的六个真实缺陷

前四个在 `1c2132d4`，后两个在 `91964239`。**都已是既成事实，接手时不要重查、也不要"顺手再改"**。

| # | 缺陷 | 根因 | 现状 |
|---|---|---|---|
| 1 | 批量渲染必然失败 | worker 在 `--targets` 模式下把 `--out` 当**目录**用（`remotion/desktop-worker.mjs:289-293`，Go `desktop/src/video.go:819-822` 同），但 Electron 传的是 `final.mp4` **文件** → 产物落成 `out/final.mp4/x.mp4`，校验期望 `out/x.mp4` | render.ts 与 G1 **均已修**（批量传 `outDir`） |
| 2 | target 状态永不更新 | status 只写进磁盘 manifest，没回写 `record.job.targets`，而 `jobStatus` 读后者 → 页面永远看到 `queued` | 已修 |
| 3 | Windows 测试夹具无法执行 | 原夹具把 `.cmd` 内容写成 `node.exe`，Windows spawn 报 `UNKNOWN`（errno -4094） | 已改为**硬链接真实 node** + 协议一致的 stub worker |
| 4 | 本地渲染产物无法播放 | G1 `resolveStream` 只查自己的 job 表，本地 job 在 render.ts 独立注册表里 → `videoUrl` 必然 404 | 已加 `render.ts` 的 `resolveStream`，路由改为两处都查 |
| 5 | G1 批量路径同源缺陷 | `job-manager.ts:526` 与缺陷 1 同源 | 已修（`91964239`） |
| 6 | 跨链路渲染无互斥 | Go 原生只有一把锁（`desktop/src/library_render.go:71-75` 直接写同一个 `a.video.active`），Electron 移植时拆成两把 → 服务端渲染与本地渲染可并发，各自拉起一个 Remotion worker | 已加 `main/video/render-slot.ts` 进程级共享槽位，两条链路统一取用 |

> 缺陷 6 的接线细节见下文 §3.2，接手时若要动这两处**先读那一节**。

---

## 三、本次会话遗留、未完成 —— 接手从这里开始

### 3.1 ✅ 最高优先：主干未推 —— 已完成（2026-11-30）

> 接手会话已执行 `git fetch` + `git push origin main`，11 个提交全部推送成功；
> `git status -sb` 显示 `## main...origin/main`，无 ahead/behind。以下内容保留作过程记录。

本地 main 曾 **ahead origin/main 10**，按此前约定「G2 全绿后再推主干」，当时未推。

**接手动作**：

```bash
cd /c/Octop-electron
git status -sb          # 确认 still ahead 10
git log --oneline origin/main..main   # 逐条确认这 10 个提交
git push origin main
```

**验收**：push 后 `git status -sb` 显示 `main...origin/main` 无 ahead/behind。

⚠️ **推送前必须确认**：远端 `main` 期间是否有他人推送（`git fetch` 后比较）。若有冲突，先 `git rebase origin/main` 并重跑全量测试。

这 10 个提交的内容：

```
91964239 fix(desktop): 修掉 G1 批量渲染路径缺陷 + 跨链路渲染互斥
2408e487 docs(desktop): 更新 W2 进度表，记录 G2d 接线完成与四个已修缺陷
1c2132d4 feat(desktop): G2d 接线 + 修掉渲染桥的三个真实缺陷
1b98ce1c merge(g2/recognize): 合入 G2 识别客户端 recognize.ts
5a424731 merge(g2/render): 合入 G2 渲染桥接实现 render.ts
932e6f87 docs(desktop): 更新进度表，标记 G2c 识别客户端完成
7597e086 docs(desktop): 更新 W2 进度表，记录 G2 并行分支安排
```

（另有 3 个更早的进度表提交。）

### 3.2 🟡 高优先：跨链路互斥的接线尚有可改进空间

`91964239` 已经把共享槽位接上，**功能上正确、测试通过**，但接手者若要继续加固，注意以下三点：

**(a) 槽位是进程级全局变量，跨测试文件会互相干扰**

`main/video/render-slot.ts` 的 `holder` 是模块级单例。`node --test` 默认**每个测试文件独立进程**，所以目前没问题；但：

- 若将来把测试改成同一进程并发跑，**槽位状态会跨用例泄漏**；
- `render.test.ts` 的两条跨链路用例依赖「测试开始时槽位为空」，若前面的用例泄漏了槽位，后面会莫名 BUSY。

接手时若扩充测试，请确认新用例开始前 `renderSlot()` 为 `null`。

**(b) G1 的槽位占用判定不再复用「同计划返回既有 job」的语义**

原实现里 `if (this.active)` 分支里，若请求的是**同一个 owner + 同一 projectId + 同一 scriptHash + 同一 targets**，会直接返回既有 job 的快照（幂等）。现在改为读 `renderSlot()`：

```ts
const slot = renderSlot();
if (slot) {
  const active = slot.source === "video" ? this.jobs.get(slot.jobId) : undefined;
  if (active && active.job.ownerId === ownerId && ...) return this.snapshot(active);
  throw new VideoJobError("BUSY");
}
```

行为等价（槽位持有者就是原来 `this.active` 指向的 job）。但**槽位被 library 占用时，`this.jobs.get()` 取不到，只能 BUSY** —— 这正是想要的互斥。

**(c) `retry()` 的顺序改过，注意别改回去**

现在 `retry()` 是**先抢槽位、再改 record 状态、再 persist**。原因：抢槽失败时若先改了状态并 persist，job 会卡在 `preparing` 却无人运行。

```ts
if (!acquireRenderSlot({ source: "video", jobId: record.job.id })) {
  throw new VideoJobError("BUSY");
}
record.job.state = "preparing";
...
try {
  await this.store.persist(record);
} catch (error) {
  releaseRenderSlot({ source: "video", jobId: record.job.id });
  throw error;
}
```

`startWithTargets()` 同样是「抢槽在 persist 之前」，且 persist 失败会释放槽位并 `this.jobs.delete(id)`。

**(d) render.ts 的占位时机对齐了 Go**

Go 是「先占位（`a.video.active = id`）→ 再 mkdir → 失败时 `releaseReservation()`」。Electron 版现在完全一致：占位在 `mkdir` **之前**，准备阶段任何抛错都会 `releaseRenderSlot`。

⚠️ **不要把占位挪到 `mkdir` 之后** —— 那样两个库渲染会同时通过 BUSY 检查。

### 3.3 🟡 中优先：G3 / G4 / G5 三个闸门未开始

按进度表，这三项全部 ⬜ 未开始，且 **D1–D5（删 Go 源码）全部阻塞在 G1–G5 之后**。任何闸门未过，不要执行 D1–D5。

#### G3 — Python 运行时 thin 分片

- **目标**：把 Python 运行时 thin 分片迁进 Electron main。
- **入口**：`docs/desktop-runtime-layered-download-pr3-pr5.md`、`docs/desktop-runtime-layered-download-report-pr3-pr5.md`
- **验收**：Electron 侧能下载并拉起 thin 分片运行时，不依赖 Go 侧的下载器。

#### G4 — SSO / dev 登录

- **待定 1**：本地 dev SSO 是保留还是下线 —— **需产品决策，不是纯技术活**。
- **待定 2**：`OCTOP_BIND_HOST` 硬编码待改（`desktop/src/dev_sso_windows.go` 等 Go 侧 + Electron 侧对应位置）。
- **参考**：`docs/dev-mode` 相关代码、`docs/wechat-open-login.md`

#### G5 — 其他系统能力

逐项决定迁移或下线：

| 能力 | 状态 |
|---|---|
| 拖放（filedrop） | ⬜ 未决。Go 参考：`desktop/src/filedrop.go`（+ `filedrop_test.go`），文档 `docs/bridge.md` |
| 防休眠 | ⬜ 未决 |
| SAPI 语音 | ⬜ 未决（Windows 特有） |
| 单实例锁 | ⬜ 未决。Go 参考：`desktop/src/instance_lock_{linux,other,windows}.go`，文档 `docs/desktop-single-instance.md` |
| Dock 重开 | ⬜ 未决。Go 参考：`desktop/src/dock_reopen.go`，文档 `docs/desktop-single-instance.md` |

### 3.4 🟢 低优先：exe 构建工作流（与 W2 无关，但别丢）

工作树里 `build-exe.ps1` 有未提交改动（+26 行），此前还有 `pack-green.ps1` 的版本号动态化改动。两者属于 **Windows 免安装 exe 构建线**，与 W2 迁移无关。

- 这两处改动**从未提交**，切分支/清理工作树时会丢。
- 若接手者不打算继续这条线，直接 `git checkout -- build-exe.ps1` 丢弃即可。
- 若要继续：先 `git diff build-exe.ps1` 看清改了什么，再单独提交（不要混进 W2 提交）。

### 3.5 🟢 低优先：其他零散

- `.build-downloads/` 是未跟踪的构建缓存目录，建议加进 `.gitignore`。
- `dashboard` 的 `npx tsc -b` 报 `three` 模块缺失 —— **既有报错**，与本次改动无关（`package.json` 声明了 `three` 但 `node_modules` 未装）。

---

## 四、G2 阶段的技术约定（接手时必须知道的"暗知识"）

这些是本次会话踩坑得出的结论，**代码里读不出来**：

1. **manifest 字段用 snake_case**
   `template_version` / `project_id` / `script_sha256`，与 `remotion/project.mjs` 的 `validatePackage` 一致。
   任务书 `docs/g2-render-task.md` 描述为 camelCase，**任务书是错的**。

2. **`octop://app/video/<jobId>/<capability>` 的 URL 结构**
   `new URL(url).pathname` = `/video/<jobId>/<capability>` → split 后是 **3 段，含 `video` 前缀**。
   误当成 `[jobId, cap]` 会让 jobId 取到空串。测试里必须先剥掉 `"video"`。

3. **本地渲染 job 与 G1 job 分属两套存储**
   - G1：`VideoJobStore`，owner 来自 `/api/auth/me`
   - 本地：render.ts 自持 `registry` + `library-jobs/<id>.json`，owner 是 `storeJobOwner(store.root)`

   因此 `/video/<jobId>/<capability>` 路由必须**两处都查**（G1 `resolveStream` + render.ts `resolveStream`）。

4. **素材库渲染不委托 G1 的 `jobs.save` / `jobs.saveBatch`**
   owner 体系冲突，委托必然 NOT_FOUND。保存走注入的 `exporter`（`main/index.ts` 的 `saveVideoToDisk`，与 G1 共用同一个原生保存对话框）。

5. **Windows 测试夹具不能把 shell 脚本伪装成 `node.exe`**
   `spawn` 会报 `UNKNOWN`。正确做法：`fs.link(process.execPath, dest)` 硬链接真实 node + 写一个协议一致的 stub worker。stub worker 必须复刻真实 worker 的 `--out` 语义（单目标=文件，批量=目录），否则测不出批量路径缺陷。

6. **`resolveStream` 不能直接复用 `findRecord` 的 deps**
   `deps.jobs` 是必填字段，用 `undefined as unknown as` 填（该路径不碰 G1 manager）。

---

## 五、常用命令

```bash
# 桌面侧类型检查 + 全量测试
cd desktop/src
pnpm run typecheck
pnpm test

# 只跑素材库与视频桥的聚焦测试（快，约 2 秒）
node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test \
  "main/library/render.test.ts" \
  "main/library/recognize.test.ts" \
  "main/library/bridge-ipc.test.ts" \
  "main/video/render-slot.test.ts"

# 构建
pnpm build
```

**注意**：全量测试里 24 个 skip 是既有的（平台相关），不算失败。

---

## 六、给接手者的三句话

1. **主干已推（2026-11-30 完成）。** 11 个提交已进 `origin/main`，本地与远端同步于 `665d19fb`。
2. **G3/G4/G5 都需要决策输入**，尤其 G4 的 dev SSO 去留、G5 的逐项能力取舍 —— 这些不是写代码能解决的，建议先和需求方对齐再动手。
3. **D1–D5（删 89 个 Go 文件、删 go.mod、拆 Wails 构建链）在 G1–G5 全绿之前一律不要动。** 进度表里那句「任何闸门未过不要执行 D1–D5」是硬约束 —— 删早了就没有回退成本。
