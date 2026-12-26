# CNB 发布通道

> 当前口径：Windows 桌面客户端是**免安装绿色包 zip**（`Octop-desktop-windows-amd64-<version>.zip`，
> electron-builder `win.target: ["zip"]`），不再有安装器。CNB Release 上挂什么，
> 规则只有一处实现——`scripts/cnb-release/assets.py`。下载页模板见
> `scripts/cnb-release/REPO_README*.md`，发布矩阵见
> [RELEASE-MATRIX.md](./RELEASE-MATRIX.md)，构建入口见
> [desktop-windows-build.md](./desktop-windows-build.md)。
>
> 旧文档 [`gitee-release.md`](./gitee-release.md) 保留作决策沿革（Go/Wails 时代 +
> Gitee 通道），里面的体积实测与「slim 客户端首启下载运行时」已不适用于当前绿色包形态。

## 一、发布目标

| 仓库 | slug | 放什么 | 可见性 |
|---|---|---|---|
| 客户端发布仓 | `mengxa.com/ZHIYINGJIANG` | Windows 绿色包 zip、Release 说明、下载页 README | **公开**——任何人可匿名下载 |
| 受管组件分发仓 | `mengxa.com/octop-electron-deploy` | rea-video / capsule-cinema 的组件 ZIP + `release-manifest.json` | 私有——只在桌面端内部下载 |

两个仓库不要混：客户端给用户下载，组件只给客户端拉取。组件那条链路是
`scripts/publish-video-components.ps1`，客户端这条是本文件描述的
`scripts/cnb-release/`。

## 二、附件规则

**CNB 单个 Release 附件上限 5 GB**（attachments 插件文档：「暂支持 5GB 以内的文件上传」）。

这与旧 Gitee 通道有本质区别：Gitee 上限 100 MB，Windows 绿色包（约 1.1 GB）
根本传不上去，只能「留在 GitHub Release、Release 说明里给外链」。迁到 CNB 后
**不再需要这套外链兜底**——绿色包直接作为附件上传。

规则只有一处实现（`scripts/cnb-release/assets.py`），CI 与本地手工发布都调
同一套脚本，所以两边不会选出不同的附件：

| 规则 | 说明 |
|---|---|
| 平台 | 本轮只发 Windows（`--platform windows`）；`--platform all` 可发全平台 |
| 不分发的产物 | `slim` 客户端、`.whl` / `.tar.gz`（Python 包）——下载页与 Release 说明都不提供它们，传上去只是多出没人链接的附件 |
| 大小 | 5 GB 上限只作为守卫；正常产物全部上传 |

## 三、CNB API 的三个怪癖（脚本已按此实现）

### 1. 附件不是直接 POST，是三步握手

```
POST /{repo}/-/releases/{id}/asset-upload-url   {asset_name, size, overwrite}
    → { upload_url, verify_url, expires_in_sec }
PUT  upload_url                                 ← 预签名地址，**不带** Authorization
POST verify_url                                 ← **必须带** Authorization
```

- `size` 必须等于文件真实字节数，CNB 会核对；
- 预签名 PUT 是一次性、带时限的（`expires_in_sec`），大文件上传要控制好时间；
- `verify_url` 少了 Authorization 会 401——这是最容易踩的一条；
- 预签名 PUT 不能带请求头（会破坏签名），所以上传走裸 PUT。

### 2. 建 Release 要求 `target_commitish` 指向**发布仓库自身**的 commit

发布仓库（`mengxa.com/ZHIYINGJIANG`）与代码仓库（`Octop-electron`）是两个不同
的仓库。本地 checkout 的 SHA 在发布仓库里不存在，直接传会报
`400 invalid commit revision`。所以取**发布仓库自己的分支名**（`main`）。

CNB 也没有创建 commit 的 API（只有 `git/blobs` 建 blob、`git/contents` 读文件），
所以下载页的推送走 git push，而不是像 Gitee 那样用 contents API。

### 3. 认证与权限

- 头：`Authorization: Bearer <token>` + `Accept: application/json`；
- token 按仓库授权，需要对目标仓库有 `repo-release:r` / `repo-release:rw`；
- 换仓库可能 403——令牌是按仓库发的。

## 四、前置条件

### 1. 仓库 Secrets

| Secret | 说明 |
|---|---|
| `CNB_TOKEN` | CNB 访问令牌，对发布仓库有 `repo-release:r` / `repo-release:rw` |
| `GH_PAT` | 读取**别的** GitHub 仓库的 Release 资产时需要；资产来自本仓库时用自带的 `GITHUB_TOKEN` 即可 |

本机手工发版时，token 可以放在 `~/.cnb_token`（格式 `cnb:<token>`，密码部分用作
Bearer token），脚本的读取顺序是 `--token` → `$CNB_TOKEN` → `~/.cnb_token`。

