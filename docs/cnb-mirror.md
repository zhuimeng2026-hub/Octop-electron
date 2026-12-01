# CNB 镜像链路（GitHub → CNB）

> 本文档记录 Octop 仓库的 GitHub → CNB 单向镜像链路：仓库地址形态、凭据存放位置、
> 三条触发链、本机与生产机的 git 远程配置，以及 2026-11-01 在开发机上的验证结论。
>
> 相关文件：`.cnb.yml`（CNB 流水线）、`.github/workflows/mirror-to-cnb.yml`（镜像工作流）、
> `scripts/sync_github_to_cnb.sh`（同步脚本）。
>
> 凭据部分（`~/.git-credentials` 的 path 级条目、`credential.useHttpPath` 匹配规则、
> 体检自愈脚本）另见 [git-credentials.md](git-credentials.md)。

## 1. 链路总览

```
        push                                  push (CI)
   ┌──────────┐                          ┌───────────────┐
   │  GitHub  │ ───────────────────────► │     CNB       │
   │  origin  │  mirror-to-cnb.yml       │ mengxa.com/   │
   │  zhuimeng2026-hub/Octop             │    Octop      │
   └──────────┘                          └───────────────┘
        ▲                                       ▲
        │ 01:40 cron (4 repos)                 │ 02:30 workflow fallback
        └──── ocdev:/opt/Octop ──────────────────┘
```

方向是**单向**的：GitHub → CNB。CNB 上若被直接改动（比如 CNB 的 NPC 自动提 PR），
不会自动回灌 GitHub；反向体检由服务器上的 `cnb-check` cron 负责（只读、只报告）。

## 2. 仓库地址形态

CNB 仓库 slug 是 `mengxa.com/Octop` —— **namespace 本身带斜杠**，
所以 "host/path" 二段式的直觉在这里不成立：

| 用途 | 地址 |
|---|---|
| 网页 | `https://cnb.cool/mengxa.com/Octop` |
| git clone / remote | `https://cnb.cool/mengxa.com/Octop.git` |
| SSH | `git@cnb.cool:mengxa.com/Octop.git`（**本机不通**，见 §6） |

CNB 端同时提供 PR（`refs/pull/<n>/head`）与 notes（`refs/notes/npc-push`）引用，
`git ls-remote` 会一并列出——镜像脚本只处理 `refs/heads/*` 和 `refs/tags/*`。

## 3. 凭据

CNB 的 Personal Access Token（git 相关 scope）：

| 位置 | 内容 |
|---|---|
| 生产机 `ocdev.aixifs.com` | `/root/.git-credentials`，`credential.helper = store`，**用户名固定 `cnb`** |
| 同机条目 | 按仓库路径分四条：`Octop` / `weixin-ClawBot-API` / `obsidian-xiaolvshu` / `WeChatBridge` |
| GitHub Actions | 仓库 Secrets `CNB_TOKEN`（必填）、`CNB_USERNAME`（选填，默认 `cnb`）、`CNB_REPO`（选填，默认 `mengxa.com/Octop`） |
| Octop-electron 的 GitHub Actions | 仓库 Secrets `CNB_TOKEN`（必填）、`CNB_USERNAME`（选填，默认 `cnb-api`）、`CNB_REPO`（选填，默认 `mengxa.com/Octop-electron`）——2026-12-01 才补上，见 §7.1 |
| 开发机（Windows） | `C:\Users\huawei\.git-credentials`，2026-11-01 从生产机同步 `Octop` 那一条 |

凭据文件形如：

```
https://cnb:<TOKEN>@cnb.cool/mengxa.com/Octop.git
```

生产机上的 `cnb` remote 与本机一致，因此同一份凭据在两边通用。

## 4. 触发链

