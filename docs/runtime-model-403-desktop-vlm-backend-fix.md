---
类型: 后台修复移交
主题: 桌面端"多模态模型未检测到" —— runtime-model 接口权限 403
状态: 已实现·已验证（方案 C 已落地，待部署复测）
created: 2026-12-10
最新核实: 2026-12-10
代码基线: develop @ f3763810（本地 worktree fix/runtime-model-permission）
涉及项目: [Octop-electron backend]
涉及接口: [GET /api/providers/runtime-model]
tags: [权限, VLM, 多模态, 桌面壳, new-api, 403]
---

# 桌面端"多模态模型未检测到" —— 后台修复移交

> **状态：已实现。** 采用**方案 C**（新增专用权限键 `runtime_model` + 补存量数据迁移），
> 已在 `develop` 落地；生效需重启后端并完成 §7 的生产复测。

## 0. 一句话结论

> 桌面壳检测多模态时，用**登录用户的 token** 调 `GET /api/providers/runtime-model` 读取模型凭证；
> 该接口被 `require_permission("providers")` 门控，而 `providers` 是 **admin 类权限**，
> 普通登录用户（`role=user`）没有 → 接口 **403 FORBIDDEN** → 凭证不注入 →
> rea-video 检测不到视觉模型 → 界面显示"未检测到多模态模型"。
>
> **模型配置本身是对的，不需要切换模型。** 要改的是这个接口的权限，不是模型。

---

## 1. 现象

- 桌面端视频拆解弹窗 → 环境状态 → 多模态模型一行显示 ❌"未检测到"。
- 点"重新检测"后仍是 ❌。
- 生产后台"设置 → 模型"里 newapi provider、视觉模型都已配置。

---

## 2. 实测证据（生产后台 `https://ocbot.aixifs.com/videogen`）

用桌面壳本地有效的登录 token（3 个，`role` 均为 `user`）逐个实测：

| 接口 | 权限要求 | 实测结果 |
|---|---|---|
| `GET /api/providers` | `current_user` | ✅ 200 |
| `GET /api/providers/active-model` | `current_user` | ✅ 200 → `{"provider_name":"newapi","model":"MiniMax-M3"}` |
| **`GET /api/providers/runtime-model`** | **`providers`** | ❌ **403 FORBIDDEN** |

- 激活模型确认为 `newapi / MiniMax-M3`。
- `MiniMax-M3` 在本地预设中标记为 `input: ["text","image"]`（`presets.py:319-323`），
  `is_vision_model()` 判定为视觉模型（`model_flags.py:175`）。
- 后端 `vision_models` 的组装逻辑（`providers.py:495-497`）本身正确。

**结论：403 是整条链路的唯一断点。**

---

## 3. 根因链路（代码位置）

```
dashboard  src/api/externalApps.ts:86  invokeExternalApp()
  └─ getAuthToken() 取登录 token（getAuthToken 定义 request.ts:113）
     └─ 桌面壳  main/index.ts:2788  envForEntry(entry, token)
        └─ external-apps/runtime-model.ts:111  fetchRuntimeModelInfo(baseURL, token)
           ├─ 请求 GET /api/providers/runtime-model，带 Bearer <登录 token>
           └─ :124  if (!response.ok) return null   ← 403 在这里被吞掉，返回 null
        └─ envForEntry 拿到 null → :2793 不注入任何凭证
           └─ rea-video MCP 进程没有 REA_VLM_BASE_URL / API_KEY / MODEL
              └─ capabilities 检测 vlm=false → UI ❌
```

后端对应断点（**修复前的行号**）：

| 文件:行 | 内容 |
|---|---|
| `src/octop/api/routers/providers.py:465-466` | `get_runtime_model_config(_: Any = Depends(require_permission("providers")), ...)` |
| `src/octop/api/deps.py:250-268` | `require_permission` 校验失败抛 `FORBIDDEN`（403） |
| `src/octop/infra/users/permissions.py:246-254` | `providers` 权限 `category="admin"` |
| `src/octop/infra/users/permissions.py:503-507` | `BASELINE_PERMISSIONS` 只收 `settings`/`nav`，**不含 `providers`** |
| `src/octop/infra/db/migrate.py:1175-1204` | `user` 角色的权限模板来自 `BASELINE_PERMISSIONS`，且**已有用户不会被重写** |

即：`role=user` 天然没有 `providers`，而这个接口偏偏要求在桌面工具链路上被 `user` 调用。

---

## 4. 已落地的方案（C）

采用**方案 C**：新增专用权限键 `runtime_model`，而不是把接口整体降级为"登录即可"。
理由：`runtime_model` 只授予"读取当前激活模型的坐标"这一件事，
不触碰 provider 的增删改、不触碰激活模型切换、不触碰密钥展示面；
管理员仍可在用户/角色管理里单独收回它——这正是方案 B 做不到的。

### 4.1 新增权限键（`src/octop/infra/users/permissions.py:152`）

```python
"runtime_model": _p(
    "runtime_model",
    "settings",
    "本地工具模型凭证",
    "Local tool model credentials",
),
```

- `category="settings"` → 自动进入 `BASELINE_PERMISSIONS`（`permissions.py:503-507`），
  **新建**的用户与角色模板默认带这个键。
