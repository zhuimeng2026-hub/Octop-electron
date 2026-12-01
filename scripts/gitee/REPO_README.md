# Octop 客户端下载

Octop 是一个开源自托管的 AI 助手平台：多用户、多智能体，单进程部署，不需要额外的
队列或中间件。本仓库用于分发 **Octop 桌面客户端** 的发行产物。

> 源码不在本仓库。源码见 [GitHub](https://github.com/TencentCloud/Octop) /
> [CNB](https://cnb.cool/mengxa.com/Octop)，本仓库只放下载页与 Release 产物。

## 解压即用

**绿色版**不需要安装：解压到任意可写目录，双击 `Octop.exe` 就能用。
不需要安装向导，不写 Program Files，不写注册表，不改系统 PATH。

客户端连接我们已部署好的 Octop 服务：登录、产品库、素材库、AI 分镜和方案编辑
都在服务器端，客户端只负责界面与本机渲染，**本机不需要安装 Python 运行时**。

本构建未做代码签名。下载的压缩包解压后可能仍带「来自互联网」标记，Windows
会拦下未知的 `Octop.exe`——先双击压缩包里的 `Unblock.bat` 解除标记，再启动
即可。本轮只提供 Windows 版，macOS 与 Linux 暂未发布。

## 1. 客户端

| 系统 | 下载 |
|---|---|
| Windows 10/11 x64 | [Octop-desktop-windows-amd64-{{VERSION}}.zip]({{GITEE_WEB}}/{{OWNER}}/{{REPO}}/releases/download/{{TAG}}/Octop-desktop-windows-amd64-{{VERSION}}.zip) |

各产物的体积见 [Releases]({{GITEE_WEB}}/{{OWNER}}/{{REPO}}/releases) 页面。

解压后得到的是整个应用目录，不要只拷 `Octop.exe`：目录里有 `Octop.exe`（主程序）、
`README.txt`（使用说明）、`Unblock.bat`（解除下载标记）、`resources\`（界面资源）、
`locales\` 等运行时文件，缺一个就起不来。

> 本仓库只提供这一个压缩包：包内的 `Octop.exe` 就是最新构建，不再单独提供裸 exe，
> 避免两个下载入口混用不同版本的产物。

全部发行版本见 [Releases]({{GITEE_WEB}}/{{OWNER}}/{{REPO}}/releases)。

## 2. 视频渲染环境（需要出片时才装）

本版**不附带**本机渲染引擎（Node + Remotion + Chromium，约 228 MB）。
要出片时，在界面「视频环境」页点 **一键安装**，客户端会从服务端下载并装到
程序同级的 `video-runtime/` 子目录。

- 未安装前该页显示「需要安装」，**其余功能完全不受影响**。
- 首次安装需下载约 228 MB，耗时取决于网络。
- 装完后点「重新检测」，显示「本机制作已就绪」即可正式出片。

## 用了什么

- 不需要额外装浏览器运行时：客户端自带渲染内核。
- 请把客户端解压到**可写目录**（不要放 `C:\Program Files`）：视频环境安装会写入程序同级目录。
- 视频环境装好后，绿色版目录会多出一个 `video-runtime/` 子目录（约 500 MB）。

## 文档

- 使用文档与部署指南：<https://github.com/TencentCloud/Octop/tree/main/docs>
- API 参考：<https://github.com/TencentCloud/Octop/blob/main/docs/api.md>

## 许可

MIT，见源码仓库。
