# 断点接手文档：视频组件重打包 + 重发布（components-v2）

> **本文件是给「接手者」的**：如果上一个会话中断了，直接从这里读起，不要重新分析。
> 最后更新：2026-12-09 09:42（**打包 ✅ 发布 ✅ 远程后台 ✅ 提交推送 ✅ 全部完成**）
> 相关脚本：`utils/republish-video-components-admin.ps1`
> 📌 哈希基准已同步到 **09:40 的线上现值**；若又被重打包，哈希会再变 → 核对方法见 §4.5

---

## 0. 一句话现状

组件版本锁从 `83011c0d` 变到 `f3665d0`（capsule 同时从 `ffbd2788` 升到 `55bf4b8`），
CNB `components-v2` Release 里的 ZIP 还是旧包 → **已重打包 + 已覆盖发布 + 已端到端校验**。
远程后台 `https://ocbot.aixifs.com/videogen` 的四个下载 setting **本来就配好了**（09:05 实测）。
**代码已提交 `8b34433e` 并推 `github/develop`（09:36）。本任务已全部完成。**

仅剩两件不影响功能的事：① Release 里旧附件残留（多占约 630MB，见 §7 R1）；
② 本次只更新了本文档的哈希值、未重新提交（见 §4.4 末尾）。

---

## 1. 任务背景与链路

| 环节 | 位置 | 说明 |
|---|---|---|
| 版本锁（权威） | `desktop/src/main/external-apps/managed-registry.ts` | `REA_VIDEO_COMPONENT_MANIFEST` / `CAPSULE_CINEMA_COMPONENT_MANIFEST` 的 `version` |
| 打包清单 | `utils/build-exe.ps1` 约 607-639 行 | 组件数组里的 `version`，**必须与上面一致** |
| 组件源码 | `rea-video/`、`capsule-cinema/` | **物理嵌套在父仓内的独立 Git 仓库** |
| 产物 | `desktop/src/release/video-components-dist/` | 2 个 ZIP + `release-manifest.json` + `SHA256SUMS.txt` |
| 发布 | `utils/publish-video-components.ps1` | 传到 `mengxa.com/octop-electron-deploy` 的 `components-v2` Release |
| 客户端安装 | `desktop/src/main/external-apps/component-installer.ts` | 下载 ZIP + 校验 SHA256，**不做 git clone** |

**客户端安装的关键约束**（决定了必须重打包而不是只改清单）：
- `parseComponentCatalog()` 强制 `component.version === 注册表锁`，否则抛
  `PACKAGE_INVALID`「组件 X 的版本 Y 与清单锁定的 Z 不一致」。
- 客户端**不 git clone**，只下载 ZIP → **版本锁 SHA 不需要在远端可达也能装**，
  但 manifest 的 `version` **必须**等于注册表锁。
- 版本锁是**编译进壳**的（`out/main/index.js` 里能看到 SHA 字符串）→ **壳和包必须同批出**。

---

## 2. 接手前必读：三个已查清的事实（不用重查）

### 2.1 已发布的 capsule ZIP 内容 ≠ 它声称的 SHA（阻塞项，已修）

线上 `capsule-cinema-ffbd2788….zip` 里的 `lib/src/remake_assembly.py` 实际是 **55bf4b8** 的代码
（含 `KNOWN_HANDOFF_SCHEMAS` / `_known_handoff_schema`），但文件名和清单都标 `ffbd2788`。

**根因**：`build-exe.ps1` 用**硬编码 version 字符串**决定装配目录名，而当时工作区 HEAD 已是 55bf4b8
→ **新代码被打进旧版本号的包**。

**比对方法**（下次怀疑时复用）：
```bash
"C:/Windows/system32/tar.exe" -xf <zip> "<sha>/lib/src/remake_assembly.py"
tr -d '\r' < <解压出的文件> > a.py     # 归一化换行（git 检出是 LF，工作区是 CRLF）
git -C capsule-cinema show <sha>:lib/src/remake_assembly.py | tr -d '\r' > b.py
cmp -s a.py b.py
```

