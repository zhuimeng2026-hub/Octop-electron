---
类型: 后台修复移交
主题: 桌面端"多模态模型未检测到" —— runtime-model 接口权限 403
状态: 待生产后台处理
created: 2026-12-10
代码基线: develop @ 5f75d9e1（本地 worktree fix/multimodal-remote-newapi）
涉及项目: [Octop-electron backend]
涉及接口: [GET /api/providers/runtime-model]
tags: [权限, VLM, 多模态, 桌面壳, new-api, 403]
---

# 桌面端"多模态模型未检测到" —— 后台修复移交

## 0. 一句话结论

> 桌面壳检测多模态时，用**登录用户的 token** 调 `GET /api/providers/runtime-model` 读取模型凭证；
> 该接口被 `require_permission("providers")` 门控，而 `providers` 是 **admin 类权限**，
> 普通登录用户（`role=user`）没有 → 接口 **403 FORBIDDEN** → 凭证不注入 →
> rea-video 检测不到视觉模型 → 界面显示"未检测到多模态模型"。
>
> **模型配置本身是对的，不需要切换模型。** 后台要改的是这个接口的权限，不是模型。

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

后端对应断点：

| 文件:行 | 内容 |
|---|---|
| `src/octop/api/routers/providers.py:465-466` | `get_runtime_model_config(_: Any = Depends(require_permission("providers")), ...)` |
| `src/octop/api/deps.py:250-268` | `require_permission` 校验失败抛 `FORBIDDEN`（403） |
| `src/octop/infra/users/permissions.py:246-254` | `providers` 权限 `category="admin"` |
| `src/octop/infra/users/permissions.py:503-507` | `BASELINE_PERMISSIONS` 只收 `settings`/`nav`，**不含 `providers`** |
| `src/octop/infra/db/migrate.py:1175-1204` | `user` 角色的权限模板来自 `BASELINE_PERMISSIONS`，且**已有用户不会被重写** |

即：`role=user` 天然没有 `providers`，而这个接口偏偏要求在桌面工具链路上被 `user` 调用。

---

## 4. 后台修改方案

### 方案 A —— 临时验证（零代码，不推荐长期）

在生产后台给用户管理里给该账号/角色勾选 `providers`（界面显示为"设置 → 模型 / 云端"）权限。
点"重新检测"应立即变 ✅，可用于**确认根因**。

- 缺点：`providers` 是 admin 类权限，勾选后该账号能改/删所有 provider、切激活模型、看密钥，
  权限面远大于"启动本地工具"。生产环境不建议长期这样授权。

### 方案 B —— 推荐：把该接口降级为"登录即可"（最小改动）

**理由**：这个接口的设计定位就是"给桌面壳读取凭证去启动本地工具"，不是模型管理接口。
同 router 下的 `list_providers`（`:406-412`）和 `get_active_model`（`:383-390`）都只需 `current_user`。
它下发密钥是产品既有设计（接口 docstring 明确写 "the shell reads it and injects it into the
tool's environment"），密钥只到 Electron 主进程、不进浏览器 DOM。因此login 用户可读是合理的，
用 admin 级 `providers` 门控是**权限错配**。

**改动**（`src/octop/api/routers/providers.py`）：

```diff
 @router.get(
     "/runtime-model",
     summary="Read the model coordinates for a local tool",
     description=(
         "Return the base URL, API key and model id of the currently active "
         "provider. This is the one route that hands out a stored key: the "
         "desktop shell needs it to start a local tool (a video studio) that "
-        "calls the model itself. The key never reaches the browser — the "
-        "shell reads it and injects it into the tool's environment."
+        "calls the model itself. The key never reaches the browser — the "
+        "shell reads it and injects it into the tool's environment. Any "
+        "signed-in user may read it: this is a desktop-tool credential "
+        "route, not a provider-management route."
     ),
     response_model=RuntimeModelConfig,
 )
 async def get_runtime_model_config(
-    _: Any = Depends(require_permission("providers")),
+    _: Any = Depends(current_user),
     server: Any = Depends(get_server),
 ) -> RuntimeModelConfig:
```

- `current_user` 已在文件顶部 import（`providers.py:14`），无需新增依赖。
- 后端为共享式部署（`ocbot.aixifs.com` 统一后台 + 共享 newapi key），所有登录用户本就共用
  同一模型资源，因此该降级不引入新的越权面。
- **风险提示**：任何登录用户都能直接 `curl` 该接口拿到 provider 的 `api_key`。若后台属于多租户、
  用户之间不可信，请改用方案 C。

### 方案 C —— 精细可控：新增专用权限键（多租户场景推荐）

若希望"默认可用、但管理员可单独收回"，新增一个非 admin 类权限键，专供桌面工具凭证读取：

1. `src/octop/infra/users/permissions.py` 的 `PERMISSIONS` 中新增：

```python
"runtime_model": _p(
    "runtime_model",
    "settings",
    "本地工具模型凭证",
    "Local tool model credentials",
),
```

放进 `settings` 类即可被 `BASELINE_PERMISSIONS`（`:503-507`）自动纳入。

2. `src/octop/api/routers/providers.py:466` 改为：

```diff
-    _: Any = Depends(require_permission("providers")),
+    _: Any = Depends(require_permission("runtime_model")),
```

3. ⚠️ **必须补数据迁移**：`migrate.py:1178` 明确 "Existing users are never rewritten"，
   已存在的 `user` 角色模板和已注册用户不会自动获得新权限。需加一次性迁移给存量 `user`
   角色与用户补上 `runtime_model`，否则旧账号仍是 ❌。

4. 建议同步给 `GET /api/providers/active-model` 之外的相关桌面凭证接口做权限对齐审查。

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

## 6. 验证步骤

1. 改完并部署后台后，用登录 token 复测：

```bash
curl -H "Authorization: Bearer <登录token>" \
  https://ocbot.aixifs.com/videogen/api/providers/runtime-model
```

期望：**200**，且返回体含
`{"provider_name":"newapi","model":"MiniMax-M3","vision_models":[...,"MiniMax-M3",...]}`。

2. 桌面端点"重新检测"：多模态一行应变 ✅。

3. 再触发一次视频拆解，确认 `REA_VLM_MODEL` 实际被注入并能跑通。

---

## 7. 客户端侧已做的配合改动（后台无需重复处理）

本地 worktree 已提交 `88ae5921`，并合入 develop（`5f75d9e1`）：
"重新检测"改为先关闭 rea-video 会话再探测，强制桌面壳重新读取凭证并注入 `REA_VLM_*`。
该修复只解决"会话缓存导致凭证不刷新"，**无法绕过本次的 403**——权限仍需后台按上面修改。

---

## 8. 一句话给后台

> 请把 `GET /api/providers/runtime-model` 的权限从 `providers`（admin）降为登录用户可读
> （方案 B，最小改动），或新增专用权限键并补存量用户迁移（方案 C）。模型配置无需改动。
