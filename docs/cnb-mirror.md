# CNB 镜像链路（GitHub → CNB）

> 本文档记录 Octop 仓库的 GitHub → CNB 单向镜像链路：仓库地址形态、凭据存放位置、
> 触发链、本机与生产机的 git 远程配置，以及 2026-11-01 在开发机上的验证结论。
>
> 相关文件：`.cnb.yml`（CNB 流水线）、`.github/workflows/mirror-to-cnb.yml`（镜像工作流）、
> `scripts/sync_github_to_cnb.sh`（同步脚本）。
>
> 凭据部分（`~/.git-credentials` 的 path 级条目、`credential.useHttpPath` 匹配规则、
> 体检自愈脚本）另见 [git-credentials.md](git-credentials.md)。

## Octop-electron 当前镜像规则

GitHub 是 `develop` 和 `main` 的合并入口。GitHub Actions
只向 CNB 快进推送这两条分支，并逐条校验提交 SHA。
功能分支、修复分支和标签由各平台自行管理，镜像任务跳过这些引用及分支清理。

在 CNB 开发的改动可按任务从 CNB 导入 GitHub 的一个独立分支，再提 PR 合入
`develop`。通过发布验证的代码再进入 `main`。如果 CNB 的 `main` 或
`develop` 已存在独有提交，先通过 GitHub PR 合入这些提交并保留其祖先关系，
再重跑镜像。快进推送会拒绝覆盖任何一侧的历史。

下文早期的全分支、标签、双写和自动清理记录用于历史排障。部署时需让默认分支上的
Actions 定义和生产机定时任务使用本节对应的新版本。GitHub Actions 无法取得
`CNB_TOKEN` 时会报告失败，可手动运行 `scripts/sync_github_to_cnb.sh` 补同步
（本机原有的每小时 cron 已停用，见 §4.1）。

## 1. 链路总览

