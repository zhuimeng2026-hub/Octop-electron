---
name: octop-nightly-check
description: 检查 Octop 二开仓库（/opt/octop_blender 与 /opt/Octop-electron 两者之一）的 nightly「全量测试 + LLM 复核」结果，定位红点并定性（真回归 / 测试侧缺陷 / 抖动 / 环境泄漏），给出修法与落地路径。当用户说「检查 nightly 结果」「看昨晚的全量测试」「nightly 判红了」「全量测试红点」时使用。
---

# Octop nightly 全量测试 · 检查与定性（指针）

> **本仓不维护正文。** 正文只有一份，在机器级共享位置：
> `/opt/octop-nightly-shared/skills/octop-nightly-check/SKILL.md`
> （`~/.claude/skills/octop-nightly-check` 软链指向它；该目录有自己的 git remote，
> 见 `zhuimeng2026-hub/octop-nightly-check`）
>
> **参数只此一份**：同目录的 `projects.json`。本仓对应 `projects["octop_electron"]`
> ——仓库路径、产物目录、调度时刻、被测 ref、remote 名、复核模型、PR/CNB 目标
> 全在那里，不要在别处复述（两份各抄一份必然漂移，历史上就漂过）。
>
> **要改正文或参数改共享目录那份**，本仓这份指针不用动。

## 怎么用

```bash
# 脚本按 cwd 的 git remote 自动识别项目；本仓 = octop_electron
python3 /opt/octop-nightly-shared/skills/octop-nightly-check/scripts/collect_nightly.py
# 或显式指定
python3 /opt/octop-nightly-shared/skills/octop-nightly-check/scripts/collect_nightly.py \
    --project octop_electron
```

**先看输出头部那几行**（项目 / 调度 / 复核模型 / 产物目录 ← 判定依据），
确认没读到另一个仓库的结果再看数字。

**两个项目都要查时用 `--all`**（一次采完，不漏检）：

```bash
python3 /opt/octop-nightly-shared/skills/octop-nightly-check/scripts/collect_nightly.py --all
```

不用 `--all` 时，输出末尾会提示「本次未覆盖：<另一个项目>」——看到这行说明还有一个没查。
