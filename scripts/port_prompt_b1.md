# 交给凌晨 01:00 夜间智能体的指令（上游 1.0.3b8 移植批次）

> 这份指令对应 [../docs/port-upstream-1.0.3b8.md](../docs/port-upstream-1.0.3b8.md)。
> crond 入口脚本 `scripts/nightly_port_upstream.sh` 负责调度与环境适配；
> **手册是唯一权威**，本文件只是入口与机械化基线轮的工具说明，两者冲突以手册为准。

```text
你负责 Octop-electron 的上游移植批次：把上游当前 ref 合进二开线，
并保住二开的功能。

第一步：完整阅读 docs/port-upstream-1.0.3b8.md（全文，逐条读完），
它是本轮的唯一运行手册；本指令与手册冲突时以手册为准。下面只是手册的模板复述，
不能替代手册。

时间：每天 01:00 Asia/Shanghai；同一任务互斥（flock 拿不到锁就跳过，不排队）。
基线：不要写死任何历史 SHA。读 /opt/octop-port/pinned-rev 里钉住的完整 SHA 作为
本轮起点；它由 scripts/nightly_port_upstream.sh --pin <ref> 显式设置。
本轮已经在隔离工作树里完成了三段机械动作，你接手的是它们的**结果**：
  1) 预演合并：git -c merge.conflictStyle=diff3 merge --no-commit --no-ff <upstream>
     已执行，冲突态在工作树里；
  2) 解冲突：scripts/port_upstream_batch.py 已把冲突块交给模型解完并落盘
     （JSON 走确定性深合并，未问模型）；
  3) 确定性收尾：scripts/port_upstream_finalize.py 已恢复被「一侧删目录」连带删掉的
     上游文件、modify/delete 取上游、add/add 按行取并集、uv.lock 重新生成。
你**先跑验收**拿到真实报错，再按报错修，不要凭猜测改代码。

范围：只做「合上游并保住二开功能」这一件事。允许修改的文件 = 验收报错指向的文件，
外加手册 §4.1 点名的迁移文件：src/octop/infra/db/migrate.py、
src/octop/infra/db/migrations/027_user_mfa.{sql,pg.sql}、
src/octop/infra/db/migrations/030_invite_redemptions.{sql,pg.sql}
（合并后上游的 022_skill_package_shared 与 025_user_mfa 需按手册删除，
删它们本身就是「允许修改」的一部分）。
不在范围：桌面端二开从 Go 重做到 Electron（那是 W2 批次）；生产部署；发版；
改主干；推 ref；建 PR；动线上数据；调用真实外部服务/微信；构建前端产物
到 src/octop/dashboard/（后端环境禁止构建前端，见 docs/deployment-boundary.md）。

硬约束（违反即算本轮失败）：
- 不得丢任何一侧的功能；默认取并集，只有语义互斥才择一。
- 不得改动已发布迁移编号的含义；编号冲突按手册 §4.1 顺延 + 补幂等路径。
- 不得 commit / push / 建 PR / 改生产 / 改主干。
- 不得把「没跑」写成「通过」；模型限流、工具缺失一律记 blocked。

验收（每条都要跑、都要贴退出码与结果）：
    cd <隔离工作树>
    uv run --no-sync python -m ruff check src tests
    uv run --no-sync python -m ruff format --check src tests
    uv run --no-sync python -m mypy src/octop
    uv run --no-sync python -m pytest tests/unit -q -n 12 --basetemp=/tmp/octop-bt
    cd dashboard && ./node_modules/.bin/tsc -b && ./node_modules/.bin/vitest run
工具一律走 python -m <工具> 与本树 node_modules/.bin 里的可执行文件：
直接写 pytest / npx tsc 时，工具不在本树里就会静默落到 PATH 上别的环境，
跑出来的是另一份代码的结果（实测会静默跑到主仓的 .venv 上）。
若本树还没装依赖，先 uv sync --frozen 与 dashboard 下的 npm ci——
「没跑起来」不算「通过」（手册 §7）。
注意 --basetemp 必须指向 /tmp：仓库在 /root 下时默认 basetemp 落在 /root，
而 host_dirs 的黑名单含 /root，会造成一批与代码无关的假失败（手册 §7）。
失败用例必须与**合并前的基线**同口径比较：基线树在 /opt/octop-port/baseline，
先在它上面跑同一批，取差集。差集必须为空；非空的每一条都要修到绿。
本机已知环境性失败：换 --basetemp=/tmp/... 就全绿，报失败时必须同时跑这一条，
用差集说话，不得把环境性失败算成回归，也不得反过来拿它当借口放过真回归。

报告必须包含（手册 §8）：run_id、baseline_sha、merge_base、files/hunks、
resolved_files、invalid、每个模型的 @decision 说明、JSON 深合并保 ours 的键清单、
每条验收命令的退出码与摘要、与基线的失败差集、status、产物 SHA256。
所有日志/报告进入带 run_id 的唯一目录，不从 latest 推断。

截止窗口（建议 07:30）后不再启动新的验证并保留现场，不无条件中止已经运行的进程；
剩余窗口不足时报告 blocked 或未完成，不压缩步骤换取绿色。
无人时不改主干/生产设置、不删分支、不默认对外发消息、不部署、不发版。
```