**已做的修复**：capsule 版本锁升到 `55bf4b8`（`managed-registry.ts` + `build-exe.ps1` 两处同步）。
该提交正好修好 R3 路线可达性：`scripts/run_video.py` 把 `capsule_params` 解析移出 `if args.capsule:`
并新增 `--storyboard_path` → **无 capsule 时 `storyboard_path` 也能进 kwargs**（R3 正是无 capsule 路线）。
锁不升，用户就拿不到这个修复。

### 2.2 `f3665d0` 只在 github origin

```
origin (github)  refs/heads/feature/single-deps-manifest = f3665d0  ✅
cnb              无
upstream         无
```
**但这不影响安装成功**（客户端不 git clone），只影响源码可追溯。

### 2.3 `-ExportVideoComponents` 其实不需要管理员权限

上次导出日志零权限报错、`desktop/src/release` 当前用户可写。管理员是为了后续
electron-builder 工具链 / 装包。→ **本地可直接跑完整验证**。

---

## 3. 已改动（未提交）

```
desktop/src/main/external-apps/managed-registry.ts   | 4 ++--   # capsule 锁 → 55bf4b8
utils/build-exe.ps1                                  | 3 +-     # capsule 锁 → 55bf4b8
                                                             # + 修 ${groupsLiteral}: 解析 bug
utils/republish-video-components-admin.ps1           | 新增      # 一键重打包+重发布脚本
```

### 3.1 ⚠️ 已修的 PS 5.1 解析 bug（**接手后请勿回退**）

用户 07:11 跑脚本报：
```
build-exe.ps1:841 字符: 13
for mods in $groupsLiteral:
变量引用无效。':' 后面的变量名称字符无效。
```
- **根因**：PS 5.1 把 `$groupsLiteral:`（冒号紧跟变量名）当成**驱动器限定变量**（`C:` 那种）解析。
- **修复**：`${groupsLiteral}:`（花括号界定变量名边界）。
- ⚠️ 这是**解析期**错误 → PowerShell 先解析整个文件 → **脚本一步都没跑**，连装配都没开始。
- **引入者**：CNB Bot 的提交 `865bebe5`（2026-12-09 00:03）加了 `requiredGroups` 别名组逻辑。
  上次成功导出是 12-08 21:37（早于该提交）→ **这段代码从未被本地执行过**。
- **修复后已实测生成的 probe**：rea-video `DEPS_OK 3.13.18`、capsule `DEPS_OK 3.12.16`
  （空 `requiredGroups` → 生成 `for mods in []:` 是合法 Python，循环体不执行 ✅）。

### 3.2 ⚠️ 每次改 `.ps1` 都要做的验收（**别等跑完整构建才发现**）

```powershell
$t=$null;$e=$null
[void][System.Management.Automation.Language.Parser]::ParseFile($f,[ref]$t,[ref]$e)
$e.Count   # 必须 = 0
```
全目录扫描：
```powershell
Get-ChildItem 'D:\Octop-electron\utils' -Filter *.ps1 | ForEach-Object {
  $t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile($_.FullName,[ref]$t,[ref]$e)
  if ($e.Count) { "$($_.Name): $($e.Count) error(s)" }
}
```
当前状态：**全部 0 error** ✅

---

## 4. 当前进度（2026-12-09 07:35）

### 4.1 已完成 ✅

