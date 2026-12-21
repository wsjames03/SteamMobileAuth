# SteamMobileAuth 部署与运维教程

> 本文基于项目实际部署经验整理并已脱敏。文中地址均为占位示例，请替换为你自己的值：
>
> | 占位符 | 含义 |
> |---|---|
> | `YOUR_SERVER_IP` | 云服务器公网 IPv4 |
> | `yourname.duckdns.org` | 你的 DuckDNS 子域名 |
> | `myserver` | 本机 `~/.ssh/config` 里给服务器起的 SSH 别名 |
> | `d:\Apps\SteamMobileAuth` | 本机项目目录（示例） |

本教程假设：Windows 本机开发构建，云服务器为 Debian 13 x64（Vultr、阿里云等任意 VPS 均可，Ubuntu 同理），使用 systemd 托管应用，Caddy 反向代理并自动签发 Let's Encrypt 证书，DuckDNS 提供免费域名。

---

## 1. 项目是什么

把 Steam Desktop Authenticator（SDA，WinForms 桌面令牌）的核心功能移植成 **跨平台 PWA（Blazor WebAssembly）+ 一个薄的转发后端**，让没有 Mac 的 Windows 机器也能在 iPhone / Android 上生成 Steam 令牌码并处理交易确认。

- 架构：浏览器（Blazor WASM，本地 WebCrypto 加密保险库）→ 同源 `/api/relay` → 后端白名单转发 Steam 接口
- 服务器**不保存任何账号数据**；所有密钥只以加密形式存在于浏览器 `localStorage`

## 2. 目录结构

```
SteamMobileAuth/
├─ SteamAuth.Core/              共享类库 (net10.0)
│  ├─ SteamTotp.cs              Steam 5 位码算法（HMAC-SHA1 + 动态截断 + base26 字母表 23456789BCDFGHJKMNPQRTVWXY）
│  ├─ MaFile.cs                 maFile 解析（含 Session）、manifest.json 解析、加密判断
│  ├─ FileEncryptor.cs          SDA 的 maFile 加解密（PBKDF2-SHA1 5万轮 + AES-256-CBC/PKCS7）
│  ├─ SteamConfirmations.cs     交易确认哈希、查询参数、列表解析、JWT exp 判断
│  ├─ SteamConfirmationClient.cs 拉确认列表 / 接受拒绝 / RefreshToken 自动换 AccessToken
│  ├─ Relay.cs                  调用同源 /api/relay 的客户端
│  └─ SteamTime.cs              Steam 服务器校时（先 relay 再直连，各 4 秒超时）
├─ SteamMobileAuth.Web/         Blazor WASM PWA (net10.0)
│  ├─ Pages/Home.razor          单页全部 UI
│  └─ wwwroot/
│     ├─ js/vault.js            WebCrypto：保险库 PBKDF2-SHA256(21万)+AES-256-GCM；decryptMaFile；copyText
│     ├─ css/app.css            自写样式
│     └─ index.html / manifest.webmanifest / service-worker*
├─ SteamMobileAuth.Server/      ASP.NET Core Minimal API (net10.0)
│  ├─ Program.cs                静态托管 PWA + POST /api/relay（白名单转发）+ GET /api/health
│  └─ wwwroot/                  由 Web 的 publish 输出拷入（发布时随服务端一起发布）
├─ tutorial/                    单文件 HTML 教程（可直接分享）
└─ docs/DEPLOY_TUTORIAL.md      本文
```

## 3. 本机构建与运行

### 3.1 环境

- Windows 11 + .NET SDK 8.0（`dotnet --version`）
- 手机访问需要 HTTPS（WebCrypto / Service Worker 要求安全上下文，localhost 除外）
- 浏览器里 `crypto.subtle ... undefined` 通常是用了 HTTP 或未信任的 HTTPS 证书

### 3.2 发布步骤（PowerShell）

```powershell
cd d:\Apps\SteamMobileAuth
dotnet publish SteamMobileAuth.Web -c Release -o publish
Remove-Item -Recurse -Force SteamMobileAuth.Server\wwwroot
mkdir SteamMobileAuth.Server\wwwroot
Copy-Item -Recurse publish\wwwroot\* SteamMobileAuth.Server\wwwroot\
dotnet publish SteamMobileAuth.Server -c Release -o ..\out-new
# Linux 服务器用：框架依赖发布（需服务器已装 ASP.NET Core Runtime 8，约 16MB）
dotnet publish SteamMobileAuth.Server -c Release -r linux-x64 --self-contained false -o ..\out-linux-fd
# 可选：自包含发布（约 112MB，不需要服务器装运行时）
dotnet publish SteamMobileAuth.Server -c Release -r linux-x64 --self-contained true -o ..\out-linux
```

### 3.3 本机运行

