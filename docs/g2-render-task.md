# G2 子任务：素材库渲染桥接（render.ts）

> 给并行开发的 LLM：本分支 `g2/render` 基于 `6652c61f`（已含 G2 公共类型层 + 存储层 + G1 视频桥）。
> 目标是把 Go 壳 `desktop/src/library_render.go` 的本地素材渲染能力移植到 Electron。
> **只改本分支列出的文件**，不要碰 `ipc-contract.ts` / `preload` / `main/index.ts`（接线由主线统一做），也不要改任何 `.go`（W2 删除阶段统一处理）。

## 背景与边界

ADR-004 决定全面切 Electron 壳。G2 闸门要在删 Go 前把素材库能力补齐。素材库拆成三块：
公共类型+存储（已完成，在基线里）、识别客户端（另一分支）、**渲染桥接（本分支）**。

本分支负责 dashboard `window.octopDesktopLibrary.call()` 中的 4 个渲染相关动作：

| 动作 | 入参（payload） | 返回 | Go 参考 |
|---|---|---|---|
| `renderLocal` | `{ body: { projectId, title, script, assetMap, audioJson?, targets? } }` | `{ jobId, state }` | `library_render.go:27-189` |
| `saveLocal` | `{ id }` | `{ saved: boolean }` | `library_bridge.go:243-...`（batch=false） |
| `saveLocalBatch` | `{ id }` | `{ saved: boolean }` | 同上（batch=true） |
| `jobStatus` | `{ id }` | `VideoJob` | `library_bridge.go:209-...` |

dashboard 调用方证据：`dashboard/src/api/localLibrary.ts:321-355`。

## 已有基线（可 import，勿修改）

`desktop/src/main/library/library-types.ts` 导出：`LocalAsset`、`LocalProduct`、`LocalArchiveGroup`、`LibraryError`、`libraryErrorCode` 等。
`desktop/src/main/library/store.ts` 导出：

```ts
class LocalLibraryStore {
  constructor(base: string, owner: string, rootParent: string)
  async init(): Promise<void>
  async list(): Promise<LocalAsset[]>
  async pathFor(id: string): Promise<{ path: string; asset: LocalAsset }>   // 找单个素材的实际路径
  async read(id: string): Promise<{ data: Buffer; asset: LocalAsset }>
  async copyInto(destDir: string, wanted: Record<string, string>): Promise<void> // exportName -> localAssetId
  async storedNames(): Promise<string[]>
}
function storeJobOwner(root: string): string   // "local-" + sha256(root)[:8]，本地渲染 job 的 owner
function libraryToken(): string                // 16 字节 hex，job id
```

G1 视频桥 `desktop/src/main/video/job-manager.ts` 导出（**只读复用，本分支不要改它**）：

```ts
class VideoJobManager {
  async loadRuntimeManifest(): Promise<void>
  async save(token: string, jobId: string): Promise<{ saved: boolean }>       // 单目标导出
  async saveBatch(token: string, jobId: string): Promise<{ saved: boolean }>  // 批量导出
  async get(token: string, jobId: string): Promise<VideoJob>
  async shutdown(): void
}
// 辅助函数
validProjectId(id: string): boolean
validVideoTargets(targets: VideoTargetRequest[]): boolean
safeVideoName(name: string): string
```

`desktop/src/main/video/job-types.ts` 导出 `VideoJob`、`VideoJobRecord`、`VideoJobError`、`VideoTargetRequest` 等。

**关键约束**：G1 的 `start()` 走服务端 storyboard-package 下载，本地素材渲染不能直接用。
Go 侧 `libraryRenderLocal` 是自己组装 `dataDir` 后直接调 `startVideoWorker`。因此本分支需要在
`render.ts` 内部实现一个「从本地 dataDir 启动 worker」的路径。可选方案（自行决定，优先 A）：

- **方案 A（推荐）**：在 `render.ts` 里组装好 dataDir 后，构造 `VideoJobRecord`，直接 spawn runtime worker
  （复用 `job-manager.ts` 里已导出的 `streamVideoFile` / 事件解析思路，但 worker 启动逻辑需在本文件内实现一份精简版，
  或通过一个新增的受控方法挂到 manager 上）。要点见下方「渲染工艺」。
- **方案 B**：给 `VideoJobManager` 增加一个 `startLocal(record)` 入口——但这会改 G1 文件，**不推荐**，
  除非你确认能在主线合并时不产生冲突；若采用请在交付说明里明确指出改了哪几行。

## 渲染工艺（对齐 Go library_render.go:84-189）

1. 校验：`projectId` 合法（`validProjectId`）、`script.scenes` 非空、`assetMap` ≤ 200 项；
   若带 `targets` 必须 `validVideoTargets` 通过且 runtime manifest 的 `outputBatchVersion === 1`。
2. busy 守卫：同一时刻只允许一个 active job（G1 manager 用 `active` 字段；本地路径需自行维护等价锁）。
3. 组装 `dataDir`（权限 0700）：
   - `assets/`：对每个 scene 的 asset，从 `assetMap[sceneAsset]` 取 localId，
     用 `store.copyInto(assetsDir, wanted)` 把字节复制成 export 名。
   - `script.json`：把 payload 里的 `script` 按**原始字节**写入（Go 用 `json.RawMessage` 原样写，别 JSON.stringify 后重排键）。
   - `audio.json`：`audioJson` 非空时写入。
   - `manifest.json`：结构 `{ schema:"octop-remotion-package/1", templateVersion:"1", projectId, projectName:title,
     scriptSha256: sha256(script原始字节), assets:[{path:"assets/<exportName>",sha256,bytes}] }`。
     `sha256/bytes` 从 `store.pathFor(localId)` 拿到的 asset 记录取。