| 触发者 | 位置 | 作用 |
|---|---|---|
| GitHub Actions | `.github/workflows/mirror-to-cnb.yml` | 推 GitHub 后即时同步（秒级）；全分支 + 全标签；只快进不带 force |
| 生产机 cron | `/etc/cron.d/cnb-git-sync-all` → `/usr/local/bin/cnb-git-sync-all` | 每天 01:40 同步四个仓库（含 Octop） |
| GitHub Actions | 同上工作流的 `schedule`（30 18 * * *，UTC+8 02:30） | 兜底；fork 下 schedule 通常不触发 |
| 生产机 cron | `/etc/cron.d/cnb-check` | 每 4 小时 CNB → GitHub 只读体检，只报告不 merge |
| 本机 cron（Octop-electron） | 本机 crontab：`13 * * * *` → `/opt/Octop-electron/scripts/sync_github_to_cnb.sh` | 每小时同步 Octop-electron（GitHub → CNB）；生产机那张表里没有这个仓 |

## 5. 远程配置（生产机与开发机现已对齐）

```
remote.origin.url      git@github.com:zhuimeng2026-hub/Octop.git
remote.origin.fetch    +refs/heads/*:refs/remotes/origin/*
remote.origin.pushurl  git@github.com:zhuimeng2026-hub/Octop.git
remote.origin.pushurl  https://cnb.cool/mengxa.com/Octop.git      ← 双写
remote.cnb.url         https://cnb.cool/mengxa.com/Octop.git
remote.cnb.fetch       +refs/heads/*:refs/remotes/cnb/*
```

`origin` 挂两个 pushurl，所以 `git push origin` 会**同时**写 GitHub 和 CNB。

> **坑：多 pushurl 会污染远程追踪引用。**
> `git push` 成功后会更新 `refs/remotes/origin/*`；即使只有其中一个 pushurl 真正写成功，
> 追踪引用也可能指向"只存在于另一端"的提交。这就是 `scripts/sync_github_to_cnb.sh`
> 坚持用 `git ls-remote` 取权威 SHA、显式 `git push cnb "$sha:refs/heads/$branch"`、
> 绕开 `git push origin` 的原因（见脚本第 68-70 行注释）。
>
> **结论：日常同步用 `git push cnb`，不要用 `git push origin`。**

## 6. 本机（Windows / Git Bash）跑同步脚本

脚本 `scripts/sync_github_to_cnb.sh` 默认面向 Linux 生产机，本机要处理两处：

| 坑 | 现象 | 处理 |
|---|---|---|
| Git Bash 没有 `flock`（util-linux 才有） | 脚本检测不到 `flock` 时**直接退出（exit 2）并说明原因** | 装 util-linux 的 `flock`，或放一个最小 shim；不要再靠"静默跳过" |
| `REPO_DIR` 默认 `/opt/Octop` | 找不到仓库直接退出 | 显式传 `REPO_DIR=D:/Octop` |

```bash
mkdir -p /tmp/octop-shim && printf '#!/bin/sh\nexit 0\n' > /tmp/octop-shim/flock && chmod +x /tmp/octop-shim/flock
REPO_DIR='D:/Octop' GIT_TERMINAL_PROMPT=0 PATH="/tmp/octop-shim:$PATH" bash scripts/sync_github_to_cnb.sh
```

> 以前缺 `flock` 时脚本会打印"已有同步任务在运行"后 `exit 0`，cron 记为同步成功、
> 实际什么都没同步。现在改为显式报错退出（exit 2），不会再有"假成功"。

`GIT_TERMINAL_PROMPT=0` 是保险：凭据缺失时直接失败，而不是卡住等输入。

脚本产物落在 `$REPO_DIR/.git-sync/`（`latest-report.md` + `anomalies/<ts>.md`），
该目录已在 `.gitignore` 里，不会脏工作区。

### 脚本行为要点

- **只快进，不 force**：CNB 端被直接改动导致分叉时推送被拒 → 记为异常 → 交人工判断。
- **陈旧分支清理**（第 160-211 行）：CNB 独有且内容已并入 `main`/`develop` 的分支会被删除；
  内容独有的保留并记录。判定用 `merge-base --is-ancestor` + `git cherry`（patch-id）双保险，
  避免 cherry-pick / rebase 过的分支被误判为"未合并"。
