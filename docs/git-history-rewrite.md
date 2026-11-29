# Git 历史改写与提交签名踩坑清单

按「症状 → 原因 → 修法」组织，记录**提交签名验证失败**这类问题的定位与改写手法。
文中每条命令都在本仓库（`/opt/Octop-electron`，三端 = `cnb` / `gitee` / `origin`）实测过。

> 类型：参考
> 状态：活文档
> 最新核实：2026-11-30

---

## 1. CNB 上提交被标「签名错误」★

**症状**

- CNB 仓库里某个提交被标记为签名错误；
- 该提交是**别的平台生成的合并提交**（作者/提交者不是本仓库的人）；
- 顺带的现象：`main` push 触发的 `quality-gate` 构建停在某个 stage 不动——但这**可能只是全量测试在跑**（见本节末尾），别急着归因到签名。

**原因**

平台合并 PR 时会用自己的钥匙给合并提交签名。**不同平台的签名互不通用**：

| 来源 | 签名形式 | 备注 |
|---|---|---|
| CNB 自己的合并提交 | openpgp.js notations（`salt@notations.openpgpjs.org`） | CNB 自签，CNB 侧可验证 |
| 外部平台（gitee 等）的合并提交 | 平台自己的 GPG 签名 | CNB 没有对应公钥 → 判为签名错误 |

本地 `git log --format='%G?'` 的取值：

| 值 | 含义 |
|---|---|
| `N` | 无签名（**本仓库绝大多数提交都是这种**） |
| `E` | 有签名但本地无法验证（缺公钥） |
| `G` / `U` / `X` | 验证通过 / 验证失败 / 签名格式异常 |

`E` 只说明「本地验不了」，**不能据此判断远端是否报错**——CNB 自己的合并提交在本地也是 `E`。

**定位**

```bash
# 1) 谁带签名、身份是谁
git log --format='%h %G? %an <%ae> | %cn <%ce>' -20 <branch>

# 2) 坏提交落在哪些分支（含远端）
git branch -a --contains <bad-sha>
git ls-remote cnb            # 逐个远端 ref 核对，别只看 develop
```

**修法**：不是「删掉那条提交」，而是**把整条链上的提交重写成自己的身份**（见 §3）。

**别把「跑得久」当成「签名卡住」**：`quality-gate` 的 `test` 阶段跑的是
`uv run pytest -n 4 -m "not live" -q --tb=line`，全量套件本来就要十几分钟。
2026-11-30 实测：构建 04:53:08 进入 `test` 阶段，05:01 时仍在跑——这是正常耗时，不是卡死。
判断「卡住」要看 stage 是否**长时间不出新日志**，而不是看它停在 `test`。

---

## 2. 坏提交会顺着 PR 合并进入 main，只改 develop 没用 ★

**症状**：改完 develop 强推了，CNB 上 main 仍指向含坏提交的那条链，构建照旧挂在同一个 stage。

**原因**：平台把 develop 合进 main 时，会生成一个**新的合并提交**，它的父提交里就有那条坏提交。
于是「远端 main 的历史」和「本地 develop 的历史」是两条不同的链。

2026-11-30 实测（`mengxa.com/Octop-electron`）：

```
fb01099e  ← 坏提交（gitee GPG 签名），在 develop 上
   └─ 369c0c27  develop 顶（本地合并）
        └─ 0775a340  cnb/main 顶（CNB 的 PR #2 合并提交）← 也带着坏提交
```

**修法**：改写要**一路改到 main**，两端都要重写：

```bash
# 对每个远端的每个 ref 逐个核对（改完复验用）
git merge-base --is-ancestor <bad-sha> <remote-tracking-ref> && echo "仍包含"
```

---

## 3. 用 plumbing 重写提交身份（不碰工作区）