- [x] 核查版本锁、产物、Release 现状、发布令牌权限
- [x] 确认 capsule ZIP 内容错配 → 锁升到 `55bf4b8`
- [x] 修 `build-exe.ps1` 解析 bug（`${groupsLiteral}:`）
- [x] 全 `utils/*.ps1` 解析扫描 → 0 error
- [x] 用真实 venv 实测两组件的依赖 probe（`DEPS_OK 3.13.18` / `DEPS_OK 3.12.16`）
- [x] 重出 Electron 壳并验证锁已烤进去（`f3665d0` ×2、`55bf4b8` ×2，旧锁 ×0）
- [x] `dashboard` `npx tsc -b` → exit 0；桌面端 `tsc --noEmit` → exit 0
- [x] 写 `utils/republish-video-components-admin.ps1`（PS 5.1 校验 0 error、UTF-8 BOM）
- [x] 校验发布令牌有 Release 写权限（建 Release 返回 400「title is required」= 已过鉴权）
- [x] **本地启动完整导出构建**（后台 PID 29720）

### 4.2 已完成 ✅

**完整导出构建 `build-exe.ps1 -ExportVideoComponents` 跑通了（耗时 1h02m，其中 Dashboard 前端
`npm run build` 占 3m55s、组件装配+压缩占约 45 分钟——旧 staging 目录逐文件清理很慢）。**

构建日志关键行（全部通过）：
```
[build] 组件代码就绪：rea-video@f3665d0bbcc401adfed9c1f4e5b24cc3923a416e
[build] 组件代码就绪：capsule-cinema@55bf4b848c174513d68aacae948955639526d8d4
[build] 组件依赖自检通过：rea-video（DEPS_OK 3.13.18）
[build] 组件依赖自检通过：capsule-cinema（DEPS_OK 3.12.16）
[build] 组件包就绪：rea-video-f3665d0bbcc401adfed9c1f4e5b24cc3923a416e.zip（154.6 MB）
[build] 组件包就绪：capsule-cinema-55bf4b848c174513d68aacae948955639526d8d4.zip（450 MB）
[build] 分发清单就绪：release-manifest.json
[build] 绿色包：Octop-desktop-windows-amd64-1.6.1.zip (162 MB)
[build] 单文件 portable exe：Octop-desktop-windows-amd64-1.6.1.exe (120.3 MB，PE 头 OK)
```

**产物校验（已逐项核对，全部通过）**：
- ✅ 新 `release-manifest.json`：`rea-video` → `f3665d0…`（sha256 `8812a8df…`，162115870 B）、
  `capsule-cinema` → `55bf4b8…`（sha256 `caff48e3…`，476147337 B），`urls` 为空（等发布环节填）
  ⚠️ 这两个哈希是 **08:29 重跑后**的当前值（见 §4.5），不是我 08:15 那批的值
- ✅ ZIP 顶层目录名 = 版本锁（`f3665d0…/`、`55bf4b84…/`）
- ✅ **内容与声称的 SHA 逐字节一致**（CRLF 归一化后 `cmp`）：
  - rea-video 的 `video-component-deps.json` == `git show f3665d0:…` ✅
  - capsule 的 `lib/src/remake_assembly.py` == `git show 55bf4b8:…` ✅
  - 且新包内容 **≠** 旧 `ffbd2788` 内容 → 确认 §2.1 的错配已修掉
- ✅ 壳里烤的锁：`f3665d0`×2、`55bf4b8`×2，旧锁 0 次
- ✅ Dashboard 前端已重建（`index.BMoCY4W9.js`，旧 `index.B9HgtJYM.js` 已换掉）

### 4.3 已完成 ✅

**发布上传** `publish-video-components.ps1 -UpdateOnly`（2m05s，task_id `oidbum`）：
```
[publish] 复用已存在的 Release（id=2130302669870907392），只更新附件
[publish] 已上传 rea-video-f3665d0….zip（154.6 MB）
[publish] 已上传 capsule-cinema-55bf4b8….zip（450.0 MB）
[publish] 已上传 manifest.json（0.0 MB）
```

