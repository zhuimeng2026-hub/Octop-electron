# 缺陷：Windows 上渲染记录被并发读取时 rename 报 EPERM，渲染被误判为失败

> **发现时间**：2026-12-08 20:00（PR #48 的 CI 在 `Desktop compile` 上失败）
> **归属仓库**：`Octop-electron`（本仓库）
> **严重度**：中 —— 渲染**实际已成功**（产物齐全），但任务被标成 `failed` / `INTERNAL`，
> 前端报「渲染失败」，用户拿不到成片。
> **是否本次改动引入**：**否**，是既有缺陷；CI 上是 `renderLocal renders every target of a
> batch and records their outputs` 用例偶发失败暴露的。
> **平台**：仅 Windows。POSIX 上 rename 可以替换被打开的文件，不会复现。

---

## 1. 现象

本地复现（`desktop/src/main/library/render.test.ts`）约 **5%** 的渲染失败：

```
state=failed  videoUrl=undefined  errorCode=INTERNAL
```

失败的记录里**产物是齐的** —— `out/final.mp4` 存在且大小正确（16 字节），只有任务状态
被写成了 `failed`。也就是说，渲染本身成功，是**写状态那一步**失败，把整个任务判死。

CI 上表现为两条用例轮流失败（谁先撞上锁谁失败）：

```
✖ renderLocal renders every target of a batch and records their outputs
✖ the video stream route resolves a local render and refuses a wrong capability
    TypeError: Invalid URL  (input: '')
```

后者的 `Invalid URL` 是同一个缺陷的下游表现：`jobStatus()` 只在 `state === "completed"`
时才设 `videoUrl`，任务被误判为 `failed` 时 `videoUrl` 是 `undefined`，前端
`new URL(undefined)` 就抛了。

---

## 2. 根因

`render.ts` 的 `persist()` 用「写临时文件 + rename 覆盖」做原子写：

```ts
const tmp = `${file}.tmp`;
await writeFile(tmp, JSON.stringify(record, null, 2), { mode: 0o600 });
await rename(tmp, file);          // ← 这里报 EPERM
```

**Windows 上 rename 不能替换一个仍被其他句柄打开的文件** —— 连「只是读、马上就要读完」
的句柄也算。实测（`node:fs/promises`）：

| 场景 | rename 结果 |
|---|---|
| 目标文件被一个**长期持有**的句柄打开（读或写） | **EPERM，重试多少次都不行** |
| 目标文件被一个**进行中**的 `readFile` 打开 | **EPERM** |
| `readFile` 已经读完、句柄已关 | 成功 |
| 目标文件完全没有句柄 | 成功 |

关键就是第二行：**进行中的 `readFile`**。渲染在后台跑时，前端在轮询状态：

- `dashboard/src/pages/LocalVideoWizard/index.tsx` 每 **1.2 秒** 调一次 `jobStatus`
- `jobStatus()` → `findRecord()` → `loadFromDisk()` → `readFile(jobFile)`

于是**读句柄还开着**的那一刻，worker 正好要 rename 覆盖同一个文件 → EPERM →
`persist()` 抛出 → `runWorker()` 的 catch 调 `fail()` → 任务状态写成 `failed`。

这不是测试专属问题，是**用户真实使用会遇到**：本地视频渲染时前端在轮询，渲染就会
随机失败。

### 排除过的两个错误假设

排查中先怀疑过另外两个原因，都**不是**：

1. **两个并发的 `persist()` 撞同一个 `.tmp` 路径** —— 实测会产生 `ENOENT`
   （一个 rename 把 tmp 消费掉了，另一个找不到），**不是** EPERM。
2. **目标文件被长期持有的句柄锁住** —— 实测确实永远是 EPERM，但生产的读路径是
   `readFile`（读完即关），不是长期持有。真实场景下只有「进行中」的那一瞬间。

---

## 3. 修复

新增 `desktop/src/main/storage/atomic-write.ts`，把「写临时文件 + rename」收成一处，
并让 rename **在目标被短暂锁住时重试**：

```ts
export async function renameWithRetry(temp: string, target: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(temp, target);
      return;
    } catch (error) {
      // 只重试「被锁住」这类瞬时错误；ENOENT 之类直接抛，避免掩盖真问题
      if (!isTransient(error) || 超出重试上限) throw error;
      await delay(退避);
    }
  }
}
```

- 退避从 2 ms 起翻倍，总预算 2 秒 —— 一次 `readFile` 通常在 1 ms 内完成，
  所以最初几次重试就够了。
- 上限是必要的：万一有个读者真的挂住，写入要**响亮地失败**，而不是永远阻塞渲染。

三处同模式的原子写都改用它：

| 文件 | 写的是什么 | 谁在读 |
|---|---|---|
| `main/library/render.ts` | 本地渲染任务记录 | 前端轮询 `jobStatus` |
| `main/library/store.ts` | 本地素材库索引 | 前端读素材库 |
| `main/video/job-store.ts` | 视频任务记录 | 前端轮询视频任务状态 |

`store.ts` 原本把这个错误统一包成 `LIBRARY_IO`，所以它同样会因一次瞬时锁而让素材库
写入报「IO 错误」。

---

## 4. 验证

| 检查 | 结果 |
|---|---|
| 新增单测 `main/storage/atomic-write.test.ts` | 4/4 ✅（含「目标被进行中的读锁住」用例） |
| `main/library/render.test.ts` 连跑 6 次 | 6 × 10/10 ✅（修复前约 5% 失败） |
| 200 次连续真实渲染（探针，含轮询读） | **0/200 失败**（修复前约 5% ≈ 10 次失败） |
| `main/{library,video,storage}/*.test.ts` | 122/122 ✅ |
| 桌面端全量 `node --test` | 649 pass / 0 fail / 1 skip ✅ |
| `tsc --noEmit` | 通过 ✅ |

> 探针脚本是临时的，已删除；上面的 200 次数据来自它。

---

## 5. 关联

- `desktop/src/main/library/render.ts` —— `persist()`
- `desktop/src/main/storage/atomic-write.ts` —— 新增的原子写助手
- `desktop/src/pages/LocalVideoWizard/index.tsx` —— 前端的 1.2 秒轮询