**为什么要 plumbing**：`rebase` / `checkout` / `amend` 都要动工作区和 index。本仓库常有**并发会话**
留下的未提交改动（同一时刻可能有别的会话在改 `docs/`、`uv.lock`），碰工作区就会互相打架。
`git commit-tree` / `git hash-object` 全部在对象库里操作，工作区一个字节都不动。

**步骤**

1. 读原提交对象：`git cat-file commit <sha>`，拿到 header 与正文；
2. 去掉 `gpgsig` 头（含它的续行——续行以空格开头），否则新提交会带着**失效的签名**；
3. 按需替换 `author` / `committer` 行（身份 + 日期戳）；
4. 替换 `parent` 行（指向已改写好的新父提交）；
5. `git hash-object -t commit -w --stdin` 写回对象库。

骨架：

```python
headers, body = read_raw(sha)              # git cat-file commit
headers = strip_gpgsig(headers)             # 去掉签名头及其续行
headers = replace_parents(headers, [new_p1, new_p2])
headers = replace_identity(headers, "webheat", "webheat@gitee.com")
new_sha = write_commit(headers, body)      # git hash-object -t commit -w --stdin
```

**自上而下重写**：先改最老的坏提交，再顺着链往上改每一层（父提交变了，子的 SHA 也就变了）。
一条链上通常是：坏提交 → 合并提交 → 各分支顶。

**改写后必须逐条校验**：

```bash
git diff --stat <old> <new>        # 必须为空（tree 一致）
git log --format='%G? %an <%ae>' -1 <new>   # 应为 N + 目标身份
git cat-file -p <new> | head -8     # 确认无 gpgsig 头、parent 正确
```

> 合并提交里若写了旧 SHA（比如「合并的是 fb01099e」），改写后那句就失效了，
> 要么补一段说明改写缘由，要么一并改掉——**文档里的结论要跟代码/历史对得上**。

---

## 4. 日期戳格式：`ts +tz` 才是合法的，CNB 收下但 gitee/github 拒收 ★

**症状**：强推 gitee 或 github 时被拒：

```
remote: error: object 2e3fd7e6...: badDate: invalid author/committer line - bad date
remote: fatal: fsck error in packed object
error: remote unpack failed: index-pack failed
```

**原因**：author / committer 行末的日期戳有两种写法：

| 写法 | CNB | gitee / github（fsck） |
|---|---|---|
| `1795984617 +0000`（`ts +tz`） | ✅ | ✅ |
| `@1795984617 +0000` | ✅ | ❌ `badDate` |

CNB 不做这项校验，gitee / github 的 fsck 会做——**结果就是三端 SHA 对不上**，
本地算出来的 SHA 和某一端不一致，后面所有 `merge-base` / lease 判断都会错位。

**修法**：一律写 `ts +tz`（`1795984617 +0000`）。

---

## 5. 强推三端：用 `--force-with-lease`，把旧 SHA 写进 lease

```bash
git push --force-with-lease=refs/heads/develop:<old-sha> cnb  <new-sha>:refs/heads/develop
git push --force-with-lease=refs/heads/main:<old-sha>     cnb  <new-sha>:refs/heads/main
git push --force-with-lease=refs/heads/develop:<old-sha> gitee <new-sha>:refs/heads/develop
git push --force-with-lease=refs/heads/develop:<old-sha> origin <new-sha>:refs/heads/develop
```

推之前先 `git ls-remote <remote>` 核对远端当前 SHA 与 lease 一致；不一致说明有人同时推了，
**停下来重新核对**，不要盲目 `--force`。

---

## 6. 强推不会让 CNB 重新触发流水线

2026-11-30 实测：把 main 强推到新 SHA 后，`/-/build/logs` 里**没有**新构建，
仍在跑的是**旧 SHA** 那次构建。

含义：

- 强推只改历史，**不等于重跑流水线**；
- 想让流水线重跑，要么在分支上再推一个新提交，要么用 API 触发（见 §8）；
- 但新旧 SHA 的 **tree 完全相同**时，在跑的那次构建测的就是同一份代码，结论可以复用。