**端到端校验（全部通过）**：
- ✅ **线上 manifest**（`GET .../download/components-v2/manifest.json` 带 Bearer）读出：
  `rea-video` → `f3665d0…`（sha256 `8812a8df…`，162115870 B）；
  `capsule-cinema` → `55bf4b8…`（sha256 `caff48e3…`，476147337 B）；
  **两个 component 的 `urls` 都非空**，且 URL 里的附件名与实际附件名一致
  ⚠️ 这两个哈希是 **08:29 重跑后**的当前值（见 §4.5），不是我 08:15 那批的值
- ✅ **Range 下载可用**：两个 ZIP 都返回 `HTTP 206` + `Accept-Ranges: bytes`
  → 客户端的并行分块下载机制能完整复用
- ✅ **CNB 记录的 hash_value == 本地文件 SHA256**（5 个附件逐个比对，全部 MATCH）
  → 上传字节完整，无需整包重下验证
- ✅ 线上 `manifest.json` 附件（id `2130303158222114816`，**沿用旧 id → 已被原地覆盖**，
  客户端 URL 不变）内容已是新版
- ✅ **远程后台实测**（09:05，`ssh ocdev.aixifs.com`）：
  - `settings` 表四个下载相关 key **全在**（见 §7 R3）
  - 用 JWT 调 `/videogen/api/providers/component-download` **返回正常**，
    返回的 `manifest_url` + `token` 能直接下载新包（`HTTP 206`）

### 4.4 待办 ⬜

- [x] **提交 §3 的改动并推 `develop`** → ✅ **已提交 `8b34433e`**（09:36，用户确认「只 add 这 4 个文件再推 develop」）
      ```
      desktop/src/main/external-apps/managed-registry.ts   |   4 +-   # capsule 锁 → 55bf4b8
      utils/build-exe.ps1                                  |   4 +-   # capsule 锁 → 55bf4b8 + ${groupsLiteral}: 修复
      utils/republish-video-components-admin.ps1           | 130 +    # 新增
      docs/handoff-video-component-republish.md            | 364 +    # 新增
      ```
      - 推送：`git push github develop` → `90372536..8b34433e`；CNB 镜像 `origin/develop` 已同步到同一 SHA
      - ✅ 提交内**无 gitlink(160000)、无嵌套仓条目**（`git show --raw` 核对）
      - ✅ pre-commit 全过：`ruff check` / `ruff format --diff` / `mypy`（771 files）通过，
        smoke 测试按 `SKIP_TESTS=1` 跳过
      - ⚠️ 当时**未 add** 的 4 个未跟踪文件（属别人/别的事，勿动）：
        `docs/handoff-green-prebuilt-video-components.md`、`issue_body.md`、`issue_body2.md`、
        `utils/cleanup-stale-video-components.ps1`（后者是并行会话新建的）
      - 📌 **本次只同步了本文档的哈希值，未重新提交**（文档更新见 §6 的提交说明）
- [ ] 旧附件是否清理（见 §7 R1）——**不影响功能**。
- [x] ~~后端 setting 配齐~~ → **✅ 远程后台早就配好了**（见 §7 R3）
- [ ] 绿色包/portable exe 已随本次构建重出（`1.6.1`），如需分发可取
      `desktop/src/release/Octop-desktop-windows-amd64-1.6.1.zip` / `.exe`。

### 4.5 ⚠️ 重要：并行会话在 08:29 重跑过打包+发布（哈希已变）

`logs/republish-components-20261209-082908.log` → **另一个并行会话用了本文件 §5.1 那个脚本**，
在 08:29 重跑了 `build-exe.ps1 -ExportVideoComponents` + 发布。

**版本号不变、字节不同**（ZIP 打包非确定性：时间戳/条目顺序差异）。
下表第二列是 **09:40 现取线上 manifest 得到的当前基准**，也是本文件正文引用的值：

