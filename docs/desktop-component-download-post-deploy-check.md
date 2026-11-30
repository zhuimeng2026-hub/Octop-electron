# 桌面组件下载：部署后复核下载效果

> 状态：**实测复核记录（2026-11-27 07:10）**。不是新需求，不改变验收口径；后续复核按本文第 4 节执行，
> ⚠️ 文中 `desktop/src/*.go` 行号是当时的 Go 壳实现，已随 Go 代码移除；同等逻辑现在在
> `desktop/src/main/video/`（`download.ts` / `network.ts` / `environment.ts`）。结论与坑位仍适用，
> 结论以当时的 DNS、线上清单和代码为准。
> 规格来源：[平台 PRD §4.1 S4/S6](./PRD.md#41-桌面壳启动登录形态与功能的硬约束红线)、
> [§5.2 改动落点与重打包判定](./PRD.md#52-改动落点与重打包判定产品结论)、
> [§6 可靠性](./PRD.md#6-非功能需求)；产品侧摘要见 [PRD §5.3](./PRD.md#53-部署后复核组件下载的多节点并行效果2026-11-27)。
> 相关：[桌面 Windows 构建 §组件下载](./desktop-windows-build.md)、
> [交付矩阵 §2 运行时分片与多节点下载](./RELEASE-MATRIX.md#2-运行时分片与多节点下载)。

**一句话结论**：当 `dw.mengxa.com` 有三个 A 记录、且 manifest 里每个包同时列 https 与 http 镜像时，
客户端的真实代码能把 4 个并行分片落到 **3 台不同服务器**，现场实测 16 MB / 13.2 s ≈ **1.21 MB/s**，
约为单节点单连接（实测 0.61 MB/s）的 **2 倍**。这套效果依赖「双 scheme 镜像」这个结构性前提，见 §5。

---

## 1. 复核对象与通过判据

S4/S6 规定渲染引擎不在包内，登录后点「一键安装」按需拉取。部署后要验的是**真实客户端的下载行为**，
不是只确认 exe 烘焙了 URL 或清单文件存在。

| 判定项 | 通过条件 | 证据来源 |
|---|---|---|
| DNS 多节点 | `dw.mengxa.com` 返回 ≥2 个 A 记录，各公共解析器结果一致 | `nslookup -type=A`，见 §4.1 |
| 节点探测 | 客户端日志出现 `video install: probed dw.mengxa.com\|<scheme>: ...`，且每个 scheme 至少有 2 个成功节点 | `desktop-nav.log` |
| 并行落位 | 4 个 Range 请求落在 ≥2 台不同机器；三 A + 双镜像时应为 3 台 | `httptrace.GotConn` 的 `RemoteAddr` 或 nginx 访问日志 |
| 吞吐 | 单分片连接明显快于单节点基线；本轮 16 MB/13.2 s，长期观察 236 MB 约 3 分钟 | 现场计时 / 下载进度日志 |

---

## 2. 代码链路（复核时按此追）

| 位置 | 作用 |
|---|---|
| `desktop/src/video_install.go:111` | 取 `OCTOP_DESKTOP_VIDEO_COMPONENTS_URL` 或构建时烘焙值，逗号分隔多 URL |
| `desktop/src/video_install.go:146` | `componentsDownloadClient(manifestURLs, ...)` 先拉 manifest |
| `desktop/src/video_install.go:161-165` | 从 `manifest.Parts[].URLs` 收集分片地址，**带 partURLs 重建 client**，让包体地址也被探测和 pin |
| `desktop/src/video_components_client.go:270` | `len(ips) < 2` 直接跳过 pin，回退系统解析 → **DNS 只有 1 个 A 时不存在并行加速** |
| `desktop/src/video_components_client.go:279-311` | 按 `(host, scheme)` 分别探测，结果按 **`host\|port`** 存健康节点；redirect 视为死节点 |
| `desktop/src/video_components_client.go:341-399` | `nextSlot(host\|port, ...)` 在**每次新建连接**时轮换节点；复用 keep-alive 连接不换节点 |
| `desktop/src/video_install.go:67`、`bootstrap/fetch.go:326-393` | `videoComponentConnections = 4`；分片 i 取 `part.URLs[i % len(mirrors)]`，即 https/http 交替 |

关键点：**轮询单位是连接，不是请求**；**健康池按端口隔离**，:443 的池与 :80 的池不是同一组机器。

---

## 3. 2026-11-27 实测记录

### 3.1 DNS

`dw.mengxa.com` 返回三个 A：`1.14.182.208`、`175.178.192.87`、`175.178.33.107`。
本机路由器（192.168.20.1）、8.8.8.8、119.29.29.29、223.5.5.5 四个解析器返回的集合一致。
> 对照：2026-11-26 21:40 曾只剩 1 个 A，当时客户端按代码逻辑走单节点；DNS 恢复后无需改客户端即可重新生效。

### 3.2 线上清单

`https://dw.mengxa.com/video-components/1.4.4/win-x64/manifest.json`：

| 分片 | 大小 | urls |
|---|---|---|
| `core` | 109,801,646 B | `https://.../core.zip`、`http://.../core.zip` |
| `browser` | 125,919,250 B | `https://.../browser.zip`、`http://.../browser.zip` |

两个包都明确带 `connections: 4`；两个镜像同域名、不同 scheme——这是三台机器都被用上的前提。

### 3.3 节点按协议存活（必须用对应端口的 `--resolve`）

| 节点 | HTTPS :443 | HTTP :80 |
|---|---|---|
| `1.14.182.208` | ✅ 200 | ✅ 200 |
| `175.178.192.87` | ❌ `tls: unrecognized name`（nginx 无该域名 server 块） | ✅ 200 |
| `175.178.33.107` | ✅ 200 | ❌ 301 跳 https |

因此 **:443 健康池只有 2 台、:80 健康池只有 2 台**，不是每个端口 3 台。

### 3.4 真实代码的现场验证

临时测试文件调用真实的 `componentsDownloadClient`（真 DNS、真探测），再按 `downloadParallel` 的镜像顺序
发 4 个 Range 请求，用 `httptrace.GotConn` 记录落点。验证后临时文件已删除，`desktop/src` 工作树干净。

客户端探测日志原文：

```text
video install: probed dw.mengxa.com|https: 175.178.192.87 failed (remote error: tls: unrecognized name), 175.178.33.107 55ms, 1.14.182.208 54ms
video install: probed dw.mengxa.com|http: 175.178.192.87 14ms, 175.178.33.107 failed (HTTP 301 (redirect)), 1.14.182.208 18ms
```

4 个分片的落位（全部 206，无复用连接）：

| 分片 | 镜像 scheme | 实际连接目标 |
|---|---|---|
| 0 | https | `175.178.33.107:443` |
| 1 | http | `1.14.182.208:80` |
| 2 | https | `1.14.182.208:443` |
| 3 | http | `175.178.192.87:80` |

**三台机器全部参与**；16 MB 用时 13.2 s ≈ **1.21 MB/s**。

### 3.5 吞吐对照（curl 单节点基线）

| 布局 | 各连接平均速度 | 说明 |
|---|---|---|
| 单连接 → `1.14.182.208` | 637 KB/s | 基线 ≈ 0.61 MB/s |
| 客户端同款 2+1+1 布局 | 631 / 384 / 369 / 305 KB/s | `208` 上两条连接合计 ≈ 689 KB/s，仍贴着单节点出口上限 |
| 一机一条（3 连接） | 621 + 564 + 346 KB/s | 跨节点叠加成立 |

**瓶颈是节点公网出口，不是单连接限速**：同节点加连接或换协议都不叠加，收益来自多一台机器。
等分分片带来一个副作用——`208` 背两个分片、耗时约为别人的两倍，慢节点先完成后闲置，
所以实测 1.21 MB/s 低于「三节点满载 1.5–1.6 MB/s」的理论值。

---

## 4. 部署后复核步骤（下次照做）

1. **查 DNS**：`nslookup -type=A dw.mengxa.com`，再至少查一个公共解析器；少于 2 个 A 就先修 DNS，不必往下测。
2. **按 scheme 探节点**：`--resolve` 的端口必须与 URL scheme 对应（https→443、http→80），
   否则 http 请求配 `:443:` 的 resolve 会被忽略、静默落到 DNS 那台，误判其它节点「通」：

   ```bash
   URL=https://dw.mengxa.com/video-components/1.4.4/win-x64/manifest.json
   for ip in 1.14.182.208 175.178.192.87 175.178.33.107; do
     curl -s -o /dev/null --noproxy '*' --max-time 12 --resolve "dw.mengxa.com:443:$ip" \
       -w "$ip code=%{http_code}\n" "$URL"
   done
   ```

   对 `http://` 版本把 `:443:` 改成 `:80:`，301 视为该节点在此协议上不可用。
3. **查 manifest**：确认 `parts[].urls` 同时含 https 和 http；只有单一 scheme 时，最多只有 2 台健康节点能用。
4. **触发真实安装**：登录后点「一键安装」，看 `desktop-nav.log` 是否出现 `video install: probed ...`。
   没有这行日志说明客户端没走到 pin 逻辑（DNS 单 A、旧 exe 或 URL 配置异常），此时不能判为通过。
5. **核对落位与速度**：结合 nginx 访问日志或 `GotConn` 确认分片跨机器；16 MB 应在 15 s 量级。
   若仍要十几分钟，先查 DNS 是否回退到单 A、是否有节点 301/TLS 失败、是否出现 `unexpected EOF` 重传。
6. **留证据**：记录日期、清单版本、DNS A 记录、探测日志、落位表和实测速度；结论变更时同步更新本文。

---

## 5. 边界与后续改进

- 三台全用上依赖 **manifest 同时列 https + http 镜像**；任一协议单独看只有 2 台健康。
- 连接分配发生在**新建连接**时；keep-alive 复用不会换节点，第二个分片包通常沿用第一批连接。
- 节点出口上限约 0.6 MB/s（`33.107` 更低），多开连接不能突破单机上限。
- 未做（需服务器配置）：给 `175.178.192.87` 补 `:443` 的 `dw.mengxa.com` server 块，或让 `175.178.33.107` 的 `:80` 直接出文件。
  任一落地后，单一协议也有 3 台健康节点，不再依赖双镜像；改动后须重跑第 4 节。
- 流量额度不构成本下载链路的单 IP 硬顶：轻量套餐的 300 GB/月是**按实例**的出流量包，超额按量计费而非断网，
  三台各自独立；本节的并行下载结论不因额度口径改变。