（为什么没触发新构建未确认：可能是按 tree 去重，也可能是强推不算 push 事件——
本机无法区分，两种情况下「推一个新提交」都能触发。）

---

## 7. `refs/pull/*` 推不动，强推后旧提交在服务端仍会残留

```
remote: 禁止推送 refs/pull/2/head
remote: error: hook declined to update refs/pull/2/head
```

平台把 PR 的 head / merge 预览存在 `refs/pull/N/*` 这类只读 ref 上，推不了。
结果是：**分支已经不含坏提交，但 PR 的 head ref 仍指向旧链**。

这是服务端记账，不影响分支与流水线；只有当平台仍按这些 ref 做扫描时才会再冒出来。
同理，CNB 机器人自己生成的合并提交（PR 合并提交）带的是 CNB 的签名，
**父提交一改，这份签名就必然失效**，只能去掉——不能「保留」。

---

## 8. 读流水线状态要走 `api.cnb.cool`，令牌按仓库授权

`.cnb.yml` 的注释里写过「access token 只有 git scope，读不到 `/-/build/logs`」，
但用 **credential store 里 cnb.cool 那条 token** 就能读——它与 API 令牌同一体系。

| 目标 | 端点 |
|---|---|
| 构建历史（可按 `sha` / `sourceRef` / `targetRef` / `status` / `event` 过滤） | `GET /{repo}/-/build/logs` |
| 单次构建的 pipeline / stage 状态 | `GET /{repo}/-/build/status/{sn}` |
| 某个 stage 的日志 | `GET /{repo}/-/build/logs/stage/{sn}/{pipelineId}/{stageId}` |
| 停止构建 | `POST /{repo}/-/build/stop/{sn}` |
| 触发构建 | `POST /{repo}/-/build/start` |

坑：

1. **基地址是 `api.cnb.cool`**，不是 `cnb.cool`。打主域只会拿到 `{"errcode":3,"errmsg":"Invalid argument"}`，
   看起来像「参数写错」，实际是打错了服务（主域是前端 SPA）。
2. **令牌是按仓库授权的**：拿 `mengxa.com/Octop` 的令牌读 `mengxa.com/Octop-electron` 会返回
   `403 {"errcode":10024,"errmsg":"The token's resource does not match this request."}`。
   `envctl creds` 里的 `CNB_TOKEN_OCTOP` 指向的是**另一个仓库**，本仓库要用 credential store 里那条：

   ```bash
   git credential fill <<< "protocol=https
   host=cnb.cool
   path=mengxa.com/Octop-electron.git"
   ```

3. 未认证访问受保护接口返回 401，路径不存在返回 404，**先 401 后 404**，别误判路径对错。

---

## 9. 本机没有 GPG 密钥 → 只能「去签名」，不能「换签名」

```
gpg --list-secret-keys --keyid-format=long   # 空
```

所以：

- 改写提交时**去掉**签名头即可（与本仓库其余提交的现状一致）；
- 想让提交带一把**能验证**的签名，需要先在本机生成 GPG 密钥、再到平台后台登记公钥，
  且改写出来的提交必须由那把钥匙重签——否则签名覆盖的父提交列表一变就失效。

---

## 相关文档

| 文档 | 关系 |
|---|---|
| [cnb-openapi.md](./cnb-openapi.md) | CNB API 基地址、鉴权、Issue 接口与其它踩坑 |
| [git-credentials.md](./git-credentials.md) | 多远端凭据与 `credential.useHttpPath` 规则（取 cnb.cool 令牌的方式） |
| [deployment-pitfalls.md](./deployment-pitfalls.md) | 部署侧踩坑清单（本文是**历史/签名**侧） |
| [wip-branch-workflow.md](./wip-branch-workflow.md) | 未提交工作树的快照与重放（本仓库并发改动的由来） |
