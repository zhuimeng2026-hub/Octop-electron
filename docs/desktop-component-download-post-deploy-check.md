# 桌面组件下载：部署后复核下载效果

> 状态：**实测复核手册（2026-12-09 更新）**。
> ⚠️ 原版基于 `dw.mengxa.com` 多节点 CDN（已冻结），**分发通道已改为 CNB 私有仓单一 Release**。
> 本文已按当前实际链路重写；Go 时代的 `desktop/src/*.go` 行号早已失效，同等逻辑现在在
> `desktop/src/main/video/`（`download.ts` / `network.ts` / `environment.ts`）。
> 规格来源：[平台 PRD §4.1 S4/S6](./PRD.md#41-桌面壳启动登录形态与功能的硬约束红线)、
> [§5.2 改动落点与重打包判定](./PRD.md#52-改动落点与重打包判定产品结论)、
> [§6 可靠性](./PRD.md#6-非功能需求)。
> 相关：[分发产物汇总到单一 CNB Release](./distribution-single-release.md)、
> [交付矩阵 §2 运行时分片与多节点下载](./RELEASE-MATRIX.md#2-运行时分片与多节点下载)。

**一句话结论**：分发走 **CNB 私有仓的单一 Release**（`dist-2026-12-09`），
私有仓附件**必须带 Bearer token**；CNB 附件走 CDN（302 到 `asset.cnb.cool`），
支持 **Range**（实测 206），客户端的并行分块下载机制完整复用。

---

## 1. 复核对象与通过判据

S4/S6 规定渲染引擎不在包内，登录后点「一键安装」按需拉取。部署后要验的是**真实客户端的下载行为**，
不是只确认 exe 烘焙了 URL 或清单文件存在。

| 判定项 | 通过条件 | 证据来源 |
|---|---|---|
| 后端坐标 | `/api/providers/component-download` 返回的三个 `*_manifest_url` 都指向 `dist-2026-12-09` | curl 远程后端 |
| 清单可取 | 三份清单带 token → **200**，且 `parts[].urls` 都指向新 tag | `curl -H "Authorization: Bearer <token>"` |
| Range 可用 | 每个分片 `Range: bytes=0-1023` → **206** + `Accept-Ranges: bytes` | curl `-H "Range: ..."` |
| 哈希一致 | 清单里的 `sha256` == CNB 记录的 `hash_value` == 本地文件 SHA256 | `scripts/verify-dist-release.py` |
| 版本锁匹配 | 组件清单 `version` == `component-locks.json` 的版本锁（壳的 `managed-registry.ts` 从它派生） | 同上脚本 |
| 真实安装 | 登录后点「一键安装」成功，日志无 `PACKAGE_INVALID` / `DOWNLOAD_FAILED` | `desktop-nav.log` |

> ⚠️ **最常见的失败模式**：`PACKAGE_INVALID`「组件 X 的版本 Y 与清单锁定的 Z 不一致」
> → 壳里编译的版本锁与清单 `version` 对不上。客户端**不 git clone**，
> 所以版本锁 SHA 在远端不可达也能装，但 **`version` 必须逐字相等**。

## 2. 代码链路（复核时按此追）

| 位置 | 作用 |
|---|---|
| `src/octop/api/routers/providers.py` | `get_component_download_config()` 下发三个 URL + token |
| `desktop/src/main/external-apps/component-download.ts` | 解析 `manifest_url` / `remotion_manifest_url` / `runtime_manifest_url` |
| `desktop/src/main/external-apps/component-installer.ts` | `configure()` 覆盖构建期配置；`parseComponentCatalog()` 校验版本锁 |
| `desktop/src/main/video/download.ts` | `manifestURLs()` 多镜像解析；`fetchManifestText()` 带 Bearer；`planChunks()` 分块 |
| `desktop/src/main/video/network.ts` | 节点探测、健康池、`nextSlot()` 轮换 |
| `desktop/src/main/runtime/manager.ts` | runtime 分片的鉴权与安装 |

关键点：**轮询单位是连接，不是请求**；**健康池按端口隔离**，:443 的池与 :80 的池不是同一组机器。

## 3. 复核步骤（照做）

### 3.1 查后端坐标

```bash
ssh ocdev.aixifs.com "cd /opt/octop-data && /opt/Octop-electron/.venv/bin/python -c \"
import sqlite3
c=sqlite3.connect('file:/opt/octop-data/octop.db?mode=ro',uri=True)
r=dict(c.execute('select key,value from settings').fetchall())
for k in ['component_download_manifest_url','remotion_download_manifest_url','runtime_download_manifest_url']:
    print(k,'=',r.get(k))\""
```

三个值都应含 `dist-2026-12-09`。

### 3.2 查清单可取 + Range 可用

```bash
TOKEN=<只读分发令牌>
BASE=https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09

for m in manifest.json manifest-remotion.json manifest-runtime.json; do
  echo "--- $m ---"
  curl -s -H "Authorization: Bearer $TOKEN" "$BASE/$m" | head -c 200; echo
done

# Range 探测（取清单里任一分片的 urls[0]）
curl -s -o /dev/null -w "status=%{http_code}\n" \
  -H "Authorization: Bearer $TOKEN" -H "Range: bytes=0-1023" \
  "$BASE/core.zip"
```

期望：清单 200；分片 **206**。

### 3.3 跑自动化校验

```bash
cd D:/Octop-electron
python scripts/verify-dist-release.py
```

它会校验：三份清单可下载 + schema 正确 + 每分片 Range 206 +
清单 sha256/size == 本地产物 + 组件 `version` == `component-locks.json` 版本锁。

### 3.4 触发真实安装

登录后点「一键安装」，看 `desktop-nav.log`：

- 有 `video install: manifest fetch failed` → 清单取不到（URL 或 token 问题）
- 有 `PACKAGE_INVALID` → 版本锁与清单 `version` 不一致
- 有 `DOWNLOAD_FAILED` → 分片下载失败（看是不是 `urls` 为空）

### 3.5 留证据

记录日期、清单版本、探测结果、Range 状态码、落位表；结论变更时同步更新本文。

## 4. 边界与已知限制

- **私有仓必须带 token**：匿名访问返回 401/404，这是设计如此。
- **CNB 附件走 CDN**（302 到 `asset.cnb.cool`），支持 Range → 并行分块下载可用。
- ⚠️ **清单里的 `urls` 必须是完整直链**（写全 URL，不是相对名）。
  漏填 → `resolvePartURLs()` 返回空数组 → **零个下载地址，安装必失败**。
- ⚠️ **换 Release tag 要改三处**：后端 settings、`electron.vite.config.ts` 的构建期兜底、
  三份清单里的 `urls`。漏一处就断链。
- `dw.mengxa.com` **已冻结**，不再是客户端分发通道；它现在的角色是
  **Remotion / runtime 产物的取货源**（文件仍可访问，实测 200）。