| 文件 | 我 08:15 发布的那批（已作废） | **当前基准（08:29 重跑后，09:40 复核）** |
|---|---|---|
| `rea-video-f3665d0….zip` | `8dcf2cdf…` | **`8812a8df2760a4e01d274618b221a8825a712b193e5c39dee7682ed10a3f40ed`** |
| `capsule-cinema-55bf4b8….zip` | `efe0036a…` | **`caff48e32263c8851015063c304fe20419d77cec2fe6a4b9e114888d8e8be311`** |
| `manifest.json` | `4f0dd6b7…` | **`c3881b0cef3bafd7af35bb6967d5c738074d5c8e86a35a2d5a4df0b5361066ab`** |

对应体积：`rea-video` 162115870 B（154.6 MB）、`capsule-cinema` 476147337 B（454.1 MB）。

⚠️ **再被重打包一次，这三个哈希又会变**（版本号、URL、文件名不变）。
所以**核对时不要拿表里的值当硬基准**——现取线上 manifest 再比：

```bash
# 现取线上 manifest，再和本地文件、CNB 记录的 hash_value 三方比对
python - <<'PY'
import json,urllib.request,hashlib,os
tok=open(r'C:/Users/huawei/.cnb_token',encoding='utf-8-sig').read().strip().split(':',1)[1].strip()
api='https://api.cnb.cool/mengxa.com/octop-electron-deploy'
m=json.loads(urllib.request.urlopen(urllib.request.Request(
    api+'/-/releases/download/components-v2/manifest.json',
    headers={'Authorization':'Bearer '+tok}),timeout=60).read().decode('utf-8-sig'))
dist='desktop/src/release/video-components-dist'
for c in m['components']:
    p=c['parts'][0]; fn=os.path.basename(p['urls'][0]); lp=os.path.join(dist,fn)
    h=hashlib.sha256()
    with open(lp,'rb') as f:
        for ch in iter(lambda: f.read(1<<20), b''): h.update(ch)
    print(c['id'], 'version=',c['version'], 'MATCH' if h.hexdigest()==p['sha256'] else 'MISMATCH')
PY
```

**当前状态（09:40 实测）三者全等**：线上 manifest 的 sha256/size == 本地文件 == CNB `hash_value`；
版本号仍是 `f3665d0` / `55bf4b8`；解包内容与 `git show <sha>` 逐字节一致。
→ **功能上没问题**，只是别再拿旧哈希当基准。

---

## 5. 发布命令（构建成功后执行）

### 5.1 推荐：用封装脚本

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "D:\Octop-electron\utils\republish-video-components-admin.ps1"
```
（该脚本会重跑打包+发布；**若只想发布已建好的产物**，直接用 §5.2。）

### 5.2 只发布（产物已就绪）

⚠️ **数组参数必须用调用运算符 `&` + 数组变量**。`powershell -File` 传不进 `[string[]]$Files`
（`logs/component-publish.log` 里上次就是这么炸的：「找不到接受实际参数…位置形式参数」）。

```powershell
$dist = 'D:\Octop-electron\desktop\src\release\video-components-dist'

# 清单必须以 manifest.json 这个附件名发布
Copy-Item -LiteralPath "$dist\release-manifest.json" -Destination "$dist\manifest.json" -Force

# 从清单派生附件列表，避免手写版本号写错
$catalog = Get-Content -LiteralPath "$dist\release-manifest.json" -Raw -Encoding utf8 | ConvertFrom-Json
$files = @()
foreach ($c in $catalog.components) { $files += "$dist\$($c.id)-$($c.version).zip" }
$files += "$dist\manifest.json"

# 复用已存在的 Release，只覆盖附件，不删重建
& 'D:\Octop-electron\utils\publish-video-components.ps1' `
    -Slug 'mengxa.com/octop-electron-deploy' `
    -Tag 'components-v2' `
    -UpdateOnly `
    -Files $files
