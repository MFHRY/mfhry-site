# MFHRY Desktop

MFHRY 网站的 Windows 客户端与独立安全管理器。客户端使用内置 CefSharp/Chromium 打开 `https://mfhry.store`，包含音乐、小游戏和账户入口，不修改网站权限或验证流程。

## 下载

从 [Releases](https://github.com/mfhry/mfhry-desktop/releases) 下载 v1.0.0 的 Windows x64 ZIP：

- `MFHRY-Desktop-1.0.0-win-x64.zip`
- `MFHRY-Admin-1.0.0-win-x64.zip`
- `SHA256SUMS.txt`

ZIP 已包含 .NET 10 主程序运行时（`runtime\`）与浏览器文件，不依赖系统预装 .NET。主程序和 Chromium 子进程都通过包内 `runtime\` 运行；子进程使用 CefSharp 官方 `CefSharp.BrowserSubprocess.exe`，其 runtimeconfig 允许向更高主版本滚动。必须完整解压后运行其中的 EXE，不要单独复制 EXE。支持 Windows 10/11 x64，首次启动需要联网。

## 桌面模式

| 模式 | 快捷键 | 行为 |
| --- | --- | --- |
| 听歌 | `Ctrl+1` | 音乐模式界面 |
| 游戏 | `Ctrl+2` | 游戏模式界面 |
| 沉浸 | `Ctrl+3` | 自动全屏并隐藏工具栏与状态栏 |
| 办公 | `Ctrl+4` | 办公模式界面 |

`F11` 切换全屏。网页背景按本机时间自动切换清晨、白天、黄昏、夜晚，每分钟刷新。桌面端和网页端使用同一个账户，但浏览器会话相互独立。

## 安全管理器

安全管理器用于轮换 Cloudflare Pages 生产环境的 `ADMIN_KEY`：

1. 填写 Cloudflare API Token、账户 ID 与 Pages 项目名。
2. 校验项目访问权限，再在线校验当前管理员口令。
3. 用户确认后生成新密钥并更新 Pages 生产环境。
4. 轮换工具最多等待五分钟确认网站接受新密钥；成功后才用 Windows DPAPI 加密保存 Token 与密钥。

API Token 需要目标账户的 **Pages Write** 权限。工具以普通用户权限运行，旧密钥不保存，不包含任何预设 Token 或密钥。执行前仍需核对账户和项目，轮换会影响使用旧管理员密钥的调用方。

## 本地构建

环境：Windows 10/11 x64、.NET SDK 10、Node.js 20+、PowerShell。

```powershell
npm run build
npm test
npm run publish
```

发布文件生成到 `artifacts/v1.0.0/`。`npm test` 会启动管理器与桌面端各五秒进行 UI 冒烟测试；桌面测试会初始化 CefSharp。

## 项目结构

- `src/Mfhry.Desktop`：CefSharp WinForms 客户端、四种模式与时段背景。
- `src/Mfhry.Admin`：Cloudflare 管理员密钥轮换界面。
- `src/Mfhry.Core`：DPAPI 凭据存储与 Cloudflare API 客户端。
- `tests/Mfhry.Smoke`：桌面端与管理器启动测试。
- `scripts/publish.ps1`：桌面端与管理器发布、便携运行时打包、ZIP 与 SHA-256 校验值。
- `licenses`：第三方组件许可与声明。

仓库不包含 Cloudflare Token、管理员密钥、浏览器 Cookie 或用户凭据。
