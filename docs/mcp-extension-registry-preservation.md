> 类型：状态说明
> 状态：活文档（2026-12-07 建档）
> 归属：分支 `feature/mcp-extension-registry`（**暂不合并到 develop**）

# MCP 扩展架构分支：保全状态说明

> **这份文档要解决什么**：`feature/mcp-extension-registry` 分支承载了 MCP 扩展架构的
> 完整实现，**当前决定不合并到 `develop`**，但要保证它既**不被误删**，
> 又能让人一眼看出「它是干什么用的」。
>
> **判断是否已被保护**：看下面的「三道保险」逐条是否成立。

---

## 0. 三十秒速查

| 项 | 值 |
|---|---|
| 分支 | `feature/mcp-extension-registry` |
| 指向提交 | `4828a51f6158446580a5ae5cd3f530f0b11614ea` |
| 用途 | MCP 扩展架构（声明式外部应用接入），E1–E9 全部实现 |
| 合并状态 | **未合并**，`develop` 不含本分支任何提交 |
| 保留标记 tag | `keep/mcp-extension-registry-2026-12-07`（双远端同名） |
| 本地复核 | `main/external-apps/*.test.ts` → 140 pass / 0 fail；前端 `tsc -b` 通过；vitest 13/13 |

---

## 1. 三道保险

### 保险一：CNB 分支锁（防删除，**已实测生效**）

- 状态：`GET /-/git/branches/feature/mcp-extension-registry` → **`locked: true`**
- 验证方式：**实际发起过删除请求**，返回

  ```
  HTTP 403
  {"errcode":2000068,"errmsg":"the branch refs/heads/feature/mcp-extension-registry has beed locked"}
  ```

  → 分支删不掉。这是**实测**结论，不是看配置推的。

- 解锁方式（万一将来要删）：
  ```
  DELETE https://api.cnb.cool/mengxa.com/Octop-electron/-/git/branch-locks/feature/mcp-extension-registry
  ```

### 保险二：用途标识 tag（双远端）

`keep/mcp-extension-registry-2026-12-07` → 指向 `4828a51f`（annotated tag，附完整用途说明）。

- **CNB**：`POST /-/git/tags`（name / target / message）
- **GitHub**：`git tag -a` + `git push github refs/tags/keep/...`

tag 的注释里写清了：这是什么、包含哪些文件、AC-13 为什么成立、为什么保留。

> ⚠️ **tag 名不带 `v` 前缀**：`v*` 会触发 Release / Docker / Helm / 桌面打包四条发布流水线。
> 本仓库已有的 `keep/*` 标记都遵循这条约定。

### 保险三：tag 独立保全代码（分支被删也不丢）

**已实测**：只凭 tag（不取分支）即可完整取回全部代码。

```bash
git init tmp && cd tmp
git fetch --depth 1 git@github.com:zhuimeng2026-hub/Octop-electron.git \
  "refs/tags/keep/mcp-extension-registry-2026-12-07"
git checkout FETCH_HEAD
```

实测取回成功：`docs/mcp-extension-architecture-requirements.md`、
`desktop/src/main/external-apps/extension-registry.ts`、
`dashboard/src/components/ExtensionToolCatalog.tsx` 均在。

→ **即使分支被误删，代码仍可从 tag 完整恢复。**

---

## 2. ⚠️ GitHub 侧分支保护：**尚未开启**（需 owner 操作）

CNB 侧用「分支锁」解决了防删除；GitHub 侧**没有**等价的 API 可用（分支锁是 CNB 特有机制）。

**原因**：当前 GitHub 凭据是 `webheat` 账号（`repo` scope），
但创建分支保护规则需要 **仓库管理员（admin）**：

```
gh api repos/zhuimeng2026-hub/Octop-electron --jq '.permissions'
# {"admin":false,"maintain":false,"pull":true,"push":true,"triage":true}
```

实测 `POST /rulesets` 与 `PUT /branches/{branch}/protection` 均返回 **404**
（该仓库用传统 branch protection，且 `webheat` 无 admin 权限，连 `develop` 的保护规则都读不到）。