```
        push                                  push (CI)
   ┌──────────┐                          ┌───────────────┐
   │  GitHub  │ ───────────────────────► │     CNB       │
   │  origin  │  mirror-to-cnb.yml       │ mengxa.com/   │
   │  zhuimeng2026-hub/Octop             │    Octop      │
   └──────────┘                          └───────────────┘
        ▲                                       ▲
        │ 01:40 cron (4 repos)                 │ (schedule 已摘除)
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
| ~~GitHub Actions schedule~~ | ~~同上工作流的 `schedule`（30 18 * * *，UTC+8 02:30）~~ | **已于 2026-12-02 摘除**，见 §4.1 |
| 生产机 cron | `/etc/cron.d/cnb-check` | 每 4 小时 CNB → GitHub 只读体检，只报告不 merge |
| ~~本机 cron（Octop-electron）~~ | ~~本机 crontab：`13 * * * *` → `/opt/Octop-electron/scripts/sync_github_to_cnb.sh`~~ | **已于 2026-12-02 停用**（见 §4.1）。原为每小时同步 Octop-electron；Actions 工作流已能覆盖同样的内容 |

### 4.1 本机每小时 cron 已停用（2026-12-02）

本机原先有一条 `13 * * * *` 的 cron 跑 `scripts/sync_github_to_cnb.sh`，每小时同步一次
Octop-electron。它当初被加上的两条理由，到 2026-12-02 都不成立了：

1. **「Actions 工作流推不动」**——当时本仓没配 `CNB_TOKEN` secret，推送步骤
   `if: env.CNB_TOKEN != ''` 每次判假跳过，而 run 照样显示 success（"绿灯但没同步"）。
   2026-12-01 补齐 Secret 并修了默认仓库坐标与校验口径，工作流自此真的在推。
2. **「凭据是第二份拷贝，轮换时容易漏」**——这条理由当时成立，但工作流的
   `CNB_TOKEN` 与本机 `~/.git-credentials` 是两处独立来源，停掉本机 cron 并不减少
   轮换面；反而**多一份要维护的拷贝**。

停用后实测（2026-12-02 11:16）：PR#19 合并 → Actions 镜像推 `develop` 到
`e71ec36d` → CNB 侧 `git ls-remote cnb develop` 已是同一个 SHA。镜像链路没有断。

**两个副作用要记住**：

- **本机 cron 不再清理 CNB 上的陈旧分支**。旧脚本有「CNB 独有分支且内容已并入
  main/develop 才删」的逻辑（`merge-base --is-ancestor` + `git cherry` patch-id 双证据，
  判定失败则保守保留）。新脚本只处理 main/develop，这段逻辑整个没有了。
  **从 origin 删分支后，CNB 上不会自动清理，需要手动删。**
- **本机 cron 直接执行主工作区里的脚本**（`/opt/Octop-electron/scripts/...`），
  而主工作区分支随时会被切。分支切换或 rebase 进行中时，cron 可能跑到
  半切换状态的脚本。停用后这个隐患一并消失。

### 4.2 Actions 的 `schedule` 触发器已摘除（2026-12-02）

工作流原本还有一条 `schedule: - cron: '30 18 * * *'`（每天北京时间 02:30），
触发后跑的是**和 push 触发完全同一个 job**。它已连同本机 cron 一起摘除。

摘它的理由，除了「push 触发已经覆盖同样的内容」之外，主要是它自己的战绩：

| 日期 | 结论 | 实际发生了什么 |
|---|---|---|
| 2026-11-30 | success | 当时 `CNB_TOKEN` 还没配 → 推送步骤**静默跳过**，是「绿灯但没同步」 |
| 2026-12-01 | **failure** | `failed to push some refs`（分支刚创建时的镜像竞态，PR#14 修的） |

**它从来没有独立成功同步过一次。** 需要手动补同步时用 `workflow_dispatch`。

> ⚠ 注意「schedule 跑在 GitHub 托管的 runner 上」这件事：镜像方向是
> GitHub → CNB，全程不经过本机，所以「本机在内网」不影响它能不能跑。
> 摘它不是因为内网，是因为它冗余且不可靠。
>
> 同样地，**CNB 这边的 `.cnb.yml` 流水线大概率已经是历史遗留**——它最后一次改动是
> 2026-11-01，头里那句「GitHub Actions 在本仓库被禁用（token 无 admin 权限）」
> 今天已不成立；GitHub 侧的 `ci.yml`（2026-12-02）、`release.yml`（2026-11-29）
> 都在活跃维护，已完整覆盖 tag → 构建 → Release → 级联那条链路。
> 要不要把 CNB 流水线整体退休，得先确认 CNB 上的 NPC bot 提 PR 链路还在不在用。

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

本机原本另加一条**每小时** cron 跑 `scripts/sync_github_to_cnb.sh` 作为工作流之外的兜底
（生产机 `cnb-git-sync-all` 的表里没有这个仓）。**该 cron 已于 2026-12-02 停用**，见 §4.1。

<details>
<summary>已停用的每小时 cron 原文</summary>

```bash
13 * * * * PATH=/usr/local/bin:/usr/bin:/bin HOME=/root GIT_TERMINAL_PROMPT=0 \
 REPO_DIR=/opt/Octop-electron /opt/Octop-electron/scripts/sync_github_to_cnb.sh \
  >> /opt/Octop-electron/scripts/logs/cnb-sync.log 2>&1