> ⚠️ 仓库 `mengxa.com/octop-electron-deploy` 的组件分发令牌与客户端发布令牌
> 可能不是同一个——令牌按仓库授权。本机 `~/.ssh/.cnb_token`（多段）里的
> `octop-electron-three-git-repo-npc-start` 覆盖本仓库 + capsule-cinema。

### 2. 产物必须先在 GitHub Release 上

脚本从 GitHub Release 拉附件，所以桌面发版（GitHub Release）要先完成。

## 五、发版步骤

### CI（推荐）

```
Actions → CNB Release → Run workflow
  tag        = v1.6.0
  source_repo = 留空（本仓库）或填 owner/repo
  cnb_repo   = mengxa.com/ZHIYINGJIANG
  platform   = windows（默认）或 all
```

工作流做四件事：

1. 从 GitHub Release 拉取**属于本轮平台**的附件（`scripts/cnb-release/list_release_assets.py`）；
2. 用 GitHub Release 的正文生成 CNB Release 说明（`scripts/cnb-release/release_notes.py`）；
3. 把下载页推到 CNB 仓库（`scripts/cnb-release/push_readme.py`，git push）；
4. 调 CNB API 建 Release 并逐个上传附件（`scripts/cnb-release/publish_release.sh`）。

### 本机手工执行

一键走完（拉资产 → 生成说明 → 同步下载页 → 建 Release 上传）：

```bash
export CNB_TOKEN=...
bash scripts/cnb-release/publish_from_github.sh \
  --tag v1.6.0 \
  --source-repo zhuimeng2026-hub/Octop \
  --repo mengxa.com/ZHIYINGJIANG \
  --platform windows     # 默认就是 windows；--platform all 可发全平台
```

分步执行：

```bash
export CNB_TOKEN=...

# 1. 同步下载页，拿到 commit
sha="$(python3 scripts/cnb-release/push_readme.py \
  --repo mengxa.com/ZHIYINGJIANG --tag v1.6.0 --token "$CNB_TOKEN")"

# 2. 建 Release 并上传
scripts/cnb-release/publish_release.sh \
  --tag v1.6.0 --repo mengxa.com/ZHIYINGJIANG --token "$CNB_TOKEN" \
  --assets-dir release-assets --body-file release-notes.md
```

> **下载页是模板，必须传 `--tag`。** `REPO_README*.md` 里的下载链接写成
> `{{TAG}}` / `{{VERSION}}` / `{{REPO}}` / `{{CNB_WEB}}` 占位符，由
> `push_readme.py` 按本次发布渲染。渲染后如果页面里还出现**别的** tag 或版本号，
> 脚本直接中止并点名是哪一个 —— 否则新 Release 的页面会安静地指向旧安装器，
> 而因为内容与线上完全一致，连一次提交都不会产生，根本看不出来。

## 六、注意事项

- **附件 5 GB 上限**是守卫不是瓶颈。绿色包约 1.1 GB，直接传。
- **CNB Release 可以改 tag 指向吗？** 与 Gitee 不同，CNB 的 `PATCH
  /-/releases/{id}` 只能改 body / name / prerelease / draft，**不能移动 tag**。
  复用已有 Release 时如果内容变了，用新 tag 发。
- **fork 的 GitHub Actions 只有 `workflow_dispatch` 能触发**（push / schedule 不触发）。
- **受管组件走另一条链路**：`scripts/publish-video-components.ps1` →
  `mengxa.com/octop-electron-deploy`，清单文件 `release-manifest.json` 另行提交到
  仓库 main 分支根目录。

## 七、相关文件

| 主题 | 位置 |
|---|---|
| CNB 发布工作流 | `.github/workflows/cnb-release.yml` |
| 一键发布（从 GitHub Release 到 CNB） | `scripts/cnb-release/publish_from_github.sh` |
| 发布脚本 | `scripts/cnb-release/publish_release.sh` |
| CNB API 封装 | `scripts/cnb-release/cnb_api.py` |
| CNB API 命令行入口 | `scripts/cnb-release/cnb_release.py` |
| Release 说明生成 | `scripts/cnb-release/release_notes.py` |
| 附件筛选规则（平台 + 大小） | `scripts/cnb-release/assets.py` |
| 附件清单 | `scripts/cnb-release/list_release_assets.py` |
| 下载页推送 | `scripts/cnb-release/push_readme.py` |
| 下载页内容源 | `scripts/cnb-release/REPO_README.md`、`scripts/cnb-release/REPO_README.en.md` |
| 组件分发（另一仓库） | `scripts/publish-video-components.ps1` |
| CNB OpenAPI 踩坑记录 | `docs/cnb-openapi.md` |
| 旧 Gitee 通道（历史） | `docs/gitee-release.md` |