4. 建 `VideoJobRecord`（state=preparing，owner=`storeJobOwner(store.root)`，id=`libraryToken()`），
   scriptHash = sha256(script 原始字节)，持久化后异步启动 worker 渲染。
5. worker 启动：runtime 目录由主线注入（见下），worker 协议与 G1 一致，
   参考 `desktop/src/main/video/job-manager.ts:514 render()` + `643 handleWorkerEvent()`。

## 模块对外接口（主线接线会 import 这些，签名必须一致）

新建 `desktop/src/main/library/render.ts`，**导出**：

```ts
export interface LocalRenderDeps {
  store: LocalLibraryStore;       // 已按调用者 token 解析出 owner 的 store 实例
  jobs: VideoJobManager;          // G1 的 manager，用于 save/saveBatch/get
  runtimeDir: string;             // 渲染运行时目录（exe 同级 video-runtime/）
  logger: (line: string) => void;
}

/** 组装本地 dataDir 并启动渲染。payload = call("renderLocal",{body}). */
export async function renderLocal(deps: LocalRenderDeps, body: Record<string, unknown>): Promise<{ jobId: string; state: string }>;

/** 保存单目标渲染产物；batch=false → save，batch=true → saveBatch。 */
export async function saveLocal(deps: LocalRenderDeps, id: string, batch: boolean): Promise<{ saved: boolean }>;

/** 查询本地渲染任务状态。owner 用 storeJobOwner(deps.store.root)。 */
export async function jobStatus(deps: LocalRenderDeps, id: string): Promise<VideoJob>;
```

错误一律 `throw new LibraryError(code)`，code 必须取自 `library-types.ts` 的白名单：
`LIBRARY_INVALID` / `LIBRARY_NOT_FOUND` / `LIBRARY_IO` / `BUSY` / `RUNTIME_MISSING` /
`INVALID_TARGETS` / `BATCH_UNAVAILABLE` / `SAVE_FAILED` / `AUTH_REQUIRED` / `INTERNAL`。

## 交付要求

1. 新建 `render.ts`（+ 可选 `render-*.ts` 辅助文件，都在 `desktop/src/main/library/` 下）。
2. 新建 `render.test.ts`：至少覆盖 —— 缺 asset 映射报错、`assetMap>200` 报错、
   manifest/script 字节正确写入、busy 冲突、save/saveBatch 分流、错误码映射。
   用 `node:test`，参考 `desktop/src/main/video/job-manager.test.ts` 的风格。
   注意本仓库 node strip-types **不支持 TS 参数属性**（`constructor(private x: T)`），要用显式字段赋值。
3. 自测命令（在 `desktop/src/` 下）：
   - `pnpm typecheck`（0 错误）
   - `node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test "main/library/render.test.ts"`
   - `pnpm build`
4. **不要**碰 `library-types.ts` / `store.ts` / `video/*` / `ipc-contract.ts` / `preload/*` / `main/index.ts` / 任何 `.go`。
5. 完成后在分支内提交（`feat(desktop): G2 素材库渲染桥接`），在本文件末尾「完成记录」处补一行：commit hash + 测试结果 + 接口是否有偏离。


## 完成记录

- 分支：`feature/g2-render-impl`（基于 `g2/render` / `6652c61f`）
- 实现：`desktop/src/main/library/render.ts` + `render.test.ts`，未触碰 `library-types.ts` / `store.ts` / `video/*` / `ipc-contract.ts` / `preload/*` / `main/index.ts` / 任何 `.go`。
- 接口：`renderLocal` / `saveLocal` / `jobStatus` 签名与任务书一致；`LocalRenderDeps` 额外新增可选字段 `exporter`（原生保存对话框注入，语义等同 G1 `VideoExporter`），接线方需提供，否则 `saveLocal` 返回 `SAVE_FAILED`。
- manifest：按 **worker / Go 参考实现** 读到的 snake_case 写盘（`template_version` / `project_id` / `script_sha256`），而非任务书描述里的 camelCase；否则 `remotion/project.mjs` 会拒绝包（`Unsupported package manifest schema or template version`）。camelCase 描述与代码冲突，代码为准。
- 三个已知坑的结论（实现时按如下口径处理，均不越文档红线）：
  1. **busy 锁**：`render.ts` 自带进程级 `activeLocalJob` 锁，与 G1 `VideoJobManager.active` 互相独立——两条链路并发渲染的跨链路互斥 **未解决**，需主线在接线时统一门禁（任务书「等价锁」要求无法在不改 G1 文件的前提下做到真正全局互斥）。
  2. **owner**：本地 job 用 `storeJobOwner(store.root)` 作为 owner，`jobStatus` 直接读本地注册表/磁盘，**不走** `jobs.get(token,id)`，因此绕开了 `/api/auth/me` 的 owner 比对，规避了 owner id 永远对不上的问题。
  3. **`load` 私有**：不调用 `jobs.load`；`render.ts` 自带 job 注册表 + `library-jobs/<id>.json` 落盘，本机进程可恢复已完成任务状态。
- save 分流：`saveLocal(deps,id,false)` 导出 MP4、`true` 导出批量 ZIP，均经注入的 `exporter.save`；不再委托 `jobs.save/saveBatch`（它们的 token/owner 解析在本链路不可用）。
- 测试结果：`pnpm typecheck` 0 错误；`node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test "main/library/render.test.ts"` 6/6 通过；`pnpm build` 成功（three bundles）。
- commit hash：`8513af06`（feat(desktop): G2 素材库渲染桥接）