- **CNB 独有的 `ci/reports` 会被保留** —— 它是 CI 的 pytest 失败清单分支，内容不在主线。

## 7. 验证结论（2026-11-01，开发机）

| 检查 | 命令 | 结果 |
|---|---|---|
| 匿名读 | `git ls-remote https://cnb.cool/mengxa.com/Octop.git` | ✅ 公开可读 |
| SSH 通道 | `git ls-remote git@cnb.cool:mengxa.com/Octop.git` | ❌ `Network is unreachable`（到 22 端口不通） |
| 凭据解析 | `git credential fill` (host=cnb.cool) | ✅ `username=cnb` + token 长度 27 |
| 推送通道认证 | `git push --dry-run cnb main` | ✅ `Everything up-to-date` |
| 双通道认证 | `git push --dry-run origin main` | ✅ 两行 `Everything up-to-date`（GitHub SSH + CNB HTTPS 各一） |
| 引用一致性 | `git ls-remote --heads --tags origin` vs `cnb` | ✅ 逐条一致，唯一差异是 CNB 独有的 `ci/reports` |
| 脚本实跑 | `scripts/sync_github_to_cnb.sh`（REPO_DIR=D:/Octop） | ✅ 9 分支 + 4 组标签全部 ✓，报告"已对齐"，退出码 0 |

### 已知缺口

**per-ref 写权限未被实证。** 上述推送全是 no-op——两端 SHA 本就一致，git 在**本地**就判定
`Everything up-to-date`，push 命令根本没有发到服务端，服务端的写权限检查一次都没执行过。

严格结论是：**token 有效、读权限确认、写权限缺一次真实落盘的证据**。
CNB 按仓库授权，认证能过说明该 token 覆盖 `mengxa.com/Octop`；另外生产机上
**同一份凭据每天 01:40 在成功推送**，这本身就是写权限的持续证明。

要补实证，两条命令任选（都不会污染主线）：

```bash
# A. 真写一次再删
git push cnb HEAD:refs/heads/tmp/cred-check && git push cnb --delete tmp/cred-check

# B. 非快进探测（不产生任何改动）：用一个不在 main 历史里的提交推 main，
#    服务端必然拒绝，但拒绝原因能反证写权限——non-fast-forward = 权限通过，
#    not allowed to push = 权限真有问题
git push cnb 606362301c06c735fb48fca687d4a33c88a124b7:refs/heads/main
```

### 7.1 Octop-electron 的镜像链路（2026-12-01）

这个 fork 的坐标和上文 §2 不是一回事，别照抄：

| | 上文（Octop） | 本仓（Octop-electron） |
|---|---|---|
| GitHub | `zhuimeng2026-hub/Octop` | `zhuimeng2026-hub/Octop-electron` |
| CNB | `mengxa.com/Octop` | `mengxa.com/Octop-electron` |
| CNB 用户 | `cnb`（`CNB_TOKEN_OCTOP`，绑在该单库上） | `cnb-api`（`CNB_TOKEN_WECHATBRIDGE_API`）——填错会 403 |

**之前工作流是空转的**：仓库没配 `CNB_TOKEN` secret，推送步骤的 `if: env.CNB_TOKEN != ''`
每次都判假跳过，而 run 照样显示 success——是"绿灯但没同步"，比报错更难发现。
2026-12-01 补齐 Secret 并顺手修了三处：

- 默认值改成 `mengxa.com/Octop-electron` + `cnb-api`（原值是上游 Octop 仓的坐标，配了 Secret 也会推错地方）；
- 校验从"两边引用全集合 diff"改成**子集比较**（origin 有的 ref，CNB 必须有且 SHA 相同；CNB 独有的只列不判红）——
  口径与 `scripts/sync_github_to_cnb.sh` 一致，`ci/reports` 与 `v1.5.3-wechat-fastlogin` 在 GitHub 上永远不存在，
  全集合 diff 必然恒红；
- Secret 缺失时补一个 warn 步骤，用 `::warning::` 标注"本次没有推送"，不让空跑伪装成同步成功。