```powershell
$env:URLS="http://127.0.0.1:5203"
.\out-new\SteamMobileAuth.Server.exe
```

- 服务器端直连 Steam 不通时，启动前设环境变量 `PROXY_URL=http://主机:端口` 走 HTTP 代理；代理只在服务端配置，页面不再提供代理输入框（客户端自行挂 VPN 即可）
- 开发调试：`dotnet run --project SteamMobileAuth.Web`（只有前端，`/api/relay` 不可用）

## 4. 云服务器部署（Debian 13 示例）

### 4.1 基础安全：SSH 密钥登录

详见 `tutorial/ssh-key-login-tutorial.html`。要点：

```powershell
# 本机生成密钥（已有时跳过）
ssh-keygen -t ed25519 -C "your-pc"

# 把公钥加到服务器
ssh root@YOUR_SERVER_IP "mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '你的公钥整行' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
```

确认密钥能登录后，再关闭密码登录（`/etc/ssh/sshd_config.d/` 下新建 `50-cloud-init.conf`）：

```
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
PubkeyAuthentication yes
```

```bash
systemctl reload ssh
```

> 保留 VPS 控制台作为被锁后的最后手段。本机 `~/.ssh/config` 可加别名：

```
Host myserver
    HostName YOUR_SERVER_IP
    User root
    IdentityFile ~/.ssh/id_ed25519
```

防火墙（ufw）只放行 SSH、80、443：

```bash
apt-get update && apt-get install -y ufw
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw enable
```

### 4.2 安装 ASP.NET Core Runtime 10

应用为框架依赖发布时需要它（服务器已有 `dotnet` 可跳过）：

```bash
wget https://packages.microsoft.com/config/debian/13/packages-microsoft-prod.deb -O /tmp/msprod.deb
dpkg -i /tmp/msprod.deb
apt-get update
apt-get install -y aspnetcore-runtime-10.0
dotnet --list-runtimes
# 应看到 Microsoft.AspNetCore.App 10.0.x 与 Microsoft.NETCore.App 10.0.x
```

### 4.3 上传应用并配置 systemd

```powershell
# 本机 PowerShell：上传（目标目录首次部署先建好）
ssh myserver "mkdir -p /opt/steammobileauth"
scp -r d:\Apps\SteamMobileAuth\..\out-linux-fd\* myserver:/opt/steammobileauth/
```

服务器上创建 `/etc/systemd/system/steammobileauth.service`：

```ini
[Unit]
Description=SteamMobileAuth Server
After=network.target

[Service]
WorkingDirectory=/opt/steammobileauth
ExecStart=/opt/steammobileauth/SteamMobileAuth.Server
Environment=URLS=http://127.0.0.1:5203
Restart=always
User=www-data

[Install]
WantedBy=multi-user.target
```

权限与启动：

```bash
chmod 755 /opt/steammobileauth
chmod +x /opt/steammobileauth/SteamMobileAuth.Server
chmod -R a+rX /opt/steammobileauth
systemctl daemon-reload
systemctl enable --now steammobileauth
systemctl status steammobileauth
curl -s http://127.0.0.1:5203/api/health   # {"ok":true}
```

- 不设 `PROXY_URL`；服务器端直连 Steam 不通时，在 systemd unit 里加 `Environment=PROXY_URL=http://主机:端口`
- 更新部署（推荐整包 zip，避免 scp 逐个拷贝大量小文件）：

```powershell
# 本机 PowerShell：打包成单个 zip（Windows 11 自带 tar.exe，zip 条目使用 / 分隔，Linux unzip 兼容）
Remove-Item -Force d:\Apps\out-linux-fd.zip -ErrorAction SilentlyContinue
tar.exe -a -cf d:\Apps\out-linux-fd.zip -C d:\Apps\out-linux-fd .

# 上传到服务器临时目录
scp d:\Apps\out-linux-fd.zip myserver:/tmp/steammobileauth.zip

# 服务器解压到新目录 → 停服务 → 替换旧目录（不存在则跳过）→ 启动 → 健康检查 → 清理旧目录和 zip
ssh myserver "set -e; rm -rf /opt/steammobileauth.new; mkdir -p /opt/steammobileauth.new; unzip -q -o /tmp/steammobileauth.zip -d /opt/steammobileauth.new; chmod 755 /opt/steammobileauth.new; chmod +x /opt/steammobileauth.new/SteamMobileAuth.Server; chmod -R a+rX /opt/steammobileauth.new; systemctl stop steammobileauth 2>/dev/null || true; rm -rf /opt/steammobileauth.old; if [ -d /opt/steammobileauth ]; then mv /opt/steammobileauth /opt/steammobileauth.old; fi; mv /opt/steammobileauth.new /opt/steammobileauth; systemctl start steammobileauth; sleep 2; curl -fsS http://127.0.0.1:5203/api/health; systemctl is-active steammobileauth; rm -rf /opt/steammobileauth.old; rm -f /tmp/steammobileauth.zip"
```

