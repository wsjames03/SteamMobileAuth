# SteamMobileAuth

**Languages:** [简体中文](#简体中文) · [English](#english)

---

## 简体中文

把 [Steam Desktop Authenticator (SDA)](https://github.com/JustArchiNET/SteamDesktopAuthenticator) 的核心功能移植为 **跨平台 PWA（Blazor WebAssembly）+ 一个薄的转发后端**：在 Windows 上部署后，iPhone / Android 浏览器（或添加到主屏幕）即可生成 Steam 令牌验证码、处理交易确认，不需要 Mac。

> ⚠️ 本项目是非官方工具，仅用于管理你自己拥有的 Steam 账号。请勿分享你的 `.maFile`、`shared_secret`、`identity_secret` 或保险库密码。

### 功能

- **Steam 令牌 5 位码**：30 秒步长，算法与原版 SDA 完全一致
- **本地加密保险库**：密码经 PBKDF2-SHA256(210,000 次) + AES-256-GCM 加密后只保存在浏览器 `localStorage`；**服务器不保存任何账号数据**
- **多账号导入**：粘贴 maFile JSON / 手填 `shared_secret` + 账号名 / 一次选择多个 `.maFile` 批量导入；也可直接选择包含 `.maFile` 和 `manifest.json` 的 `.zip` 压缩包（普通 zip 自动解压，加密 zip 支持 ZipCrypto 与 AES-256，会提示输入压缩包密码）；加密的 maFile 自动识别并弹窗输一次密码批量解密（需同时选中同目录 `manifest.json`）
- **账号卡片**：备注编辑、上下移动排序、一键隐藏用户名（隐藏后备注放大显示在用户名位置）、一键复制验证码
- **交易确认**：列出待确认项目并接受/拒绝；`AccessToken` 过期时自动用 `RefreshToken` 换新并回写保险库
- **代理设置**：登录页可填转发代理地址，按请求经后端转发；留空则服务器直连
- **Steam 校时**：优先通过后端校时，失败回退本机时间
- **PWA**：可添加到主屏幕、离线缓存静态资源、新版发布后自动更新

### 技术栈与结构

- .NET 8（Blazor WebAssembly + ASP.NET Core Minimal API），WebCrypto 用于浏览器端加解密

```
SteamAuth.Core/              共享类库：TOTP、maFile 解析、SDA 加解密、确认哈希、确认客户端、relay 客户端、校时
SteamMobileAuth.Web/         Blazor WASM PWA（Pages/Home.razor 单页界面，wwwroot/js/vault.js WebCrypto，wwwroot/css/app.css）
SteamMobileAuth.Server/      Minimal API：静态托管 PWA + POST /api/relay（白名单转发 Steam）+ GET /api/health
tutorial/                    三份单文件 HTML 教程（SSH 密钥登录、云端部署、DuckDNS + Caddy）
docs/DEPLOY_TUTORIAL.md      脱敏的部署与运维教程
```

### 快速开始（本机）

环境要求：.NET 8 SDK（Windows / Linux / macOS 均可构建）。

```powershell
# 1. 发布前端
dotnet publish SteamMobileAuth.Web -c Release -o publish
Remove-Item -Recurse -Force SteamMobileAuth.Server\wwwroot -ErrorAction SilentlyContinue
mkdir SteamMobileAuth.Server\wwwroot
Copy-Item -Recurse publish\wwwroot\* SteamMobileAuth.Server\wwwroot\

# 2. 发布服务端（含 wwwroot）
dotnet publish SteamMobileAuth.Server -c Release -o out-new
```

运行：

```powershell
$env:URLS="http://127.0.0.1:5203"
.\out-new\SteamMobileAuth.Server.exe
```

然后浏览器打开 `http://localhost:5203`。

开发调试可只跑前端：`dotnet run --project SteamMobileAuth.Web`（此时 `/api/relay` 不可用，交易确认/校时需要完整 Server）。

> 手机上使用需要 **HTTPS**（WebCrypto 与 Service Worker 要求安全上下文）。局域网自签证书或云服务器 + Caddy 自动签发 Let's Encrypt 均可，详见 [docs/DEPLOY_TUTORIAL.md](docs/DEPLOY_TUTORIAL.md)。

### 部署到云服务器

推荐路径：Linux 服务器（Debian/Ubuntu）+ systemd + Caddy（自动 HTTPS）+ DuckDNS 免费域名。完整步骤见 [docs/DEPLOY_TUTORIAL.md](docs/DEPLOY_TUTORIAL.md)。

要点：

- 前端 `wwwroot` 会随服务端一起发布，无需单独部署
- 服务器只需安装 **ASP.NET Core Runtime 8.0**，发布用框架依赖包（约 16 MB）：
  `dotnet publish SteamMobileAuth.Server -c Release -r linux-x64 --self-contained false -o out-linux-fd`
- 服务器直连 Steam 不通时，在 Web 登录页「转发代理」填写服务器可用的 HTTP 代理即可

### 使用方法简介

1. 首次打开设置保险库密码（至少 6 位）。忘记密码无法恢复。
2. 点「+ 添加账号」：
   - 粘贴 `.maFile` 内容或手填 `shared_secret`
   - 或选择 `.maFile` / `.zip` 文件（可多选）；zip 内可包含 `.maFile` 与 `manifest.json`（支持 ZipCrypto / AES-256 加密 zip，会提示输入压缩包密码）；加密的 maFile 请同时选中同目录的 `manifest.json`
3. 账号卡片上：
   - 眼睛图标：隐藏/显示用户名（隐藏后有备注则放大显示备注）
   - 复制图标：复制 5 位验证码（不含空格）到剪贴板
   - 备注 / 交易确认 / 删除，右下角上下箭头调整顺序
4. 换浏览器/清空站点数据/换域名 = 新 origin，保险库为空，需要重新导入。

### 已知限制

- 不提供「用手机扫码/新令牌绑定」流程：继续用 SDA「Login again」刷新 Session 后导出 maFile 再导入
- `RefreshToken` 过期或被吊销（登出所有设备、改密码）后需要回 SDA 重新登录导出 maFile
- 暂不支持导出加密 maFile
- 服务端不持久化任何数据；`/api/relay` 仅白名单转发 `steamcommunity.com/mobileconf/*`、`api.steampowered.com` 的 `GenerateAccessTokenForApp` 与 `QueryTime`

### 配套教程

- [docs/DEPLOY_TUTORIAL.md](docs/DEPLOY_TUTORIAL.md) — 云端部署、SSH 加固、DuckDNS + Caddy 教程
- `tutorial/ssh-key-login-tutorial.html` — 关闭 SSH 密码登录、启用密钥登录
- `tutorial/steam-mobile-auth-deploy-tutorial.html` — SteamMobileAuth + Caddy 云端部署
- `tutorial/duckdns-caddy-tutorial.html` — DuckDNS + Caddy 自动签发 Let's Encrypt

### 许可

[MIT License](LICENSE) © 2026 SteamMobileAuth contributors

本项目为非官方工具，与 Valve / Steam 无关；Steam 是 Valve Corporation 的商标。

---

## English

A port of the core features of [Steam Desktop Authenticator (SDA)](https://github.com/JustArchiNET/SteamDesktopAuthenticator) to a **cross-platform PWA (Blazor WebAssembly) + a thin relay backend**. Deploy it from Windows and use any iPhone / Android browser (or install it to the home screen) to generate Steam Guard codes and handle trade confirmations — no Mac required.

> ⚠️ This is an unofficial tool, intended only for managing Steam accounts that you own. Never share your `.maFile`, `shared_secret`, `identity_secret`, or vault passphrase.

### Features

- **Steam Guard 5-character codes**: 30-second time step, algorithm identical to upstream SDA
- **Local encrypted vault**: passphrase → PBKDF2-SHA256 (210,000 iterations) + AES-256-GCM, stored only in browser `localStorage`; **the server stores no account data**
- **Multi-account import**: paste maFile JSON / enter `shared_secret` + account name / select multiple `.maFile` files at once; you can also pick `.zip` archives containing `.maFile` files and `manifest.json` (plain zips are extracted automatically; encrypted zips using ZipCrypto or AES-256 prompt for the archive password); encrypted maFiles are detected automatically and decrypted in one batch after entering the password once (select `manifest.json` from the same folder alongside them)
- **Account cards**: edit notes, reorder with up/down buttons, one-tap hide username (the note is shown enlarged in place of the username while hidden), one-tap copy code
- **Trade confirmations**: list pending confirmations and accept/decline; expired `AccessToken` is refreshed automatically with `RefreshToken` and written back to the vault
- **Proxy setting**: enter a relay proxy on the login screen; used per request by the backend; leave empty for direct connection
- **Steam time sync**: syncs via the backend first, falls back to local time
- **PWA**: installable to home screen, offline-cached static assets, auto-updates after a new release

### Tech Stack & Layout

- .NET 8 (Blazor WebAssembly + ASP.NET Core Minimal API); WebCrypto handles encryption/decryption in the browser

```
SteamAuth.Core/              Shared library: TOTP, maFile parsing, SDA encryption/decryption, confirmation hashing, confirmation client, relay client, time sync
SteamMobileAuth.Web/         Blazor WASM PWA (single-page UI in Pages/Home.razor, WebCrypto in wwwroot/js/vault.js, styles in wwwroot/css/app.css)
SteamMobileAuth.Server/      Minimal API: serves the PWA + POST /api/relay (allow-listed Steam forwarding) + GET /api/health
tutorial/                    Three single-file HTML tutorials (SSH key login, cloud deployment, DuckDNS + Caddy)
docs/DEPLOY_TUTORIAL.md      Sanitized deployment & operations guide
```

### Quick Start (Local)

Requirements: .NET 8 SDK (builds on Windows / Linux / macOS).

```powershell
# 1. Publish the frontend
dotnet publish SteamMobileAuth.Web -c Release -o publish
Remove-Item -Recurse -Force SteamMobileAuth.Server\wwwroot -ErrorAction SilentlyContinue
mkdir SteamMobileAuth.Server\wwwroot
Copy-Item -Recurse publish\wwwroot\* SteamMobileAuth.Server\wwwroot\

# 2. Publish the server (with wwwroot)
dotnet publish SteamMobileAuth.Server -c Release -o out-new
```

Run:

```powershell
$env:URLS="http://127.0.0.1:5203"
.\out-new\SteamMobileAuth.Server.exe
```

Then open `http://localhost:5203` in a browser.

For frontend-only development: `dotnet run --project SteamMobileAuth.Web` (`/api/relay` is unavailable there; trade confirmations and time sync need the full Server).

> Phones require **HTTPS** (WebCrypto and Service Workers need a secure context). Either a LAN self-signed certificate or a cloud server with Caddy issuing Let's Encrypt certificates works — see [docs/DEPLOY_TUTORIAL.md](docs/DEPLOY_TUTORIAL.md).

### Deploying to a Cloud Server

Recommended: a Linux server (Debian/Ubuntu) + systemd + Caddy (automatic HTTPS) + a free DuckDNS domain. Full walkthrough in [docs/DEPLOY_TUTORIAL.md](docs/DEPLOY_TUTORIAL.md).

Key points:

- The frontend `wwwroot` is published together with the server; nothing extra to deploy
- The server only needs **ASP.NET Core Runtime 8.0** when using the framework-dependent build (~16 MB):
  `dotnet publish SteamMobileAuth.Server -c Release -r linux-x64 --self-contained false -o out-linux-fd`
- If the server cannot reach Steam directly, enter an HTTP proxy reachable from the server in the 「转发代理」 (relay proxy) field on the login screen

### Usage Overview

1. On first launch, set a vault passphrase (at least 6 characters). It cannot be recovered if forgotten.
2. Tap "+ 添加账号" (Add account):
   - Paste `.maFile` contents, or enter `shared_secret` manually
   - Or pick `.maFile` / `.zip` files (multi-select supported); a zip may contain `.maFile` files plus `manifest.json` (ZipCrypto and AES-256 encrypted zips are supported and prompt for the archive password); for encrypted maFiles also select `manifest.json` from the same folder
3. On each account card:
   - Eye icon: hide/show username (while hidden, the note is shown enlarged if present)
   - Copy icon: copy the 5-character code (without the space) to the clipboard
   - Note / Trade confirmations / Delete, and the up/down arrows at the bottom-right to reorder
4. A different browser, cleared site data, or a different domain = a new origin: the vault is empty and accounts must be imported again.

### Known Limitations

- No "scan QR / new authenticator enrollment" flow: keep using SDA's "Login again" to refresh the Session, export the maFile, and import it here
- If `RefreshToken` expires or is revoked (logged out of all devices, password changed), log in again in SDA and export a fresh maFile
- Exporting encrypted maFiles is not supported yet
- The server persists nothing; `/api/relay` only forwards allow-listed endpoints: `steamcommunity.com/mobileconf/*`, plus `GenerateAccessTokenForApp` and `QueryTime` on `api.steampowered.com`

### Companion Tutorials

- [docs/DEPLOY_TUTORIAL.md](docs/DEPLOY_TUTORIAL.md) — cloud deployment, SSH hardening, DuckDNS + Caddy guide
- `tutorial/ssh-key-login-tutorial.html` — disable SSH password login, enable key-based login
- `tutorial/steam-mobile-auth-deploy-tutorial.html` — SteamMobileAuth + Caddy cloud deployment
- `tutorial/duckdns-caddy-tutorial.html` — DuckDNS + Caddy automatic Let's Encrypt

### License

[MIT License](LICENSE) © 2026 SteamMobileAuth contributors

This is an unofficial project and is not affiliated with Valve / Steam; Steam is a trademark of Valve Corporation.