```

</details>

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

### 7.2 本地凭据扫描钩子会拦镜像推送（2026-12-01 事故与修法）

本机装了 gstack 的 `redact_prepush_hook`（`~/.claude/skills/gstack/bin/gstack-redact install-prepush-hook`
装的 `.githooks/pre-push`，仓库 `core.hooksPath=.githooks`）。它**会对镜像脚本的每一次 `git push cnb` 生效**。

**事故**：装上钩子后的 13:13 / 14:13 / 15:13 三轮 cron，`develop` 分支推送连续失败，
报告里写的是：

```
分支 develop 推送失败：...printed more than 64 MiB, more than the guard reads in one pass
(ENOBUFS, SPAWN_OUTPUT_INCOMPLETE) ...
```

**根因**：钩子靠本地 `refs/remotes/cnb/*` 计算"这次推送新增了哪些提交"。镜像脚本原先在推送前
**从不知道 CNB 端的 tip**，钩子拿不到远端 tip 就退化成"扫全历史"，diff 一旦超过 64 MiB 就
fail-closed 把推送整个拦掉。于是：

- 报告里是 ENOBUFS，**和真正的失败原因毫无关系**——真正的失败（CNB 端分叉）被掩盖了；
- 而且是 fail-closed：**扫不动就拦**，不会退让成放行。

**修法**（`scripts/sync_github_to_cnb.sh`）：在推送循环**之前**先拉一次 CNB 的分支现状
（`git_cnb fetch --no-tags "$CNB_REMOTE" "+refs/heads/*:refs/remotes/$CNB_REMOTE/*"`），
只更新本地追踪引用、不动 CNB 端任何东西。钩子因此能算出正确范围，报告里也会显示真正的失败原因。

**两个配套前提**：

- **cron 的 PATH 里必须有 `bun`**：钩子体是 `bun .../gstack-redact-prepush`，而 bun 原本只在
  nvm 目录里，cron 的干净 PATH（`/usr/local/bin:/usr/bin:/bin`）取不到 → 每次 push 都会因找不到
  bun 而失败。已建软链 `/usr/local/bin/bun`。
- **`.githooks/pre-push` 必须进 `.gitignore`**：它是机器特定的（写死了 `/root/.claude/...` 绝对路径），
  不能入库。用一条 glob `.githooks/pre-push*`，同时覆盖主钩子文件和 gstack 链式保留的那个
  带 local 后缀的文件；写成两条时，那个 local 后缀会被扫描器的 internal.hostname 规则
  当成内网主机名，每次推送多报一条 MEDIUM。

### 7.3 CNB 端 develop 与 GitHub 分叉：2026-12-01 已解决（留档）

镜像是**单向**的（GitHub → CNB），CNB 端被直接改动不会自动回灌 GitHub。当天 CNB 的 `develop`
一度比 GitHub 多 3 个提交（都只在 CNB 上，来源是别处直推 CNB）：

```
2665d455 fix(desktop): 恢复桌面壳左下角的账号昵称与头像
118252ed fix(build): 构建前强杀残留 Octop 进程，避免文件占用导致打包失败
ac2e952e fix(desktop): 修复微信快速登录桥被旧实现覆盖
```

三者的父提交都是 `bf0ae3c8`（GitHub develop 当时的 tip），是干净的分叉点。镜像脚本只做快进推送、
不带 force，因此 `develop` 每轮都报 `non-fast-forward` 并记进 `.git-sync/anomalies/`——
**这是设计行为，不是故障**，其余分支照常同步。

**已采取的解法**（选"把 CNB 端的改动带回 GitHub"这条路）：merge `cnb/develop` 进 `develop`
（merge commit `6aad74da`），推到 GitHub 后镜像随即自动快进 CNB，两端重新对齐。
另一条路是 `git push --force-with-lease cnb <github 的 sha>:refs/heads/develop` 丢弃 CNB 端改动
（先备份到分支才不会丢），本次没用。

**下次再遇到同样的现象**，先按下面确认是不是同一类分叉，再决定走哪条路：

```bash
git -C /opt/Octop-electron -c credential.helper= -c 'credential.helper=store --file=/tmp/iso-cred' \
        -c credential.useHttpPath=true ls-remote cnb   # CNB 端现有引用
git -C /opt/Octop-electron log --oneline origin/develop..refs/remotes/cnb/develop   # 只在 CNB 的提交
```

跑 git 前先隔离凭据，理由见 `scripts/sync_github_to_cnb.sh` 第 0 节的说明（不隔离会让
credential store 把共享的 path 级条目折叠掉）。

### 7.4 推送顺序约定：只推 GitHub，CNB 由流水线同步

**本机不再直推 CNB**（2026-12-01 起）。`cnb` remote 的 pushurl 已设为哨兵，
`git push cnb` 会直接失败；所有推送走 GitHub 的 `origin`。约定只有一条：
**同一批提交只推 GitHub，让镜像单向搬过去；不要只推 CNB。**

| 做法 | 结果 |
|---|---|
| 只推 GitHub，交给脚本/工作流搬到 CNB | ✅ 唯一推荐路径；工作流推送后即时同步 + 校验 |
| 直推 CNB，同一批也推 GitHub | 两端能一致，但本机哨兵已拦，属于绕过约定 |
| 直推 CNB，没推 GitHub | ❌ CNB 单边前进 → 分叉熔断（见 §7.3），凭据钩子还会把原因掩盖成 ENOBUFS（见 §7.2） |

同步由 GitHub Actions 自动完成：push 后即时同步（每天 02:30 的 `schedule` 兜底已于 2026-12-02 摘除）。
推的都是 GitHub 上的权威 SHA，不需要人工在两端各推一次。
（本机原有的每小时 cron 已于 2026-12-02 停用，见 §4.1。）

**什么时候会不一致**：同一批提交里，CNB 侧推成功、GitHub 侧被拒（常见于并发会话各自提交、
GitHub 那边非快进），就会只留下 CNB 单边前进。2026-12-01 那 3 个提交就是这么来的——
它们是在**另一台机器**上提交并只推到 CNB 的（作者身份 `zhuimeng2025@gmail.com` /
`webheat@gmail.com` 在本机 git 配置里根本不存在），不是本机推的。

**已经不一致时的处置**：优先"把 CNB 端 merge 回 GitHub"（保留内容），其次才是
`--force-with-lease` 覆盖（丢弃内容，先备份到分支）。步骤见 §7.3。

### 7.5 同名标签：两边对象不同、提交相同（2026-12-01）

CNB 的发布流水线会**用自己的机器身份再打一遍同名 tag**：

```
GitHub 侧 v1.5.4 → tagger webheat <webheat@gitee.com>，消息「发布 1.5.4」
CNB   侧 v1.5.4 → tagger cnb.dQ1kL4C0gHA <...@noreply.api.cnb.cool>，消息「create tag v1.5.4 for release」
```

两边指向的是**同一个提交**（`42bb0aa7`），但标签对象 SHA 不同。后果：

- 按对象 SHA 比对 → 两端永远"不一致"，每轮报一次假异常；
- 硬推 → git 以 `already exists` 拒掉（tag 不会被快进更新）；
- 而"远端标签对象没拉到本地"时，凭据扫描钩子会退化成扫整棵树，超 64 MiB 上限就
  fail-closed 拦掉推送，报成 ENOBUFS，把真正的原因掩盖（§7.2）。

**处理口径**：标签按**解引用后的提交**比对，不按标签对象 SHA。脚本现在推送前和校验时
都比 `^{commit}`——一致就跳过推送并记一行执行记录（"标签对象元数据不同"），不一致才算
真异常。`v1.5.2` / `v1.5.3` / `v1.5.4` 三个都属于这一类。

**2026-12-01 补记**：脚本早就按这个口径处理了，但 **Actions 工作流没跟上**——
`.github/workflows/mirror-to-cnb.yml` 原来直接推标签**对象** SHA，于是每次推送都被
git 以 `! [rejected] ... -> v1.5.4 (already exists)` 拒掉，工作流整轮变红；标签又
没法快进，所以这个拒绝无法靠重试消除。工作流的推送与校验两段现已改成按解引用后的
提交比对，提交相同就跳过推送（同样只记一行"标签对象元数据不同"）。

## 7.6 工作流里单个 ref 失败会中断整条镜像（2026-12-01 修复）

`mirror-to-cnb.yml` 的推送循环原来跑在 `set -euo pipefail` 下，**任何一个 ref 被拒绝
就整个 job 中止**——循环是 `git ls-remote … | while read …` 的管道子 shell，失败退出
会让后面还没推的分支**根本没机会推**。

实测（2026-12-01）：CNB 端 `feature/develop-quality-review-2026-12-01` 被直推了 5 个
提交，与 GitHub 分叉，镜像推该分支必然被拒。工作流在它上面就中止了，
`feature/wechat-quick-login-lna-fix`、`main` 等后面的分支一次都没推过——只有本机的
cron 脚本还在把它们补上（脚本一直是**逐分支容错**的：单个失败记进
`.git-sync/anomalies/`，其余分支照推）。

现已改成：推送循环里每个 ref 用 `if ! git push …; then echo "::error::…"; fi`，
失败只记一条 error 就继续推剩下的分支；**红绿由后面的 verifying 段统一判定**
（它比对全量引用，不一致就 `exit 1`）。这样单个分叉的分支不会再连累其他分支，
而真正的分叉依然会让工作流变红、等着人工介入。

实测（本地两个裸仓构造分叉 + 缺分支）：分叉分支被拒后，缺失的分支照推成功，
verifying 段仍如实报 `不一致` 并以退出码 1 结束。

**这条故障的另一半是数据问题**：CNB 端多出来的提交要带回 GitHub。
GitHub 端是 CNB 端祖先时（`merge-base --is-ancestor` 成立），直接把 CNB 的 tip
推到 GitHub 即可，是纯快进、不丢内容、不需要 force：

```bash
git push origin cnb/<分支>:<分支>
```

**两端都有独有提交时**（真分叉，比如 CNB 直推了 A、GitHub 推了 B），快进不成立，
按 §7.3 的口径 merge CNB 端回 GitHub：把 `cnb/<分支>` 合进本地同名分支再推，
GitHub 上多一个 merge commit，镜像随即快进 CNB，两端重新对齐。

2026-12-01 19:54 实测过一次：`develop` 在 CNB 上有 8 个提交（含
`merge(feature/wechat-quick-login-lna-fix)` 27f2e523），GitHub 上只有 1 个
（镜像修复提交），两边互不含对方。`git merge --no-ff cnb/develop` 后推 GitHub，
再跑一次 `scripts/sync_github_to_cnb.sh`，两端即对齐，工作流转绿。

### 7.7 本机 remote 配置：GitHub 为唯一可写源（2026-12-01）

⚠️ **§5 的双写配置是上游 `Octop` 仓的历史状态，不要照抄到本仓。**
本仓（Octop-electron）本机 `C:\Octop-electron` 现在的配置：

| 项 | 值 | 说明 |
|---|---|---|
| `origin` (fetch/push) | `git@github.com:zhuimeng2026-hub/Octop-electron.git` | **唯一可写目标** |
| `cnb` (fetch) | `https://cnb.cool/mengxa.com/Octop-electron` | 只读镜像，仅用于排障比对 |
| `cnb` (push) | `DISALLOWED:CNB is a read-only mirror; push to GitHub origin instead` | 人为设置的哨兵 URL，直推必失败 |
| `push.default` | `simple` | 显式固定，避免被改成 `matching` 后误推 |
| 本地分支 upstream | 全部指向 `refs/remotes/origin/*` | 关键：`git remote rename` 会把 upstream 一起改名，必须逐个改回来 |

**关键坑**：`git remote rename origin cnb` 会把所有本地分支的 upstream 一起改成
`refs/remotes/cnb/*` —— 不改回来的话 `git push` 仍会推到 CNB。哨兵只拦显式 `git push cnb`，
挡不住 upstream 指向 cnb 的默认推送。

复现配置（换机器或误改回来时）：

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
# GitHub 上不存在的分支直接去掉 upstream
git branch --unset-upstream feature/login-video-chain-alignment
git branch --unset-upstream g2/render
```

**为什么不做双向流水线**：双向会让"直推 CNB"被自动回灌掩盖，冲突需要人工仲裁，
且可能静默丢代码。现在的"分叉即红"是熔断器：CNB 一旦被直推产生分叉，镜像推送被拒、
工作流变红，逼迫人工处理。恢复规则见 §7.3 —— 必须把 CNB 独有提交 **merge 回 GitHub**
（保留祖先关系），再由流水线快进同步到 CNB；**不要 cherry-pick**（SHA 会变，两端判定仍分叉）。

例外：确需从本机写 CNB 时（极少，通常不该发生），临时解除保护：

```bash
git config remote.cnb.pushurl https://cnb.cool/mengxa.com/Octop-electron.git
# ... 操作完立即恢复 ...
git config remote.cnb.pushurl "DISALLOWED:CNB is a read-only mirror; push to GitHub origin instead"
```

验证证据（2026-12-01）：

| 检查 | 结果 |
|---|---|
| `git push --dry-run` | `To github.com:zhuimeng2026-hub/Octop-electron.git`，方向正确 |
| `git push cnb --dry-run main` | `Could not resolve hostname disallowed` —— 哨兵生效 |
| 切换前后两端引用 | 完全一致：`main` `42bb0aa7`、`develop` `bd28772c` |
| 合入 develop 后 | run `46670676596` / `46670879897` 全绿（分支同步） |

> 本地 `main` / `develop` 曾显示 behind 90 / 62 是长期未 fetch GitHub 的历史快照，
> 不是远端异常。推送前先 `git fetch && git rebase origin/<branch>`。

## 7.8 分支刚创建时的镜像竞态（2026-12-02 修复）

**现象**：2026-12-02 07:07 把 `feature/docs-backlog-b009` 推到 GitHub，**1 秒后**
又把 `develop` 推上去。`develop` 那轮镜像（run `46766634114`）变红，报的是：

```
push branch feature/docs-backlog-b009 8a07687b
fatal: bad object 8a07687bdf65c78d98f4f0d6d214525163853807
fatal: the remote end hung up unexpectedly
error: failed to push some refs to 'https://cnb.cool/…git'
::error::CNB 缺少 refs/heads/feature/docs-backlog-b009（origin 8a07687b…）
::error::CNB 与 origin 的引用仍不一致，请人工介入
```

**根因**：`actions/checkout` 只 checkout **触发事件那一个 ref**，别的分支的提交对象
本地并不存在；而工作流按 SHA 推送（`git push cnb <sha>:refs/heads/<branch>`），
对象缺失就报 `fatal: bad object`。b009 是在 runner 取完 develop 之后才推上 GitHub 的，
runner 手上没有这个对象 → 推不上 CNB → verifying 段判「CNB 缺少这个 ref」→ 整条 run 变红。

**这不是数据问题**：CNB 端当时也确实没有这个分支；b009 自己的那轮镜像（run
`46766655222`，checkout 就是 b009）随后把它推了过去，两端随即对齐。

**修法**（工作流与本机脚本两处同治）：

1. **先全量 fetch 再镜像**：工作流推送前跑
   `git fetch --no-tags --force origin '+refs/heads/*:refs/remotes/origin/*'`，
   把所有分支 tip 的对象取到本地——竞态窗口就此消失。
2. **对象仍拿不到就跳过，不判红**：分支在 fetch 之后、推送之前才创建时，
   逐分支补一次定向 fetch；仍拿不到就记一条 warning 跳过，
   留给下一轮工作流补齐（本机每小时 cron 已于 2026-12-02 停用，见 §4.1）。
   工作流把这类 ref 记进 `/tmp/unmirrored-refs.txt`，**verifying 段不再把它们算作不一致**；
   本机脚本同理（`SKIPPED_REFS`），原先那条"本地不存在"记成**真异常**、
   还会连带触发"校验仍不一致"——竞态被误判成故障。

**判红口径不变**：CNB 端被直接改动导致的分叉（推送被拒）依然让工作流变红、等人介入。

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
