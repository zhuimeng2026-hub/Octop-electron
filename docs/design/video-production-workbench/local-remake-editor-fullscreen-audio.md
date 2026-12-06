# 编辑复刻项目：满屏编辑与逐镜头声音/配乐

日期：2026-12-04
分支：`feat/desktop-full-hot-reload`
范围：桌面壳本地复刻编辑器（`LocalRemakeEditor`）+ 渲染器

## 背景

用户反馈「编辑复刻项目」弹窗过小、可编辑项没有完整列出，且镜头（视频元素）没有对应的声音与配乐设置。原先弹窗固定 820px，内容挤在一层 65vh 的内层滚动区；全局对白/配乐控件虽已实现，但逐镜头只能选对白音轨，无法独立设置音量与配乐。

## 改动内容

### 1. 编辑弹窗满屏

- `LocalRemakeEditor` 使用 `width="100vw"`、`top: 0`、`height: 100vh`，只保留内容区滚动。
- 移除原来的内层 `maxHeight: 65vh` 滚动，避免双层滚动条。

### 2. 可编辑项全部显式列出

页面分为四组，所有控件都有可见默认值：

| 分组 | 控件 |
| --- | --- |
| 输出设置 | 画幅、分辨率、画面适配 |
| 对白（整条视频） | 批量对白来源、对白音量 |
| 背景音效（整条视频） | 选择/更换配乐、背景音效来源、背景音效音量 |
| 镜头列表（逐镜头设置） | 时长、画面来源、选择本机视频、对白音轨、导入对白音频、对白台词、**本镜头对白音量**、**本镜头配乐来源**、**本镜头配乐音量**、分镜字幕、上移/下移 |

### 3. 逐镜头声音与配乐接通渲染

- 草稿契约 `LocalRemakeDraft.shots` 新增可选字段：`dialogueVolume` / `musicSource` / `musicVolume`（来源取值：`none` / `original` / `reference` / `local`）。
- `normalizeDraft` 用全局值填满缺失的逐镜头值：旧草稿自动升级，新草稿显式带默认值（对白 100%、配乐 20%、来源继承全局）。
- `renderLocalRemake` 改为逐镜头混音：
  - 对白音量与配乐音量按镜头生效；
  - 配乐来源按镜头生效，导入配乐按累计镜头时长做偏移，保证整条视频连续播放；
  - 图片本身已带混合原声且对白来源为「保留视频混合原声」时，跳过原片环境音以免翻倍；
  - 移除原先结尾的全局二次混音，避免配乐叠加两遍。
- 契约同步更新：`desktop/src/shared/ipc-contract.ts` 与 `dashboard/src/utils/desktopBridge.ts`。
- 中英文案各补 6 条（分组标题、逐镜头音量/来源）。

## 兼容性

- 旧的 `local-draft.json` 不含逐镜头音频字段，读取时按全局设置补齐，不会报错或显示空白值。
- 未改变既有四阶段流程、桌面桥动作集与错误码；不涉及 PRD §0.1 产品不变量。

## 验证（本地聚焦，未跑全量）

| 命令 | 结果 |
| --- | --- |
| `cd dashboard && npx tsc -b` | 通过 |
| `cd desktop/src && pnpm exec tsc --noEmit` | 通过 |
| `cd dashboard && npx vitest run src/components/LocalRemakeEditor.test.tsx` | 4/4 通过 |
| `cd desktop/src && node --test main/external-apps/local-remake.read.test.ts` | 7/7 通过 |
| `uv run pytest tests/unit/i18n -q` | 87 通过 |

全量测试与桌面打包留给 CI。本次未重建 `src/octop/dashboard/` 静态产物，也未生成安装包。