健康检查失败时脚本会提前中止并保留 `/opt/steammobileauth.old` 和临时 zip；回滚命令：

```powershell
ssh myserver "systemctl stop steammobileauth; rm -rf /opt/steammobileauth; mv /opt/steammobileauth.old /opt/steammobileauth; systemctl start steammobileauth; sleep 2; curl -s http://127.0.0.1:5203/api/health"
ssh myserver "rm -f /tmp/steammobileauth.zip"
```

- 首次部署或没有 `unzip` 时先 `apt-get install -y unzip`

### 4.4 DuckDNS 域名

详见 `tutorial/duckdns-caddy-tutorial.html`。在 DuckDNS 网站创建子域名（如 `yourname.duckdns.org`），把 A 记录指向 `YOUR_SERVER_IP`（有 IPv6 可同时配 AAAA）。也可用 `curl "https://www.duckdns.org/update?domains=yourname&token=你的TOKEN&ip=YOUR_SERVER_IP"` 更新。

### 4.5 Caddy 自动 HTTPS

```bash
apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list
apt-get update && apt-get install -y caddy
```

`/etc/caddy/Caddyfile`：

```
https://yourname.duckdns.org {
    reverse_proxy 127.0.0.1:5203
}
```

```bash
caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy
journalctl -u caddy -n 50 --no-pager
```

- Caddy 监听 `:80`（ACME + 308 跳转 https）和 `:443`，admin API 在 `127.0.0.1:2019`
- 证书自动签发、自动续期；访问 `https://yourname.duckdns.org/api/health` 返回 `{"ok":true}` 即成功
- 本机自签时代用的 `caddy trust` 根证书与 `tls internal` 已不再需要

### 4.6 日常运维命令

```bash
systemctl status steammobileauth caddy
journalctl -u steammobileauth -n 50 --no-pager
journalctl -u caddy -n 50 --no-pager
systemctl restart steammobileauth
caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy
```

小磁盘防日志写满（可选）：`/etc/logrotate.d/` 为自定义日志加 daily/rotate 3/size 50M/compress，`/etc/systemd/journald.conf.d/size.conf` 加 `[Journal]` + `SystemMaxUse=200M` 后 `systemctl restart systemd-journald`。

## 5. 使用说明与功能状态

### 已完成

1. **Steam 5 位码生成**：30 秒步长，与原版 SDA `GenerateSteamGuardCodeForTime` 交叉比对 2000 组 0 差异
2. **导入**：粘贴 maFile JSON / 手填 `shared_secret` + 账号名；文件选择支持多选 `.maFile` 或 `.zip`（最多 100 个），zip 内可包含 `.maFile` 与 `manifest.json`，普通 zip 自动解压、加密 zip（ZipCrypto / AES-256）弹窗输入压缩包密码后解压；加密 maFile 自动识别并弹窗，支持多个加密 maFile 共用一个 `manifest.json`、输一次密码批量解密；`InputFile` 不设 `accept`（iOS Safari 会把未知扩展名 `.maFile` 置灰），改为按文件名/内容识别（zip 按魔数 `PK` 识别）
3. **本地加密保险库**：v3 格式用随机 256 位 DEK 加密数据，DEK 分别由「密码 → PBKDF2-SHA256(600000 次)」、可选「Passkey PRF → HKDF-SHA256」和可选「恢复密钥 → HKDF-SHA256」派生的 KEK 用 AES-256-GCM 包裹；密文通过 AAD 绑定 vaultId 与修订号 `rev`（防篡改/防回滚），`localStorage` key 仍为 `steamVault.v1`，另用 `steamVault.meta` 记录最高修订号、`steamVault.v1.prev` 保存导入前快照；旧 v1/v2 保险库首次密码解锁（或 v2 经 Passkey 解锁后导出备份时输入密码）自动迁移；数据按 origin 隔离，换域名/端口/协议 = 新 origin 需重新导入
4. **恢复密钥与离线加密备份（可选）**：创建保险库时可勾选同时生成恢复密钥（`SVA-RECOVERY-1-…`，仅展示一次，附二维码/复制）；解锁后可在顶部「设置」菜单（齿轮图标）生成/重新生成/移除。忘记密码时可在解锁页输入或扫描恢复密钥二维码重置密码（轮换 DEK、生成新恢复密钥、清除旧 Passkey）。「导出加密备份」需再次输入保险库密码并用独立备份口令（≥8 位、不能与保险库密码相同）重新加密；导入时严格校验文件头并比较 vaultId/rev 提示旧备份或不同保险库，自动保留导入前快照可撤销，导入后仍需输入该保险库密码解锁
5. **备注 / 排序 / 隐藏用户名 / 复制验证码**：备注可编辑；上下箭头排序保存进保险库；眼睛按钮隐藏用户名（有备注则放大显示在用户名位置，否则显示 `••••••`）；验证码一键复制
6. **交易确认**：列确认项、接受/拒绝；AccessToken 过期自动用 RefreshToken 换新并回写保险库
7. **校时**：经 `/api/relay` 调 `ITwoFactorService/QueryTime`，失败回退本机时间
8. **代理与限流**：代理只在服务端通过 `PROXY_URL` 环境变量配置（不设=直连，忽略系统代理）；页面无代理输入框。`/api/relay` 按客户端 IP 限流 60 次/分钟（经 `X-Forwarded-For` 识别真实 IP，Caddy 回环代理默认可信），超限返回 429
9. **Service Worker 更新**：install 缓存后 `skipWaiting()`，activate 清理旧缓存后 `clients.claim()`；新版发布后刷新一两次/重开 PWA 生效（首次从旧 SW 升级可 Ctrl+Shift+R 或注销 SW）