```

**为什么用 `-UpdateOnly` 而不是 `-Replace`**：`-Replace` 会先删同 tag 的旧 Release 再重建 →
**删完重建失败 = 分发彻底中断**（客户端就没包可下了）。`-UpdateOnly` 只更新附件。

**发布脚本的已知坑**（已在脚本里修好，别回退）：
- `ConvertTo-Utf8Json` 必须 `return ,([Text.Encoding]::UTF8.GetBytes($json))`
  —— `return` 会**枚举 byte[]**，API 收到一串数字报 `cannot unmarshal number into ...PostReleaseForm`。
- 清单读写**按字节 + 手动剥 UTF-8 BOM**（`Set-Content -Encoding utf8` 在 5.1 下带 BOM，
  不剥掉 `ConvertFrom-Json` 直接报「无效的 JSON 基元」）。
- 写回清单用 **UTF-8 无 BOM**。
- 大文件上传用 `C:\Windows\system32\curl.exe -T`（`Invoke-WebRequest -InFile` 中途易断连），
  失败重试 3 次，**每次重试都重新取上传槽位**。

---

## 6. 凭据与前置

| 项 | 位置 / 值 | 状态 |
|---|---|---|
| 发布令牌 | `~/.cnb_token`（`cnb:<token>` 一整行） | ✅ 实测有 Release 写权限 |
| 分发仓 | `mengxa.com/octop-electron-deploy`（私有） | ✅ `ls-remote` 通 |
| Release tag | `components-v2`（id `2130302669870907392`） | ✅ 存在，3 个附件 |
| API 基址 | `https://api.cnb.cool` | ✅ |
| git / curl / tar | `C:\Program Files\Git\cmd\git.exe`、`C:\Windows\system32\curl.exe`、`tar.exe` | ✅ 都在 |
| Node | `.tools\node\node.exe`（v24） | ✅ build-exe 自动找 |
| rea-video base python | `C:\Users\huawei\AppData\Roaming\uv\python\cpython-3.13-windows-x86_64-none` | ✅（venv 的 `pyvenv.cfg` home） |
| capsule base python | `.tools\uv-python\cpython-3.12-windows-x86_64-none` | ✅ |
| 共享 base python | `desktop\portable\runtimes\windows-amd64\python.exe` | ✅ |
| 磁盘 | D: 剩 57 GB | ✅ 够（装配 1.7 GB + ZIP 630 MB） |

**组件工作区必须干净且与锁一致**（否则重演 §2.1 的错配）：
```bash
git -C rea-video diff --stat f3665d0bbcc401adfed9c1f4e5b24cc3923a416e HEAD   # 空 = 一致
git -C capsule-cinema diff --stat 55bf4b848c174513d68aacae948955639526d8d4 HEAD # 空 = 一致
git -C rea-video status --porcelain      # 只有 ?? uv.lock，无害
git -C capsule-cinema status --porcelain # 空
```

---

## 7. 已知遗留 / 风险