本机另加一条**每小时** cron 跑 `scripts/sync_github_to_cnb.sh` 作为工作流之外的兜底
（生产机 `cnb-git-sync-all` 的表里没有这个仓）：

```bash
13 * * * * PATH=/usr/local/bin:/usr/bin:/bin HOME=/root GIT_TERMINAL_PROMPT=0 \
 REPO_DIR=/opt/Octop-electron /opt/Octop-electron/scripts/sync_github_to_cnb.sh \
  >> /opt/Octop-electron/scripts/logs/cnb-sync.log 2>&1
```

验证证据：

| 检查 | 结果 |
|---|---|
| dispatch run 46573879745 | `Mirror to CNB` → completed success（不再是 skipped）；3 分支 + 2 标签推送；verify 段列出 CNB 独有标签但未判红 |
| 端到端写入 | 在 GitHub 建 `tmp/mirror-selftest`，**10 秒内**出现在 CNB（push 事件触发的工作流），两端 SHA 一致；随后两端均已删除 |
| 本机 cron | 12:13:08 自动触发，报告"全部引用已对齐"，退出码 0 |
| Actions 是否计费 | 不计费：公开仓库用标准托管 runner 免费（`github.com/pricing` 与官方计费文档都写明 public repositories free；larger runner 才会收费） |

两个踩过的坑：

- **fine-grained PAT 改权限是延迟生效的**——实测约 3–5 分钟后 `actions/secrets` 才从 403 转 200。
  别一改完就判定没生效就去重建 token；先隔几分钟再探。
- **`Secrets` / `Variables` 是独立于 `Actions` 的仓库权限**。只勾 `Actions` 读写，写 Secret 的接口依然 403
  （`actions/permissions`、`environments` 能读，`actions/secrets`、`actions/variables` 403 就是这个症状）。

### 7.2 本仓本机 remote 配置（2026-12-01 起：GitHub 为唯一可写源）

⚠️ **§5 的双写配置是上游 `Octop` 仓的历史状态，不要照抄到本仓。**
本仓（Octop-electron）已明确改为**单向**：本机只推 GitHub，CNB 由
`.github/workflows/mirror-to-cnb.yml` + 本机每小时 cron 同步过来。

本机 `C:\Octop-electron` 现在的配置：

| 项 | 值 | 说明 |
|---|---|---|
| `origin` (fetch/push) | `git@github.com:zhuimeng2026-hub/Octop-electron.git` | **唯一可写目标** |
| `cnb` (fetch) | `https://cnb.cool/mengxa.com/Octop-electron` | 只读镜像，仅用于排障比对 |
| `cnb` (push) | `DISALLOWED:CNB is a read-only mirror; push to GitHub origin instead` | 人为设置的哨兵 URL，直推必失败 |
| `push.default` | `simple` | 显式固定，避免被改成 `matching` 后误推 |
| 本地分支 upstream | 全部指向 `refs/remotes/origin/*` | 关键：`git remote rename` 会把 upstream 一起改名，必须逐个改回来 |

改完后的 `git remote -v`：

```
cnb     https://cnb.cool/mengxa.com/Octop-electron (fetch)
cnb     DISALLOWED:CNB is a read-only mirror; push to GitHub origin instead (push)
origin  git@github.com:zhuimeng2026-hub/Octop-electron.git (fetch)
origin  git@github.com:zhuimeng2026-hub/Octop-electron.git (push)
```

复现配置（若换机器或误改回来）：

```bash
git remote rename origin cnb
git remote add origin git@github.com:zhuimeng2026-hub/Octop-electron.git
git config push.default simple
git config remote.cnb.pushurl "DISALLOWED:CNB is a read-only mirror; push to GitHub origin instead"
git fetch origin --prune && git fetch cnb --prune
# upstream 必须逐分支改到 origin，否则 git push 仍会推 cnb
git branch --set-upstream-to=origin/main main
git branch --set-upstream-to=origin/develop develop
git branch --set-upstream-to=origin/feature/develop-quality-review-2026-12-01 feature/develop-quality-review-2026-12-01
# GitHub 上不存在的分支直接去掉 upstream，别留 cnb 的
git branch --unset-upstream feature/login-video-chain-alignment
git branch --unset-upstream g2/render
```

