# SteamMobileAuth

**Languages:** [简体中文](#简体中文) · [English](#english)

---

## 简体中文

把 [Steam Desktop Authenticator (SDA)](https://github.com/wsjames03/SteamDesktopAuthenticator.git) 的核心功能移植为 **跨平台 PWA（Blazor WebAssembly）+ 一个薄的转发后端**：在 Windows 上部署后，iPhone / Android 浏览器（或添加到主屏幕）即可生成 Steam 令牌验证码、处理交易确认，不需要 Mac。

> ⚠️ 本项目是非官方工具，仅用于管理你自己拥有的 Steam 账号。请勿分享你的 `.maFile`、`shared_secret`、`identity_secret` 或保险库密码。

> **免责声明：本项目为社区志愿者维护的非官方项目，与 Valve / Steam 没有任何关联，也不提供任何形式的官方支持。你使用本软件的风险完全由自己承担，并自行负责做好备份与防止设备、浏览器、保险库密码或自建服务器被未授权访问。作者不对因使用本软件导致的账号受限、登录会话被劫持、数据或令牌丢失承担任何责任。使用本软件前请确认你了解相关风险。**

> **重要提醒：请始终备份你的原始 `maFile` / SDA 数据，并妥善保存 Steam 令牌撤销码（Revocation Code）或备份码。如果忘记保险库密码、清空浏览器站点数据、丢失设备且没有备份或撤销码，可能导致无法登录或无法移除令牌。**

> **风险提示：在浏览器中保存 TOTP 令牌、允许扫码登录和使用非官方接口本身会扩大攻击面（例如设备被入侵、浏览器扩展、误扫钓鱼二维码或自建服务器被攻陷时，账号可能被完全接管）。如果你可以使用 Steam 官方手机 App，请优先使用官方方案；本项目仅适用于你明确了解风险并自行承担后果的场景。**

### 功能

- **Steam 令牌 5 位码**：30 秒步长，算法与原版 SDA 完全一致
- **本地加密保险库**：保险库 v3 用随机 256 位 DEK 加密数据，DEK 分别由「密码 → PBKDF2-SHA256(600,000 次)」、可选的「Passkey PRF → HKDF-SHA256」和可选的「恢复密钥 → HKDF-SHA256」派生的 KEK 用 AES-256-GCM 包裹，只保存在浏览器 `localStorage`；数据密文通过 AES-GCM AAD 绑定保险库 ID 与修订号 `rev`（防篡改/防回滚），旧 v1/v2 保险库首次密码解锁自动迁移；**服务器不保存任何账号数据**
- **Passkey 解锁**：解锁后点击顶部齿轮「设置」菜单设置 Passkey，下次用 Face ID / 指纹 / 设备锁解锁，密码始终可兜底（需 HTTPS 域名；PRF 扩展要求 iOS 18+ 及较新的 Chrome / Edge / Firefox）
- **恢复密钥（可选）**：创建保险库时可勾选同时生成恢复密钥（`SVA-RECOVERY-1-…`，只展示一次，附二维码与复制按钮）；解锁后也可在顶部「设置」菜单中生成、重新生成或移除。忘记密码时可在解锁页输入或扫描恢复密钥二维码重置密码，重置会轮换 DEK、生成新的恢复密钥并清除旧 Passkey（需解锁后重新设置）
- **离线加密备份**：解锁后在顶部「设置」菜单中使用「导出加密备份」导出保险库文件，导出前需再次输入保险库密码，并用**独立的备份口令**（至少 8 位、不能与保险库密码相同）重新加密；恢复时可从解锁页或首次设置页选择备份文件，严格校验文件头并用备份口令解密；导入前会比较保险库 ID 与修订号提示旧版本/不同保险库，自动保留导入前快照（可在解锁页撤销），导入后仍需输入该保险库的密码才能解锁
- **通用 TOTP 令牌**：除 Steam 5 位码外，还支持标准 TOTP（6-8 位，周期与 SHA1 / SHA256 / SHA512 可配，默认 30 秒 / 6 位 / SHA1），可与 Steam 令牌混合管理
- **多账号导入**：「+ 添加账号」是二级菜单，包含**扫码输入**（摄像头扫码或上传二维码图片，支持 Steam 令牌与通用 TOTP 的 `otpauth://` 二维码及 maFile JSON，直接在扫码弹窗内上传图片）、**手动输入 TOTP**（输入 Key 手动添加，可选 Steam 令牌 Base64 `shared_secret` 或通用 TOTP Base32 密钥及 6-8 位、周期、算法，默认通用 TOTP）和**来自 maFile**（选择 `.maFile` / `lock.json` / `.zip` 文件或粘贴 maFile JSON；zip 内可包含 `.maFile`、`manifest.json`、`lock.json`，普通 zip 自动解压，加密 zip 支持 ZipCrypto 与 AES-256 并提示输入压缩包密码；`lock.json` 支持恢复密钥 `SDA-RECOVERY-1-…`、静态密码双因子、旧版解锁密码或原 maFile 口令，并可摄像头扫码或上传二维码图片识别恢复密钥二维码；加密的 maFile 自动识别并弹窗输一次密码批量解密，需同时选中同目录 `manifest.json`）
- **账号卡片**：备注编辑、上下移动排序、一键隐藏用户名（隐藏后备注放大显示在用户名位置）、一键复制验证码；删除账号有二次确认弹窗；TOTP 账号显示 `TOTP` 标签
- **交易确认**：弹窗列出待确认项目并接受/拒绝；`AccessToken` 过期时自动用 `RefreshToken` 换新并回写保险库
- **Steam 扫码登录**：带有效 Session 的 Steam 账号卡片验证码旁有扫码图标，扫电脑端 Steam 登录二维码（`https://s.team/q/...`，摄像头扫码或上传图片）后读取请求信息，弹窗显示 IP、位置、平台、设备名称、登录历史及风险提示，可确认或拒绝登录；需 maFile 含 `shared_secret`、`SteamID` 与有效 Session
- **版本时间与重置**：解锁页底部显示当前构建的更新时间，方便确认 PWA 是否已更新；「忘记密码？重置保险库」会先警告，需等待 10 秒倒计时结束才能确认重置（清空本机保险库后重新导入）
- **Steam 校时与顶部状态栏**：优先通过后端校时，失败回退本机时间；标题与「+ 添加账号」之间有刷新校时按钮，第二行实时显示当前系统时间（时:分:秒）和「已校准 / 未校准」状态
- **多语言界面**：支持简体中文、English、日本語、한국어；设置密码页和解锁页提供带「语言 / Language」标签的语言下拉框，选择结果保存在本地并在下次打开时生效，首次打开按浏览器语言自动选择；Core/JS 错误消息也会按界面语言显示（README 仅维护中英双语）
- **PWA**：可添加到主屏幕、离线缓存静态资源、新版发布后自动更新

### 技术栈与结构

- .NET 10（Blazor WebAssembly + ASP.NET Core Minimal API），WebCrypto 用于浏览器端加解密

```
SteamAuth.Core/              共享类库：TOTP、maFile 解析、SDA 加解密、确认哈希、确认客户端、relay 客户端、校时
SteamMobileAuth.Web/         Blazor WASM PWA（Pages/Home.razor 单页界面，wwwroot/js/vault.js WebCrypto，wwwroot/js/qrgen.js 恢复密钥二维码生成，wwwroot/js/qrscan.js + jsQR.js 二维码扫描，wwwroot/css/app.css）
SteamMobileAuth.Server/      Minimal API：静态托管 PWA + POST /api/relay（白名单转发 Steam）+ GET /api/health
tutorial/                    单文件 HTML 教程（SSH 密钥登录、云端部署、DuckDNS + Caddy）
docs/DEPLOY_TUTORIAL.md      脱敏的部署与运维教程
```

### 快速开始（本机）

环境要求：.NET 10 SDK（Windows / Linux / macOS 均可构建）。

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
- 服务器直连 Steam 不通时，启动前设置环境变量 `PROXY_URL=http://主机:端口`，让服务端经 HTTP 代理转发（客户端和网络层自行挂 VPN 时无需设置）
- 推荐整包发布而不是逐个拷贝大量小文件：本机把 `out-linux-fd` 打成 zip（如 Windows 自带 `tar.exe -a -cf out-linux-fd.zip -C out-linux-fd .`），`scp` 到服务器 `/tmp`，再在服务器解压到新目录、停服务、替换旧目录、启动并做 `/api/health` 校验；校验成功后删除旧目录和临时 zip，失败则保留旧目录用于回滚（服务器需有 `unzip`）。完整命令示例见 [docs/DEPLOY_TUTORIAL.md](docs/DEPLOY_TUTORIAL.md) 或部署教程

### 使用方法简介

1. 首次打开设置保险库密码（至少 6 位），建议勾选「同时生成恢复密钥」并离线保存恢复密钥（只显示一次，附二维码，不要与密码或备份文件放在一起）。未设置恢复密钥时忘记密码无法恢复；解锁后可在顶部「设置」菜单（齿轮图标）设置或关闭 Passkey 解锁、生成/重新生成/移除恢复密钥，以及导出/恢复离线加密备份（本机测试请用 `http://localhost:5203` 而非 `127.0.0.1`，WebAuthn 不接受 IP）。设置密码页和解锁页可切换界面语言（中文 / English / 日本語 / 한국어）。解锁页底部显示当前构建的最后更新时间，方便检查 PWA 是否已更新；忘记密码时可点「用恢复密钥重置密码」（如已启用）或「忘记密码？重置保险库」，后者阅读警告并等待 10 秒倒计时结束后确认重置。
2. 解锁后顶部第一行标题与「+ 添加账号」之间有刷新按钮，用于重新向 Steam 校准时间；第二行显示实时系统时间与「已校准 / 未校准」状态。
3. 点右上角「+ 添加账号」打开二级菜单：
   - **扫码输入**：直接打开扫码弹窗（摄像头扫码，或点「上传二维码图片」）；支持 Steam 令牌与通用 TOTP 的 `otpauth://` 二维码及 maFile JSON
   - **手动输入 TOTP**：默认选择「通用 TOTP（6-8 位）」，可设置位数（6/7/8）、周期（默认 30 秒）与算法（SHA1/SHA256/SHA512）；也可在类型下拉中切换为「Steam 令牌（5 位，Base64 shared_secret）」
   - **来自 maFile**：选择 `.maFile` / `lock.json` / `.zip` 文件（可多选；zip 内可包含 `.maFile`、`manifest.json`、`lock.json`，支持 ZipCrypto / AES-256 加密 zip，会提示输入压缩包密码；加密的 maFile 请同时选中同目录的 `manifest.json`），或直接粘贴 `.maFile` 内容；有 SDA 桌面端 `lock.json` 时，输入恢复密钥（`SDA-RECOVERY-1-…`）和静态密码（如果设置了口令保护）或旧版解锁密码，也可以点「摄像头扫码」扫描桌面端显示的恢复密钥二维码，或「上传二维码图片」识别已保存的二维码图片
4. 账号卡片上：
   - 眼睛图标：隐藏/显示用户名（隐藏后有备注则放大显示备注）
   - 复制图标：复制验证码（不含空格）到剪贴板
   - 扫码图标（仅含 Session 的 Steam 账号）：扫描电脑端 Steam 登录二维码或上传二维码图片，核对 IP / 位置 / 平台 / 设备名称 / 登录历史与风险提示后「确认登录」或「拒绝登录」
   - 备注 / 交易确认（弹窗显示）/ 删除（有二次确认），右下角上下箭头调整顺序；TOTP 账号显示 `TOTP` 标签并按自身周期显示倒计时
5. 换浏览器/清空站点数据/换域名 = 新 origin，保险库为空，需要重新导入。

### 已知限制

- 不提供「用手机扫码/新令牌绑定」流程：继续用 SDA「Login again」刷新 Session 后导出 maFile 再导入
- Steam 扫码登录仅支持「手机端批准电脑端登录」；账号需有含 `SharedSecret`、`SteamID` 与有效 Session 的 maFile（手动 Key 添加的账号不显示扫码图标），且需通过本应用后端转发访问 Steam
- `RefreshToken` 过期或被吊销（登出所有设备、改密码）后需要回 SDA 重新登录导出 maFile
- 暂不支持导出加密 maFile
- 恢复密钥与离线备份都不会自动同步到云端；未设置恢复密钥且忘记密码时仍只能重置保险库并重新导入账号，请妥善保管恢复密钥、备份文件和原始 maFile / 撤销码
- Passkey 解锁依赖 WebAuthn PRF 扩展：iOS 需 18+，桌面端需较新的 Chrome / Edge / Firefox；同步 Passkey 的 PRF 输出只在同一生态内一致（如 iCloud Keychain 的 iPhone / Mac、Google Password Manager 的 Android / Chrome），跨生态设备请用密码解锁；密码始终可用
- 服务端不持久化任何数据；`/api/relay` 仅白名单转发 `steamcommunity.com/mobileconf/*`、`api.steampowered.com` 的 `GenerateAccessTokenForApp`、`QueryTime`、`GetAuthSessionInfo` 与 `UpdateAuthSessionWithMobileConfirmation`

### 安全说明与风险评估

个人自用场景下，本应用整体风险可控（偏低到中等）：二维码识别与加解密都在本地浏览器完成，服务器不保存账号数据、默认也不记录请求体。但以下风险需要了解并注意：

1. **误扫钓鱼二维码并批准（最需注意）**
   - Steam 登录二维码只包含登录请求，任何人都可以在自己的电脑上用 Steam 生成一个真实的 `s.team` 二维码（例如冒充客服、好友、活动）发给你；本应用只能校验域名是 `s.team`，无法判断请求由谁发起。一旦批准，对方电脑会获得该账号的持久登录会话。
   - 原则：只扫你自己电脑 Steam 登录页上显示的二维码，不扫任何聊天、邮件、网页或截图里别人发来的二维码。
2. **设备或保险库被他人使用 / 密码薄弱**
   - 解锁后，拿到设备的人可以复制验证码、批准登录、查看交易确认。
   - 即使启用了 Passkey，密码派生的 KEK 仍包裹同一 DEK，弱密码仍可能被离线爆破。请使用强且唯一的密码，并开启系统锁屏；不用时点「锁定」，不要把已解锁页面留在共享设备上。同理，导出的备份文件和恢复密钥一旦泄露，拿到它的人可离线尝试备份口令或直接解密（恢复密钥为 256 位随机值，无法爆破），请将备份文件、备份口令、恢复密钥和保险库密码分开保存，不要放进同一云盘目录或聊天记录。
3. **明文 maFile 残留**
   - 明文 `.maFile` 含有 `shared_secret`、`identity_secret` 和长期 `RefreshToken`，拿到文件即可生成令牌并换取新的 AccessToken。测试/导出后请删除或移入加密存储，不要留在下载目录、云盘、聊天记录或截图中。
4. **公网服务器、转发与部署**
   - 应用页面部署在公网时，保险库只存在于各自浏览器的本地存储，服务器上没有账号数据；但请确保 HTTPS 证书有效、SSH 仅密钥登录、只开放必要端口（如 22/443）、系统和运行时及时更新，并避免在服务端开启记录请求体的调试日志。若在服务端配置了 `PROXY_URL` 转发代理，确保代理可信，不要使用公共或来源不明的代理。
   - **扫码登录会经过你部署的服务器**：读取登录请求信息（`GetAuthSessionInfo`）、确认/拒绝登录（`UpdateAuthSessionWithMobileConfirmation`）以及时间校准都会经同源 `POST /api/relay` 转发到 Steam。扫码请求在传输过程中包含账号的 `access_token`（URL 查询参数）和确认签名；服务端只在内存中转发、不落盘、不记录请求体，但服务器管理员或被攻陷的服务器在请求瞬间可以看到这些信息。请把自己部署的服务器视为可信基础设施；浏览器无法直连 Steam（跨域与网络限制），因此不希望经过服务器时只能改用自己完全信任的自建环境。
   - `/api/relay` 只白名单转发必要的 Steam 接口，并按客户端 IP 限流（60 次/分钟）；服务器不校验调用者身份，但调用这些接口需要本人的 token，风险有限。
   - **ZIP 整包部署**：上传的 zip 只包含公开的程序集和前端静态资源，不含保险库或账号数据；解压到新目录后停服务替换，健康检查成功才删除旧目录和 `/tmp` 临时 zip，失败会提前中止并保留旧目录用于回滚。部署期间服务会短暂中断；若服务器为多用户主机，注意 `/tmp` 下临时 zip 的读取权限并确认部署后已清理。
5. **非官方接口的稳定性与账号风控**
   - 扫码登录与交易确认使用 Steam 移动端同款非公开接口（与 SDA 同类），并非官方文档 API：Steam 以后可能调整协议导致功能失效；正常个人使用频率与官方 App 接近，触发风控的概率很低，但无法保证 100% 无风险。请勿脚本化批量批准、轮询或高频调用。
6. **数据丢失**
   - 保险库仅保存在当前浏览器 `localStorage`；清空站点数据、换浏览器/域名或重置保险库都会丢失本机账号列表，服务器没有备份。请保留原始 maFile / SDA 备份（建议加密离线保存）；`RefreshToken` 过期或被吊销后需在 SDA 中重新登录并导出 maFile 再导入。
7. **其他细节**
   - 确认弹窗不会自动过期，但 Steam 登录请求几分钟内失效，过期后确认会报错，重新扫码即可。
   - 顶部「未校准」表示未能从 Steam 获取时间偏移，此时使用本机系统时间生成验证码；本机时钟漂移可能导致验证码被拒绝，可点刷新按钮重试或检查网络/系统时间。
   - 多语言仅影响界面与错误提示的显示，不改变加密、保险库或转发逻辑；新增文案若尚未翻译会回退显示原文或 key，升级后请核对主要文案。
   - 避免同时在多个标签页打开本应用操作，保险库保存可能互相覆盖。
   - 不要使用来源不明的浏览器扩展或公共电脑；收藏正确域名，警惕相似域名钓鱼。
   - 若怀疑误批准了登录：立刻在 Steam 修改密码并选择「登出所有设备」，检查近期登录记录，必要时重新生成令牌。

**日常使用清单**

- 只扫自己电脑上的 Steam 登录二维码；不扫别人发来的二维码。
- 批准前核对弹窗里的账号名、IP / 位置、平台与登录历史；出现「位置不一致」「异常频繁」「从未在此 IP 登录过」时格外警惕，不确定就点「拒绝登录」。
- 手机随身锁屏，用完点「锁定」；保持强密码 + Passkey。
- 删除测试用的明文 maFile，重要备份离线加密保存。
- 服务器保持 HTTPS、密钥登录和系统更新即可，个人轻量使用无需额外运维。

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

A port of the core features of [Steam Desktop Authenticator (SDA)](https://github.com/wsjames03/SteamDesktopAuthenticator.git) to a **cross-platform PWA (Blazor WebAssembly) + a thin relay backend**. Deploy it from Windows and use any iPhone / Android browser (or install it to the home screen) to generate Steam Guard codes and handle trade confirmations — no Mac required.

> ⚠️ This is an unofficial tool, intended only for managing Steam accounts that you own. Never share your `.maFile`, `shared_secret`, `identity_secret`, or vault passphrase.

> **DISCLAIMER: This project is maintained by community volunteers, is not affiliated with Valve / Steam in any way, and comes with no official support. You use this software entirely at your own risk and are responsible for making backups and preventing unauthorized access to your device, browser, vault passphrase, and self-hosted server. The authors accept no liability for account restrictions, hijacked login sessions, or lost data or tokens resulting from use of this software. Do not use it unless you understand and accept these risks.**

> **REMEMBER: Always keep backups of your original `maFile` / SDA data and store your Steam revocation code or backup codes somewhere safe. If you forget your vault passphrase, clear browser site data, or lose your device without a backup or revocation code, you may be unable to sign in or remove the authenticator.**

> **WARNING: Storing TOTP tokens in a browser, approving QR sign-ins, and using unofficial endpoints increase your attack surface (a compromised device, malicious browser extension, phishing QR code, or compromised self-hosted server can take over your account). Prefer the official Steam mobile app if you can use it; this project is only for scenarios where you understand and accept the risk.**

### Features

- **Steam Guard 5-character codes**: 30-second time step, algorithm identical to upstream SDA
- **Local encrypted vault**: vault v3 encrypts data with a random 256-bit DEK; the DEK is wrapped with AES-256-GCM under a KEK derived from the passphrase (PBKDF2-SHA256, 600,000 iterations), optionally under a second KEK derived from a Passkey PRF output (HKDF-SHA256), and optionally under a third KEK derived from a recovery key (HKDF-SHA256). The data ciphertext is bound to the vault ID and revision `rev` via AES-GCM AAD (anti-tamper / anti-rollback). Everything is stored only in browser `localStorage`; legacy v1/v2 vaults migrate automatically on the first passphrase unlock; **the server stores no account data**
- **Passkey unlock**: open the Settings menu (gear icon) in the top bar after unlocking to set up a Passkey, then unlock next time with Face ID / fingerprint / device lock; the passphrase always remains as a fallback (requires an HTTPS domain; the PRF extension needs iOS 18+ and recent Chrome / Edge / Firefox)
- **Recovery key (optional)**: tick the option when creating the vault to also generate a recovery key (`SVA-RECOVERY-1-…`, shown once with a QR code and copy button); it can also be generated, regenerated, or removed later from the Settings menu. If you forget your password, reset it from the unlock screen by typing or scanning the recovery key QR code; resetting rotates the DEK, generates a new recovery key, and drops any old Passkey (re-enroll it after unlocking)
- **Offline encrypted backup**: from the Settings menu, "导出加密备份" exports a vault file; exporting requires re-entering the vault password and re-encrypts the file with a **separate backup passphrase** (at least 8 characters, must differ from the vault password). Restore from the unlock screen or the first-run setup screen: the file header is strictly validated and decrypted with the backup passphrase; before import, vault IDs and revisions are compared to warn about older/different vaults, the current vault is snapshotted automatically (undoable from the unlock screen), and after importing you must still enter that vault's password to unlock
- **Generic TOTP tokens**: in addition to Steam Guard 5-character codes, standard TOTP is supported (6-8 digits, configurable period and SHA1 / SHA256 / SHA512; defaults 30 seconds / 6 digits / SHA1) and can be mixed with Steam tokens
- **Multi-account import**: "+ 添加账号" opens a secondary menu with **QR input** (camera scan or QR image upload, supporting Steam and generic TOTP `otpauth://` QR codes as well as maFile JSON; image upload lives right in the scanner dialog), **manual TOTP entry** (enter a key manually: Steam Base64 `shared_secret` or generic TOTP Base32 secret with 6-8 digits, period and algorithm, defaulting to generic TOTP), and **from maFile** (pick `.maFile` / `lock.json` / `.zip` files or paste maFile JSON; a zip may contain `.maFile` files, `manifest.json` and `lock.json`; plain zips are extracted automatically, encrypted zips using ZipCrypto or AES-256 prompt for the archive password; `lock.json` supports recovery key `SDA-RECOVERY-1-…`, two-factor static password, legacy unlock password or original maFile passphrase, with camera scan or QR image upload for the recovery-key QR code; encrypted maFiles are detected automatically and decrypted in one batch after entering the password once — select `manifest.json` from the same folder alongside them)
- **Account cards**: edit notes, reorder with up/down buttons, one-tap hide username (the note is shown enlarged in place of the username while hidden), one-tap copy code; deleting an account asks for confirmation; TOTP accounts show a `TOTP` tag
- **Trade confirmations**: shown in a modal, list pending confirmations and accept/decline; expired `AccessToken` is refreshed automatically with `RefreshToken` and written back to the vault
- **Steam QR sign-in**: Steam accounts with a valid Session show a scan icon next to the code; scan the desktop Steam login QR code (`https://s.team/q/...`, via camera or image upload) to load the request info, then review IP, location, platform, device name, login history and risk warnings in a modal and approve or deny. Requires a maFile with `shared_secret`, `SteamID` and a valid Session
- **Build time & reset**: the unlock screen shows the loaded build's update time so you can tell whether the PWA has updated; "忘记密码？重置保险库" (forgot password? reset vault) shows a warning and only enables confirmation after a 10-second countdown (wipes the local vault so you can re-import)
- **Steam time sync & header status**: syncs via the backend first, falls back to local time; a refresh button sits between the title and "+ Add Account" to re-sync time, and a second header row shows the live system time (HH:mm:ss) plus a "Calibrated / Not calibrated" status
- **Multi-language UI**: 简体中文, English, 日本語 and 한국어 are supported; the setup-password and unlock screens provide a language dropdown with a "Language / 语言 / 言語 / 언어" label, the choice is saved locally and reused next time, and first launch auto-detects the browser language. Core/JS error messages are translated as well (this README is maintained in Chinese and English only)
- **PWA**: installable to home screen, offline-cached static assets, auto-updates after a new release

### Tech Stack & Layout

- .NET 10 (Blazor WebAssembly + ASP.NET Core Minimal API); WebCrypto handles encryption/decryption in the browser

```
SteamAuth.Core/              Shared library: TOTP, maFile parsing, SDA encryption/decryption, confirmation hashing, confirmation client, relay client, time sync
SteamMobileAuth.Web/         Blazor WASM PWA (single-page UI in Pages/Home.razor, WebCrypto in wwwroot/js/vault.js, QR generation for recovery keys in wwwroot/js/qrgen.js, QR scanning in wwwroot/js/qrscan.js + jsQR.js, styles in wwwroot/css/app.css)
SteamMobileAuth.Server/      Minimal API: serves the PWA + POST /api/relay (allow-listed Steam forwarding) + GET /api/health
tutorial/                    Single-file HTML tutorials (SSH key login, cloud deployment, DuckDNS + Caddy)
docs/DEPLOY_TUTORIAL.md      Sanitized deployment & operations guide
```

### Quick Start (Local)

Requirements: .NET 10 SDK (builds on Windows / Linux / macOS).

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
- If the server cannot reach Steam directly, set the `PROXY_URL` environment variable (e.g. `PROXY_URL=http://host:port`) before starting it to route backend requests through an HTTP proxy (not needed if you use a VPN at the network level)
- Prefer shipping one archive instead of copying many small files: zip `out-linux-fd` locally (e.g. Windows built-in `tar.exe -a -cf out-linux-fd.zip -C out-linux-fd .`), `scp` the single zip to the server `/tmp`, then on the server extract it to a new directory, stop the service, swap in the new directory, start it, and verify `/api/health`; on success remove the old directory and temp zip, on failure stop early and keep the old directory for rollback (requires `unzip` on the server). See [docs/DEPLOY_TUTORIAL.md](docs/DEPLOY_TUTORIAL.md) or the deployment tutorial for full commands

### Usage Overview

1. On first launch, set a vault passphrase (at least 6 characters); it is recommended to tick "同时生成恢复密钥" (also generate a recovery key) and store the recovery key offline (shown once with a QR code; keep it separate from your password and backups). Without a recovery key, a forgotten passphrase cannot be recovered. Once unlocked, you can enable or remove Passkey unlock, generate/regenerate/remove the recovery key, and export/restore offline encrypted backups from the Settings menu (gear icon) in the top bar (for local testing use `http://localhost:5203` rather than `127.0.0.1` — WebAuthn rejects IP addresses). The setup and unlock screens let you switch the UI language (中文 / English / 日本語 / 한국어). The unlock screen shows the loaded build's last update time so you can check whether the PWA has updated; if you forgot the passphrase, tap "用恢复密钥重置密码" (reset with recovery key, if enabled) or "忘记密码？重置保险库" (reset vault), read the warning, and confirm after the 10-second countdown.
2. After unlocking, a refresh button between the title and "+ Add Account" re-syncs time with Steam; the second header row shows the live system time and a "Calibrated / Not calibrated" status.
3. Tap "+ 添加账号" in the top-right to open a secondary menu:
   - **扫码输入** (QR input): opens the scanner dialog directly (camera scan, or "上传二维码图片" to upload a QR image); supports Steam and generic TOTP `otpauth://` QR codes and maFile JSON
   - **手动输入 TOTP** (manual entry): defaults to "通用 TOTP（6-8 位）" with digits (6/7/8), period (default 30 seconds) and algorithm (SHA1/SHA256/SHA512); switch the type dropdown to "Steam 令牌（5 位，Base64 shared_secret）" if needed
   - **来自 maFile**: pick `.maFile` / `lock.json` / `.zip` files (multi-select supported; a zip may contain `.maFile` files plus `manifest.json` and `lock.json`; ZipCrypto and AES-256 encrypted zips are supported and prompt for the archive password; for encrypted maFiles also select `manifest.json` from the same folder), or paste `.maFile` contents; when an SDA desktop `lock.json` is present, enter the recovery key (`SDA-RECOVERY-1-…`) plus the static password (if password protection is enabled) or the legacy unlock password, or use "摄像头扫码" / "上传二维码图片" to read the recovery-key QR code
4. On each account card:
   - Eye icon: hide/show username (while hidden, the note is shown enlarged if present)
   - Copy icon: copy the code (without spaces) to the clipboard
   - Scan icon (Steam accounts with a Session only): scan the desktop Steam login QR code or upload a QR image, review IP / location / platform / device name / login history and warnings, then approve or deny the login
   - Note / Trade confirmations (shown in a modal) / Delete (with confirmation), and the up/down arrows at the bottom-right to reorder; TOTP accounts show a `TOTP` tag and count down using their own period
5. A different browser, cleared site data, or a different domain = a new origin: the vault is empty and accounts must be imported again.

### Known Limitations

- No "scan QR / new authenticator enrollment" flow: keep using SDA's "Login again" to refresh the Session, export the maFile, and import it here
- Steam QR sign-in only covers the "phone approves desktop login" direction; the account needs a maFile containing `SharedSecret`, `SteamID` and a valid Session (accounts added via manual key do not show the scan icon), and requests go through this app's backend relay to Steam
- If `RefreshToken` expires or is revoked (logged out of all devices, password changed), log in again in SDA and export a fresh maFile
- Exporting encrypted maFiles is not supported yet
- Recovery keys and offline backups are never synced to the cloud automatically; if no recovery key is set and you forget the passphrase, the only option is still to reset the vault and re-import accounts — keep the recovery key, backup files, and original maFile / revocation codes safe
- Passkey unlock relies on the WebAuthn PRF extension: iOS 18+ and recent Chrome / Edge / Firefox are required; PRF output of a synced passkey matches only within the same ecosystem (e.g. iCloud Keychain across iPhone / Mac, Google Password Manager across Android / Chrome), so use the passphrase on devices from another ecosystem; the passphrase always works
- The server persists nothing; `/api/relay` only forwards allow-listed endpoints: `steamcommunity.com/mobileconf/*`, plus `GenerateAccessTokenForApp`, `QueryTime`, `GetAuthSessionInfo` and `UpdateAuthSessionWithMobileConfirmation` on `api.steampowered.com`

### Security Notes & Risk Assessment

For personal use, the overall risk is manageable (low to moderate): QR decoding and encryption/decryption happen locally in the browser, and the server stores no account data and does not log request bodies by default. Still, be aware of the following risks:

1. **Scanning a phishing QR code and approving it (most important)**
   - A Steam login QR code only represents a login request. Anyone can generate a genuine `s.team` QR code from their own computer's Steam login page (pretending to be support, a friend, an event, etc.) and send it to you. This app can only verify that the domain is `s.team`; it cannot tell who initiated the request. Once approved, the other computer gets a persistent login session for your account.
   - Rule: only scan the QR code shown on your own computer's Steam login page. Never scan QR codes sent to you via chat, email, websites, or screenshots.
2. **Device or vault access, weak passphrase**
   - Once unlocked, anyone holding the device can copy codes, approve logins, and view trade confirmations.
   - Even with Passkey enabled, the password-derived KEK still wraps the same DEK, so a weak password can be brute-forced offline. Use a strong, unique passphrase and enable the system lock screen; tap "锁定" (Lock) when done, and never leave the unlocked page on a shared device. Likewise, if an exported backup file or the recovery key leaks, whoever holds it can attempt the backup passphrase offline or decrypt directly (the recovery key is 256-bit random and cannot be brute-forced). Keep the backup file, backup passphrase, recovery key, and vault passphrase separate — do not put them in the same cloud folder or chat log.
3. **Leftover plaintext maFiles**
   - A plaintext `.maFile` contains `shared_secret`, `identity_secret`, and a long-lived `RefreshToken`; anyone with the file can generate codes and obtain new AccessTokens. After testing/exporting, delete it or move it to encrypted storage — do not leave it in Downloads, cloud storage, chat logs, or screenshots.
4. **Public server, relay, and deployment**
   - When the app is deployed publicly, each vault lives only in its own browser's local storage; the server holds no account data. Still, keep the HTTPS certificate valid, use SSH key-only login, expose only necessary ports (e.g. 22/443), keep the OS and runtime updated, and avoid debug logging that records request bodies. If the server-side `PROXY_URL` proxy is configured, make sure it is trustworthy; do not use public or unknown proxies.
   - **QR sign-in passes through your deployed server**: loading login request info (`GetAuthSessionInfo`), approving/denying the login (`UpdateAuthSessionWithMobileConfirmation`), and time sync all go through the same-origin `POST /api/relay` to Steam. A QR sign-in request carries the account's `access_token` (URL query parameter) and the confirmation signature in transit; the server only forwards them in memory, does not write them to disk, and does not log request bodies, but the server administrator or a compromised server can see them while the request is in flight. Treat your own server as trusted infrastructure; browsers cannot call Steam directly (CORS and network restrictions), so avoiding the server entirely means hosting in an environment you fully control.
   - `/api/relay` only forwards an allow-list of Steam endpoints and rate-limits per client IP (60 requests/minute). The server does not authenticate callers, but these endpoints require your own tokens, so the exposure is limited.
   - **ZIP whole-package deployment**: the uploaded zip contains only public assemblies and static frontend assets — no vault or account data. It is extracted to a new directory, the service is stopped and swapped over, and the old directory and `/tmp` zip are removed only after the health check passes; on failure the script stops early and keeps the old directory for rollback. The service is briefly unavailable during deployment; on a multi-user host, mind the permissions of the temporary zip in `/tmp` and confirm it has been cleaned up afterward.
5. **Unofficial API stability and account risk controls**
   - QR sign-in and trade confirmations use the same non-public mobile endpoints as the Steam app (similar to SDA), not a documented public API: Steam may change the protocol and break the feature. Normal personal usage is close to the official app's traffic, so the chance of triggering risk controls is very low, but no 100% guarantee is possible. Do not script bulk approvals, polling, or high-frequency calls.
6. **Data loss**
   - The vault lives only in the current browser's `localStorage`; clearing site data, switching browsers/domains, or resetting the vault loses the local account list, and there is no server-side backup. Keep your original maFiles / SDA backups (preferably encrypted and offline). If `RefreshToken` expires or is revoked, log in again in SDA, export the maFile, and re-import it.
7. **Other details**
   - The confirmation dialog does not expire on its own, but a Steam login request expires within a few minutes; approving an expired request returns an error, so just scan again.
   - "Not calibrated" in the header means the Steam time offset could not be fetched and local system time is being used for codes; a drifting local clock can cause codes to be rejected — tap the refresh button to retry or check the network/system clock.
   - Multi-language settings only affect UI and error-message display; they do not change encryption, vault, or relay behavior. Newly added strings that have not been translated yet fall back to the original text or key, so review key wording after upgrading.
   - Avoid operating the app in multiple tabs at once; vault saves may overwrite each other.
   - Do not use untrusted browser extensions or shared computers; bookmark the correct domain and watch out for look-alike phishing domains.
   - If you suspect you approved a login by mistake: immediately change your Steam password and choose "Sign out of all devices", review recent login history, and regenerate your authenticator if needed.

**Daily checklist**

- Only scan the Steam login QR code on your own computer; never scan QR codes sent by others.
- Before approving, check the account name, IP / location, platform, and login history in the dialog; be extra cautious with "location mismatch", "unusually frequent", or "never logged in from this IP before" warnings, and tap "拒绝登录" (Deny) if unsure.
- Keep your phone locked and tap "锁定" (Lock) when done; keep a strong passphrase + Passkey.
- Delete plaintext maFiles used for testing, and store important backups encrypted and offline.
- For the server, HTTPS, SSH key login, and regular updates are enough; personal light usage needs no extra ops.

### Companion Tutorials

- [docs/DEPLOY_TUTORIAL.md](docs/DEPLOY_TUTORIAL.md) — cloud deployment, SSH hardening, DuckDNS + Caddy guide
- `tutorial/ssh-key-login-tutorial.html` — disable SSH password login, enable key-based login
- `tutorial/steam-mobile-auth-deploy-tutorial.html` — SteamMobileAuth + Caddy cloud deployment
- `tutorial/duckdns-caddy-tutorial.html` — DuckDNS + Caddy automatic Let's Encrypt

### License

[MIT License](LICENSE) © 2026 SteamMobileAuth contributors

This is an unofficial project and is not affiliated with Valve / Steam; Steam is a trademark of Valve Corporation.