| # | 项 | 说明 | 处置 |
|---|---|---|---|
| R1 | **旧附件会残留** | CNB 没有可用的资产删除路由（探测过 `DELETE /assets/{id}` 和 `/assets/{id}/delete`，都 404）。现在 Release 挂 5 个附件：新 2 个 ZIP + 旧 2 个 ZIP + 1 个 manifest.json（manifest 是原地覆盖，id 不变） | 客户端按清单里的 URL 取，**不会取错**（已实测线上 manifest 指向新包）；Release 体积多约 630 MB。要清理得找 CNB 侧其它接口。**不影响功能，可延后** |
| R2 | **壳也要重出** | 版本锁编译进壳 | ✅ 已解决：本次构建已重出壳（`f3665d0`×2、`55bf4b8`×2，旧锁 0 次），绿色包/portable exe 也已重出 |
| R3 | ~~后端三个 setting 要配~~ | **✅ 已配（09:05 实测，之前误判）** —— 远程后台 `https://ocbot.aixifs.com/videogen` 的 `settings` 表里 `component_download_manifest_url` / `component_download_token` / `remotion_download_manifest_url` / `runtime_download_manifest_url` **四个全在**。用 JWT 调 `/videogen/api/providers/component-download` 实测返回正常，token 下载新包 `HTTP 206` ✅ | **无需动作**。⚠️ 只有**本机** `~/.octop/octop.db` 是空的（本机后台没跑分发）—— 那不影响远程后台 |
| R3b | **远程后台访问方式**（本次新查到的） | `ssh ocdev.aixifs.com`（`~/.ssh/config`，**端口 13122**，root，`D:/.ssh/id_ed25519`）；服务 `octop.service` → `/opt/Octop-electron/.venv/bin/octop run --host 127.0.0.1 --port 8088`；DB `/opt/octop-data/octop.db`（读用 `file:...?mode=ro`） | ⚠️ **`OCTOP_BASE_PATH=/videogen`**：后端自己剥前缀 → loopback 上**必须带 `/videogen` 前缀**，否则 404（`/api/providers/component-download` 直接 404，加前缀才 401）。路由挂载见 `src/octop/api/app.py` 的 `_RouterMount(...)` |
| R3c | **两支令牌不同** | 远程 setting 里的 `component_download_token` = `7OQjhT…`（= `octop-deploy-key`，**只读**分发密钥）；本机 `~/.cnb_token` = `ay0MJX…`（**有写权限**，发布用） | 两支都有效、用途不同。别混用：发布用本机那支，分发下载用远程那支 |
| R4 | **`utils/fix-green-capsule-cinema.ps1` 里还有旧锁** | 第 106 行 `$CapsuleVersion = "ffbd2788…"`、107 行 rea-video 是 `7a623e9…`（更旧） | 那是绿色版修补脚本的独立常量，**不参与本次打包链路**，未动。要一致可另行同步 |
| R5 | **本地不跑全量测试** | 项目规则：本地只证明能编译（`make format/lint/typecheck` + `tsc`），全量由凌晨定时任务跑 | 已遵守 |
| R6 | **父仓库有未跟踪文件** | `issue_body.md`、`issue_body2.md`、`pr29.json`、`merge_pr29.json`、`swagger.json` | 与本任务无关，**别 `git add .`** |
| R7 | **嵌套仓库别 `git add`** | `rea-video/`、`capsule-cinema/` 是独立仓，父仓 `git add .` 会记成 gitlink(160000) | 父仓只改版本锁 SHA |

---

## 8. 接手后的第一步

**本任务已全部完成**（打包 + 发布 + 远程后台复核），剩下的只有「提交改动」待用户拍板。
若要复核现状，按下面三步：

1. **看远程后台配置**（这是之前被误判的一环）：
   ```bash
   ssh ocdev.aixifs.com "cd /opt/octop-data && /opt/Octop-electron/.venv/bin/python -c \"
   import sqlite3
   c=sqlite3.connect('file:/opt/octop-data/octop.db?mode=ro',uri=True)
   r=dict(c.execute('select key,value from settings').fetchall())
   for k in ['component_download_manifest_url','component_download_token','remotion_download_manifest_url','runtime_download_manifest_url']:
       print(k,'=',(r.get(k) or '<NOT SET>')[:70])\""
   ```
   ⚠️ 远程 DB 在 `/opt/octop-data/octop.db`，**不是**本机 `~/.octop/octop.db`。
   ⚠️ loopback 请求**必须带 `/videogen` 前缀**（`OCTOP_BASE_PATH=/videogen`，后端自己剥）。

2. **核对线上三方一致性**（线上 manifest ↔ 本地文件 ↔ CNB `hash_value`）：
   见 §4.5 的 Python 片段。**不要用本文档里的旧哈希值当基准**。

3. **确认未提交改动**：
   ```bash
   git status --porcelain
   git diff --stat
   ```
   应只有 §3 那 4 个文件（外加无关的未跟踪文件）。
   → 然后**问用户是否提交**。