### 未做 / 已知限制

- **SDA Session 机制**：不是定时刷新，而是每次请求前检查 JWT `exp`。`AccessToken` 短效（~24h，以 exp 为准），过期用 `RefreshToken` 调 `GenerateAccessTokenForApp` 自动换新并回写保险库；`RefreshToken` 长效（数月~一年），过期或被吊销（登出所有设备/改密码）后只能回 SDA「Login again」刷新 session 再导出 maFile 导入
- 不做新令牌绑定流程
- 浏览器 WASM 没有 `Aes.Create()`，网页内 maFile 解密走 `vault.js` 的 `steamVault.decryptMaFile`（WebCrypto PBKDF2-SHA1+AES-CBC，与 C# 版一致）
- 导出加密 maFile 未实现（仅导入解密）

## 6. 技术参考

- `maFile` 明文字段：`shared_secret`、`account_name`、`identity_secret`、`device_id`、`Session{SteamID, AccessToken, RefreshToken, SessionID}`
- `manifest.json` 加密条目字段：`filename`、`encryption_salt`、`encryption_iv`、`steamid`（顶层 `entries`）
- 确认接口（`steamcommunity.com`，浏览器 CORS 拦截，必须经 `/api/relay`）：
  - `GET /mobileconf/getlist?p=&a=&k=&t=&m=react&tag=conf`
  - `GET /mobileconf/ajaxop?op=allow|cancel&...&cid=&ck=`
  - Cookie：`steamLoginSecure=<steamid>%7C%7C<AccessToken>; sessionid=<32hex>; mobileClient=android; mobileClientVersion=777777 3.6.1`；UA：`okhttp/3.12.12`
- Token 刷新：`POST https://api.steampowered.com/IAuthenticationService/GenerateAccessTokenForApp/v1/`，form：`refresh_token=...&steamid=...`
- `/api/relay` 请求体：`url/method/body/contentType/headers`（不再接受 `proxy` 字段，多余字段被忽略）。白名单（`Server/Program.cs` 的 `IsAllowed`）：`steamcommunity.com/mobileconf/*`、`api.steampowered.com/IAuthenticationService/GenerateAccessTokenForApp/*`、`api.steampowered.com/ITwoFactorService/QueryTime/*`；转发头白名单：`User-Agent`、`Cookie`、`Accept`、`Content-Type`；按 IP 限流 60 次/分钟；连接失败返回通用 502 文案，细节只写服务端日志（仅 host+path，不含查询串 token）
- 静态文件：`UseStaticFiles` 开 `ServeUnknownFileTypes` 并补 `.dat/.blat/.webmanifest` MIME（否则 Blazor 的 `icudt_CJK.dat` 404 起不来）
- `WebRootPath` 必须通过 `WebApplication.CreateBuilder(new WebApplicationOptions { Args = args, WebRootPath = ... })` 传入（builder 创建后 `UseWebRoot` 会抛 `NotSupportedException`）；按 exe 所在目录 `wwwroot` 解析，回退当前目录
- 服务端 HTTP 客户端：`SocketsHttpHandler { AllowAutoRedirect=false, UseCookies=false, AutomaticDecompression=All, ConnectTimeout=20s }`，超时 40s；有代理（`PROXY_URL`）用 `WebProxy`，无代理设 `UseProxy=false`；全局单例 `steamHttp`（不再按请求创建客户端）

## 7. 安全建议

- 不要把服务器密码、DuckDNS token、SSH 私钥、`maFile` 或保险库密码提交到 git 或写进文档；本项目已用 `.gitignore` 排除本地交接文档与 Caddy 配置
- SSH 只允许密钥登录；云服务商控制台保留紧急登录手段
- 域名解析变更后 DuckDNS token 可在其页面重新生成；曾暴露过的旧密码应及时更换
- 小磁盘定期关注磁盘占用与日志大小