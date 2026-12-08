@npc/CodeBuddy(deepseek-v4.1-flash)

## 背景

Octop-electron 已经合入 New API 网关的 **preset 配置**（`media_generation.py` 里的
`newapi` preset，base_url `https://aikey4k.mengxa.com:8443/v1`），但**没有能实际调用它的
适配器**。

原因：`octop_harness` 的 `BUILTIN_MEDIA_PROVIDERS` 只有
`{volcengine, dashscope, minimax}`，**没有 `newapi`**。而 harness 内建的 MiniMax 适配器
调的是 MiniMax 私有端点：

| 用途 | harness 内建 MiniMax | 网关实际提供 |
|---|---|---|
| 生图 | `POST /v1/image_generation` | `POST /v1/images/generations`（OpenAI 风格） |
| 生视频 | `POST /v2/video_generation` | `POST /v1/videos`（OpenAI 风格） |
| 查任务 | `GET /v2/video_generation/{id}` | `GET /v1/videos/{id}`（OpenAI 风格） |

**网关不实现 MiniMax 的私有端点。** 所以现在 `newapi` 只是一条配置，实际调用必然失败。

## 需要你做的事

在 **Octop-electron 仓**新增一个媒体 provider 适配器，把 OpenAI 风格的网关协议翻译成
harness 的 `BaseMediaProvider` 接口。

### 已有一段参考实现（可直接取用）

分支 `fix/studio-gateway-handoff` 上有完整实现，**但未合入 develop**：

| 文件 | 行数 | 说明 |
|---|---|---|
| `src/octop/infra/agents/settings/gateway_media_provider.py` | 195 | 适配器实现 + 注册函数 |
| `tests/unit/agents/test_gateway_media_provider.py` | 74 | 配套单测（`httpx.MockTransport`） |

**获取方式**：

```bash
git fetch origin fix/studio-gateway-handoff
git show origin/fix/studio-gateway-handoff:src/octop/infra/agents/settings/gateway_media_provider.py
git show origin/fix/studio-gateway-handoff:tests/unit/agents/test_gateway_media_provider.py
```

### 实现要点（参考实现里已经处理好的）

1. **URL 拼接**：harness 会追加 `/v1/images/generations` 这类路径，而配置的 base_url 已经
   以 `/v1` 结尾 → 必须在请求前 `rstrip("/").removesuffix("/v1")`，请求后恢复原值
2. **生图响应格式**：网关认 OpenAI 的 `response_format: "b64_json"`，不认 harness 的 `"base64"`
3. **任务轮询状态映射**：网关返回 `succeeded` / `completed` / `running` / `pending` /
   `failed` / `cancelled`，要映射到 harness 的 `MediaJobUpdate.status`
4. **取消状态**：`cancelled` 要设 `error.code = "generation_cancelled"`
5. **注册**：harness 校验 `MediaProviderConfig.provider` 时对照固定表，需要
   `register_gateway_provider()` 往 `BUILTIN_MEDIA_PROVIDERS` 和
   `harness_config._MEDIA_PROVIDER_DEFAULTS` 里补 `newapi` 条目

### 验收要求

1. `pytest tests/unit/agents/test_gateway_media_provider.py -q` 全绿
2. `ruff check src tests` 与 `mypy src/octop` 通过
3. 生图 / 生视频 / 任务轮询三条路径都有 mock 用例覆盖
4. 不要在 `src/octop/` 里重新实现 harness 的 HTTP 基础设施——复用
   `octop_harness.media.http.BearerJsonMediaProvider`

## 需要开的权限

- `repo` 读写（建分支、推提交、开 PR）
- 不要动 `main`，只推到 feature 分支并开 PR 到 `develop`

## 不在本派单范围

- 不要改 `octop-harness` 仓库本身——这是部署特定的协议翻译，属于 Octop 侧
- 不要重新引入 `fix/minimax-gateway-vlm` / `fix/windows-green-build-bootstrap` /
  `fix/cnb-poll-multi-sn` 的内容——那三条的增量已在 develop 里（`fix/*` 分支已删除）

## 完成后

回帖说明：改了哪些文件、测试结果、PR 链接。如果有实现上的取舍（比如为什么某个字段没传），
一并写清楚。