**为什么不做双向流水线**：双向会让"直推 CNB"被自动回灌掩盖，冲突需要人工仲裁，
且可能静默丢代码。现在的"分叉即红"是熔断器：CNB 一旦被直推产生分叉，镜像推送被拒、工作流变红，
逼迫人工处理。恢复规则见 §8 —— 必须把 CNB 独有提交 **merge 回 GitHub**（保留祖先关系），
再由流水线快进同步到 CNB；**不要 cherry-pick**（SHA 会变，两端判定仍分叉）。

例外：确需从本机写 CNB 时（极少，通常不该发生），临时解除保护：

```bash
git config remote.cnb.pushurl https://cnb.cool/mengxa.com/Octop-electron.git
# ... 操作完立即恢复 ...
git config remote.cnb.pushurl "DISALLOWED:CNB is a read-only mirror; push to GitHub origin instead"
```

验证证据（2026-12-01）：

| 检查 | 结果 |
|---|---|
| `git push --dry-run`（当前分支） | `To github.com:zhuimeng2026-hub/Octop-electron.git`；因本地落后 2 个提交被拒（non-fast-forward），方向正确 |
| `git push cnb --dry-run main` | `Could not resolve hostname disallowed` —— 保护生效 |
| 切换前后两端引用 | 完全一致：`main` `42bb0aa7`、`develop` `bd28772c`，8 个分支逐一相同 |

**同步链路的标签口径坑（2026-12-01，已修）**：`v1.5.4` 在 GitHub 与 CNB 的 annotated tag
对象 SHA 不同（`9566fbda` vs `cac5fac0`），但都指向同一 commit `42bb0aa7`。
原镜像逻辑拿 tag 对象 SHA 比对并直接 `git push <sha>:refs/tags/<tag>`，
导致推送被 `already exists` 拒绝、工作流恒红（run `46670072308`）。
现已同时修 `.github/workflows/mirror-to-cnb.yml` 与 `scripts/sync_github_to_cnb.sh`：

- 推送前若两端标签指向同一 commit，跳过 —— 内容等价，无需覆盖；
- 校验时用 `^{}` 解引用后的 commit SHA 做规范化比较，不再比 tag 对象 SHA。

两端引用规范化后唯一差异是 CNB 独有的 `v1.5.3-wechat-fastlogin`，按口径只报告、不判红。
修复后 run `46670676596` 全绿（`Mirror to CNB` 步骤成功），两端
`feature/develop-quality-review-2026-12-01` 均为 `5bb97ceb`。

> 本地 `main` / `develop` 显示 behind 90 / 62 是历史快照（长期未 fetch GitHub），
> 不是远端异常。推送前先 `git fetch && git rebase origin/<branch>`。

## 8. 排障速查

```bash
# 两端引用差异
git ls-remote --heads --tags origin | sort > /tmp/o.txt
git ls-remote --heads --tags cnb    | sort > /tmp/c.txt
diff -u /tmp/o.txt /tmp/c.txt

# CNB 端多出来的提交
git log --oneline origin/main..cnb/main

# 生产机同步报告
ssh ocdev.aixifs.com cat /opt/Octop/.git-sync/latest-report.md
ssh ocdev.aixifs.com cat /var/log/cnb-check.log | tail -50
```

## 9. 另一个本地陷阱：`uv.lock` 被私有源污染

在局域网私有源（如 `http://192.168.20.173:4874/simple/`）上跑过 `uv sync` 之后，
`uv.lock` 里所有 `source = { registry = ... }` 会被改写成私有源地址（248 处），
**直接提交会导致 CI 在公网拉不到包**。恢复：

```bash
git restore uv.lock
```

提交前用 `git diff --stat uv.lock` 检查是否出现大量 `source` 行变更。
