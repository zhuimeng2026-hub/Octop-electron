---
name: octop-nightly-check
description: 检查 Octop 二开仓库（/opt/octop_blender 与 /opt/Octop-electron 两者之一）的 nightly「全量测试 + LLM 复核」结果，定位红点并定性（真回归 / 测试侧缺陷 / 抖动 / 环境泄漏），给出修法与落地路径。当用户说「检查 nightly 结果」「看昨晚的全量测试」「nightly 判红了」「全量测试红点」时使用。
---

# Octop nightly 全量测试 · 检查与定性（指针）

> **本仓不再维护正文。** 正文只有一份，在机器级共享位置：
> `/opt/octop-nightly-shared/skills/octop-nightly-check/SKILL.md`
> （`~/.claude/skills/octop-nightly-check` 软链指向它，两个仓共用同一份）。
>
> **要改正文改共享目录那份**，本仓这份指针不用动。

## 本仓（`Octop-electron`）的对应参数

| 项 | 值 |
|---|---|
| 仓库根 | `/opt/Octop-electron` |
| 产物目录 | `/opt/octop-nightly` |
| 调度 | `40 0 * * *`（00:40） |
| 被测 ref | `origin/develop` |
| **GitHub remote 名** | **`origin`**（`cnb` 是 CNB，别搞反） |
| **CNB remote 名** | **`cnb`** |
| 复核模型 | `minimax/MiniMax-M3.1-Flash-Preview` |
| 自动修复处理器 | **未配** → 判红直接落 `needs_human` + 通知，要人工接手 |
| PR 目标仓 | `zhuimeng2026-hub/Octop-electron` |
| CNB 仓 | `mengxa.com/Octop-electron` |
| pre-commit 钩子 | **启用**（`make install-hooks`），另有 `.githooks/pre-push` |

## 怎么用

```bash
# 在本仓根目录执行；脚本按 cwd 的 git remote 自动识别项目
python3 /opt/octop-nightly-shared/skills/octop-nightly-check/scripts/collect_nightly.py
# 或显式指定
python3 /opt/octop-nightly-shared/skills/octop-nightly-check/scripts/collect_nightly.py \
    --project octop_electron
```

**先看输出头部那两行**（项目 + 产物目录 ← 判定依据），确认没读到另一个仓库的结果再看数字。