- 标签走后台权限目录的既有机制（`list_permission_catalog`，`api/routers/users.py:332`），
  按 `Accept-Language` 本地化；管理界面"用户 → 权限"选择器自动出现该条目。

### 4.2 换掉门控（`src/octop/api/routers/providers.py:469`）

```diff
-    _: Any = Depends(require_permission("providers")),
+    _: Any = Depends(require_permission("runtime_model")),
```

### 4.3 保留模型管理员的既有能力（`src/octop/infra/users/permissions.py:488-490`）

原先能管 provider 的人（持 `providers`）本来就握有这把密钥，不能因为换键而丢能力：

```python
IMPLIED_PERMISSIONS: dict[str, tuple[str, ...]] = {
    "runtime_model": ("providers",),
}
```

`user_has_permission()` 在 `LEGACY_GRANTS` 之后追加这一段：`providers` 蕴含 `runtime_model`，
反向不成立（普通用户不会因为拿到 `runtime_model` 就获得 provider 管理权）。

### 4.4 存量数据迁移（`src/octop/infra/db/migrate.py:2762-2763, 2867-2876, 3037`）

`migrate.py` 明确"Existing users are never rewritten"，所以必须显式补一次：

```python
_RUNTIME_MODEL_PERMISSIONS = ("runtime_model",)
_RUNTIME_MODEL_PERMISSIONS_FLAG = "granted_runtime_model_permission"

def _grant_runtime_model_permission(db: DatabasePool) -> None:
    _grant_permission_keys_once(db, _RUNTIME_MODEL_PERMISSIONS, _RUNTIME_MODEL_PERMISSIONS_FLAG)
```

- 沿用仓库既有的"一次性补授权"范式（与 `experts`/`token_usage`、`personalization` 各 tab、
  `bridge` 完全同构）：给存量 `users` 行与 `user_role` 模板各补一次键，
  并在 `settings` 表写 `granted_runtime_model_permission` 标记。
- **一次性、可收回**：管理员事后手动取消勾选后，标记已存在，迁移不会再次补回。
- 在 `run_migrations()` 里调用（`migrate.py:3037`），随服务启动执行，SQLite / PostgreSQL 共用。

### 4.5 回归测试

| 文件 | 覆盖 |
|---|---|
| `tests/unit/db/test_runtime_model_permission_backfill.py` | 一次性补授权：存量 `user` 账号与角色模板拿到键；`admin` 不动；事后手动移除后不再补回 |
| `tests/unit/users/test_permissions.py` | 权限目录分类与 `BASELINE_PERMISSIONS` 断言 |
| `tests/integration/test_runtime_model_api.py` | 普通用户可读（200）；无该键的账号被拒（403） |

---

## 5. 附带发现：生产后台模型模态标记

生产后台 `newapi` provider 中，`MiniMax-M3.1-Flash-Preview` 的 `input` 只有 `["text"]`，
而本地预设（`presets.py:313-317`）是 `["text","image"]`。

- `is_vision_model()` 规则（`model_flags.py:175-190`）：`input` 是**非空列表时以其为准**，
  name hint 不生效。所以后台这个标记会让 Flash-Preview 被判成纯文本模型。
- **当前激活的是 `MiniMax-M3`**，它已标记 `["text","image"]`，修复权限后即可直接使用。
- 因此**不需要切到 `MiniMax-M3.1-Flash-Preview`**。如果将来要切，请先把它在后台的
  `input` 补成 `["text","image"]`，否则 `vision_models` 为空，界面仍会 ❌。

---

## 6. 部署

后端是 editable 安装（`direct_url.json` 指向本仓库），改完源码只需重启服务：

```bash
systemctl restart octop.service
```

重启会顺带跑 `run_migrations()`，存量账号在这一次启动里拿到 `runtime_model`。

> 部署边界：本次只动后端（`src/octop/**`）与文档，**没有前端改动**，
> 因此不需要在前端环境重新构建 dashboard 产物。

---

## 7. 验证步骤（部署后）

1. 用登录 token 复测：

```bash
curl -H "Authorization: Bearer <登录token>" \
  https://ocbot.aixifs.com/videogen/api/providers/runtime-model
```

期望：**200**，且返回体含
`{"provider_name":"newapi","model":"MiniMax-M3","vision_models":[...,"MiniMax-M3",...]}`。

2. 桌面端点"重新检测"：多模态一行应变 ✅。

3. 再触发一次视频拆解，确认 `REA_VLM_MODEL` 实际被注入并能跑通。

4. 抽查存量账号（本次改动最关键的一条）：生产库里 `role=user` 的账号
   （4 个 SSO 账号）在 `users.permissions` 里应已含 `runtime_model`。

---

## 8. 客户端侧已做的配合改动（无需重复处理）

已提交 `88ae5921`，并合入 develop（`5f75d9e1`）：
"重新检测"改为先关闭 rea-video 会话再探测，强制桌面壳重新读取凭证并注入 `REA_VLM_*`。
该修复只解决"会话缓存导致凭证不刷新"，**无法绕过本次的 403**——权限由本文 §4 解决。

---

## 9. 给后台的一句话

> `GET /api/providers/runtime-model` 已从 admin 级 `providers` 门控改为专用权限键
> `runtime_model`（默认随 `user` 角色下发，管理员可单独收回；持 `providers` 的人不受影响），
> 并已补一次性存量迁移。**模型配置无需改动**，部署后按 §7 复测即可。