> SSH key `D:/.ssh/id_ed25519` 认证的是 **owner 账号 `zhuimeng2026-hub`**，
> 但分支保护是 **API 层**操作，SSH key 无法用于 API 调用。

### 请 owner 在浏览器完成（3 步）

1. 打开 <https://github.com/zhuimeng2026-hub/Octop-electron/settings/branches>
2. 点 **Add rule**（或 **Add branch protection rule**）
3. 填：

   | 项 | 值 |
   |---|---|
   | Branch name pattern | `feature/mcp-extension-registry` |
   | ☑ Protect this branch from accidental deletion | 勾上 |
   | ☑ Do not allow force pushes | 勾上 |

4. 确认后可自查：
   ```bash
   gh api repos/zhuimeng2026-hub/Octop-electron/branches/feature/mcp-extension-registry --jq .protected
   # 期望：true
   ```

> 参考：本仓库已有的 `develop`、`feature/wechat-webview2-sso-host` 都是这么保护的。

---

## 3. 这个分支里有什么（回滚/续做时看这里）

| 需求 | 落点 |
|---|---|
| E1 manifest 格式与解析 | `desktop/src/main/external-apps/extension-manifest.ts` |
| E2 通用注册表（不认应用名） | `desktop/src/main/external-apps/extension-registry.ts` |
| E3 应用发现（只读扫描） | `desktop/src/main/external-apps/extension-discovery.ts` |
| E4 通用工具目录 UI | `dashboard/src/components/ExtensionToolCatalog.tsx` |
| E5 远程 MCP 传输 | `desktop/src/main/external-apps/mcp-http-client.ts` |
| E6 manifest/instance 配置分离 | `desktop/src/main/external-apps/store.ts`、`desktop/src/shared/ipc-contract.ts` |
| E7 连接级诊断 | `desktop/src/main/external-apps/manager.ts`（`diagnose()`）、`dashboard/src/components/ExtensionDiagnostics.tsx` |
| E8 前端去硬编码 | `dashboard/src/api/capsuleCinema.ts` |
| E9 文档同步 | `docs/desktop-external-apps-mcp.md` §9 |
| 需求任务书 | `docs/mcp-extension-architecture-requirements.md` |

**核心验收 AC-13**：加一个新扩展**不需要改桌面壳 TypeScript 源码**。
判据：`managed-registry.ts` 中无按应用名分支（`isReaVideo` / `isCapsuleCinema`），
`extension-registry.ts` 中无任何应用名字符串。

---

## 4. 提交清单

| 提交 | 内容 |
|---|---|
| `8d42e3ce` | 需求任务书（E1–E9 + AC-1..AC-13） |
| `71a6f1ac` | 修正 AC-8 的前端单测命令为 `vitest run` |
| `7c08de44` | PRD 与接入手册挂上扩展架构索引 |
| `983448ec` | E1–E3 manifest 格式、通用注册表与应用发现 |
| `5edf5e53` | E4–E6 通用工具目录、manifest/instance 分离 |
| `38bac8e2` | 修 registry 测试：写平台可执行的命令 |
| `d9ec4290` | E5–E7 远程 MCP 传输、连接诊断与 IPC 通道 |
| `8545555e` | E8–E9 前端按 manifest id 查找、文档同步、注册表去应用名分支 |
| `47f63a2d` | 对齐 capsule 测试 fixture 与 MCP 入口 manifest |
| `ab290474` | 补齐扩展 UI 双语文案并修复 manifest 类型断言 |
| `5c95d3ea` / `4828a51f` | 合并 develop（`4a58ece3`）的 merge commit |

---

## 5. 关联文档

- [MCP 扩展架构需求（任务书）](./mcp-extension-architecture-requirements.md)
- [桌面端外部应用 MCP 接入手册](./desktop-external-apps-mcp.md)
- [PRD §3.2.2](./PRD.md#322-侧栏动作行与外部应用-mcp-入口2026-12-01-补入)
