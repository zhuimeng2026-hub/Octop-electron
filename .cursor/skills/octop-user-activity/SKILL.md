---
name: octop-user-activity
description: >-
  查 Octop 实例上各用户的活动情况：谁在用、用在哪个应用、消耗了多少模型额度、
  哪些是真操作哪些是客户端保活轮询、登录与计费事件分别是什么。当用户说
  「查下今天各用户的活动」「谁在用本站」「用户用量」「今天谁上线了」
  「查用户登录情况」「用户消耗了多少额度」时使用。
  Read-only: it reads the access log, the control-plane database and
  (optionally) the upstream New API gateway log of a running Octop instance.
---

# Octop 用户活动核查（指针）

> **本仓不维护正文。** 正文与实现都在**后台仓** `octop_server`：
>
> - 判读口径：`$OCTOP_REPO/.cursor/skills/octop-user-activity/SKILL.md`
> - 采集脚本：`$OCTOP_REPO/scripts/user_activity_report.py`
>
> `$OCTOP_REPO` 默认 `/opt/octop_server`（生产后台仓的检出，也是 `octop.service`
> 的 `WorkingDirectory`），可用环境变量覆盖。
>
> **要改正文或脚本改后台仓那份**，本仓这份指针不用动。

## 怎么用

```bash
# 今天（默认窗口 24h）
python3 .cursor/skills/octop-user-activity/scripts/user_activity_report.py \
    --octop-home /opt/octop-data

# 最近一小时 / 指定时间窗 + 上游网关明细
python3 .cursor/skills/octop-user-activity/scripts/user_activity_report.py \
    --octop-home /opt/octop-data --since 1h
python3 .cursor/skills/octop-user-activity/scripts/user_activity_report.py \
    --octop-home /opt/octop-data \
    --since "2026-12-29 00:00" --until "2026-12-29 23:59" --gateway
```

**先读后台仓那份 SKILL.md 再解读输出**——判读口径（保活 vs 真实使用、用量两源对照、
已知边界）都在那里。

| 参数 | 说明 |
|---|---|
| `--octop-home` | 数据目录。省略时按 `$OCTOP_HOME` → `~/.octop` 探测 |
| `--since` | `1h` / `30m` / `2d` / `2026-12-29` / `2026-12-29 08:00` |
| `--until` | 同上，默认 `now` |
| `--gateway` | 额外查上游 New API 网关调用明细（模型、token、额度、渠道）。**默认不开** |
| `--json` | 输出 JSON 而非 Markdown 表格 |

## 三条最容易讲错的结论

1. **保活 ≠ 使用**。桌面客户端开着会持续轮询 `credits/balance`、`auth/app-session`，
   但人不在。报告把保活请求单列，真实使用看写操作时间线。
2. **对话原文取不到**。New API 的消费日志不存请求体；后台仓的 `credit_usage_records`
   只存 token 数与不可逆哈希；桌面端直连 `/api/llm/v1/chat/completions` 的请求
   服务端不落任何内容。
3. **没有「在线用户」状态表**。`sessions` 是 agent 对话会话不是登录会话；
   `audit_log` 只记登录不记登出。「谁在线」只能靠旁证推断，**结论里要写明这是推断**。
