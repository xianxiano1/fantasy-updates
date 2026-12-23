# fantasy-drive-oauth

一个自包含、无状态的 Cloudflare Worker：为任意来源的浏览器游戏（SillyTavern 本机 / 局域网 / 自定义域名等）提供可选的 Google Drive 备份授权代理。

它只负责三件事：

1. 发起 Google OAuth 2.0 Authorization Code 流程，并校验回调。
2. 把长期 refresh token 加密封装为不透明的 bearer 链接能力（`fdsk1....`）交还给游戏。
3. 凭该链接换取短时 `accessToken`，或按游戏请求在 Google 侧撤销授权。

> **当前状态**：本仓库这份源码已部署为 `https://fantasy-drive-oauth.fantasy-xianxiano1.workers.dev`，正式游戏内置该来源；中文主页 `/` 与 `/privacy` 公开可访问。Google OAuth 应用已发布到正式版并完成一次真实的授权、令牌刷新与 Drive 文件往返；真实验证证据在游戏发布交接包内。OAuth 应用未通过 Google 验证，可能有约 100 名用户上限，Google 仍可因撤销、不活跃或政策变更使授权失效。下方的浏览器自动化测试仍全部 mock Google，结果见证据文件，不能替代真实验收。

## 它不保存什么

- 不使用 KV、Durable Objects、D1、R2 或任何其他存储绑定。
- 不在服务端保存 OAuth state、授权码、access token、refresh token、链接、用户资料或游戏备份。
- 不写访问日志，不把 Google 响应体、token 或密钥放入响应页面或 `console`。
- 不读写玩家 Drive 中的备份文件；备份文件的读写由游戏拿到 `accessToken` 后直接调用 Google Drive API 完成。
- 不维护可单独吊销链接的服务器名单，也没有内置限流。

Worker 只在处理请求的内存中短暂接触授权码与 token；refresh token 最终只存在于加密后的链接密文里，由游戏端自行保管。Google、Cloudflare 平台自身的数据处理不在本 Worker 控制范围内。

**安全边界**：持有链接即持有该 Google 账号在 `drive.file` 范围内的备份能力，直到撤销授权或轮换 `SESSION_SECRET`。请把链接当作密码保存在游戏侧，不要显示在界面、写入日志或分享。CORS 的 Origin 白名单只约束浏览器读取响应，不构成用户身份认证；真正的凭证是 bearer 链接。

## 文件

```text
cloud-sync-worker/
├── src/worker.mjs          # Worker 实现（仅 Web API，无运行时依赖）
├── test/worker.test.mjs    # node:test 测试，mock 所有 Google 请求
├── package.json            # type: module；test/dev/deploy 脚本
├── wrangler.jsonc          # Worker 名称、入口、兼容日期、内置公开 OAuth Client ID（不是 secret）
├── .gitignore              # 忽略 node_modules、.wrangler、.dev.vars*
└── README.md
```

没有 `node_modules` 依赖，不需要 `npm install`；`npx wrangler` 仅在需要部署或本地模拟时按需使用。

## 一、Google Cloud 配置

以下菜单名称以当前 Google Cloud 控制台为准，Google 的界面和审核政策会变化。

1. 在 [Google Cloud Console](https://console.cloud.google.com/) 创建（或选用）自己的项目。
2. 启用 **Google Drive API**：`APIs & Services` → `Library` → 搜索 `Google Drive API` → `Enable`。
3. 配置 OAuth 同意屏幕（Google Auth Platform / OAuth consent screen）：
   - User type 选择 **External**（面向公众的游戏；仅 Workspace 内部使用时可按需选 Internal）。
   - 填写应用名称、支持邮箱、开发者联系信息。
   - Scopes 只添加本流程需要的三个：
     - `openid`
     - `email`
     - `https://www.googleapis.com/auth/drive.file`
   - `drive.file` 只允许访问此应用创建或玩家通过 Google 选择器明确授权的文件，不是整个 Drive 的读写权限。
   - 测试阶段按控制台要求添加测试用户。
4. 处理**发布状态（Publishing status）**：
   - **Testing**：外部应用在测试状态下，Google 当前通常会限制 refresh token 约 **7 天**后失效，届时 `/v1/token` 会返回 `401 reauth`，玩家需重新连接。具体期限以当前控制台和 Google 官方文档为准。
   - **In production**：面向公众长期使用通常要发布到生产状态，并按控制台要求完成品牌/隐私/验证流程；`drive.file` 需要哪些验证、是否需等待审核，以当前控制台的提示为准。不要在公开上线后仍停留在 Testing 状态。
5. 创建 OAuth 客户端：
   - 在 `Google Auth Platform` → `Clients`（或 `APIs & Services` → `Credentials`）创建 **OAuth client ID**，应用类型选 **Web application**。
   - 在 **Authorized redirect URIs** 添加（替换成你的最终 Worker 来源）：
     ```text
     https://<你的 Worker 域名>/auth/callback
     ```
     协议、域名、端口、路径必须与 Worker 完全一致；例如 workers.dev 地址就是 `https://fantasy-drive-oauth.<你的子域>.workers.dev/auth/callback`。
   - 本流程由 Worker 重定向完成，不使用 Google JS SDK，因此不需要把游戏来源登记成 Authorized JavaScript origins。
   - 不需要把游戏的 `return_origin` 登记到 Google；它只作为被签名的回调目标来源保存在 state 中。
   - 保存生成的 **Client ID** 和 **Client secret**。Client secret 只能进 Cloudflare secret，不要写入仓库。

## 二、Cloudflare 部署步骤

需要自己的 Cloudflare 账号。默认 `workers_dev: true`，部署后使用 `https://<worker-name>.<你的子域>.workers.dev`；如果使用自定义域名，请先在 Cloudflare 给该 Worker 绑定 Custom Domain / Route（本仓库未预置域名或 routes 配置），并让 Google 的 redirect URI 使用该最终 HTTPS 来源。Worker 的 `redirect_uri` 始终由收到请求的 URL 来源自动推导。

在 `cloud-sync-worker/` 目录下操作：

```powershell
# 1. 登录（首次使用 Wrangler 时）
npx wrangler login

# 2. 先部署一次以获得 Worker URL；此时 GOOGLE_CLIENT_ID 为空，/health 可用，OAuth 会安全返回 503
npx wrangler deploy
```

拿到 Worker URL 后，完成上面「一、Google Cloud 配置」中的重定向 URI 和 OAuth 客户端，然后回到本项目：

```powershell
# 3. 编辑 wrangler.jsonc，把 vars.GOOGLE_CLIENT_ID 改成真实 Client ID（不是 secret，不要提交 Client secret）

# 4. 生成高强度随机会话密钥（仅用于粘贴到 Cloudflare，不要写进文件或提交）
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"

# 5. 写入两个 secret，并按提示粘贴对应值
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put SESSION_SECRET

# 6. 带上真实配置再次部署
npx wrangler deploy
```

说明：

- `wrangler.jsonc` 里的 `name` 默认是 `fantasy-drive-oauth`，可改成自己的唯一名称；改名会改变 workers.dev 地址，记得同步更新 Google redirect URI。仓库当前内置的是已部署实例的公开 OAuth Client ID；复用到你自己的项目时请换成自己的 Client ID 并更新游戏端 Worker 来源。
- 只需要 `GOOGLE_CLIENT_ID`（普通 var）、`GOOGLE_CLIENT_SECRET` 和 `SESSION_SECRET`（两个 secret）。**不要**在 `wrangler.jsonc` 或任何被跟踪文件里写 secret。
- `SESSION_SECRET` 必须是独立生成的高熵随机值，不要复用其他服务或 Google Client secret。轮换它会让所有已发出的链接和进行中的 state 立即失效，玩家需要重新授权；替换 `GOOGLE_CLIENT_SECRET` 同理需要同步更新 Cloudflare secret（并在 Google 侧替换）。
- `.dev.vars` 仅用于本地 `npx wrangler dev`，已被 `.gitignore` 忽略，绝不要提交。
- 首次部署只写空 Client ID 是正常的；完成 Google 配置并写入 Client ID、secrets 后再部署一次即可启用 OAuth。

部署后检查：

```powershell
curl.exe -s https://<你的 Worker 域名>/health
# 期望：{"ok":true,"service":"fantasy-drive-oauth","version":1}
```

然后从游戏页面实际点一次「连接 Google Drive」，观察弹窗与 `postMessage`；这一步属于真实环境联调，本仓库未替你执行。

### 可选的环境变量

| 名称 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `GOOGLE_CLIENT_ID` | 普通变量 | 是 | Google OAuth Web Client ID；初始为空字符串。 |
| `GOOGLE_CLIENT_SECRET` | Secret | 是 | Google OAuth Web Client secret。 |
| `SESSION_SECRET` | Secret | 是 | 独立的高熵随机值；用于派生 state HMAC 密钥和链接 AES-GCM 密钥。 |
| `GOOGLE_AUTH_URL` | 测试覆盖 | 否 | 默认 `https://accounts.google.com/o/oauth2/v2/auth`。 |
| `GOOGLE_TOKEN_URL` | 测试覆盖 | 否 | 默认 `https://oauth2.googleapis.com/token`。 |
| `GOOGLE_REVOKE_URL` | 测试覆盖 | 否 | 默认 `https://oauth2.googleapis.com/revoke`。 |
| `GOOGLE_ABOUT_URL` | 测试覆盖 | 否 | 默认 `https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)`。 |

前三个任一缺失（或空白），OAuth/API 路由会安全返回 503，不会回显配置值；`/health` 仍可访问。四个覆盖 URL 仅用于本地测试/隔离测试环境，**生产环境不要设置**；覆盖值必须是合法 `http(s)` URL，否则同样按配置缺失返回 503。

## 三、本地测试

```powershell
cd cloud-sync-worker
node --test test/worker.test.mjs
# 或者
npm test
# 若 Windows PowerShell 因执行策略拦截 npm.ps1，使用：
npm.cmd test
```

实测结果（Node v24.22.3）：**27 项全部通过**。测试把 `globalThis.fetch` 替换为 mock，只拦截 Google token/about/revoke 调用，不访问真实网络、不使用真实凭证。覆盖：

- `/health`、缺少配置的安全 503、来源与 nonce 校验、HTTPS `__Host-` / HTTP 回退 Cookie；
- 回调成功：换码表单、about、严格 CSP、`postMessage` 数据结构、链接不透明且可用 `SESSION_SECRET` 解密、Cookie 清除；
- Google 取消授权、其他 OAuth 错误、换码失败、about 失败、缺少 `refresh_token`；
- state/Cookie 缺失、篡改、CSRF 不匹配、过期（600 秒 TTL）、首次回调清除 Cookie 后的重放拒绝；
- `/v1/token` 与 `/v1/disconnect` 的表单字段、CORS、方法守卫、401/502 语义；
- 上游 5xx / 网络异常 / 坏响应、Google 响应体、Client secret、refresh/access token 不进入错误响应或 `console`；
- 四个可选端点覆盖变量确实生效。

测试仅证明本地 mock 逻辑。真实线上授权与 Drive 往返记录见游戏交接包 `evidence/cloud-sync-live-drive.json`；它使用合成存档，不代表真实 SillyTavern 宿主或实体手机验收。

## 四、接口契约

所有 API JSON 响应带 `Content-Type: application/json; charset=utf-8`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`。HTML 回调页带 `text/html; charset=utf-8`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer` 和 nonce CSP。CORS 只对 `/v1/token`、`/v1/disconnect` 生效。

### `GET /health`

`200`：

```json
{"ok":true,"service":"fantasy-drive-oauth","version":1}
```

无需配置。非 GET 返回 `405`。

### `GET /auth/start?return_origin=<origin>&nonce=<nonce>`

- `return_origin`：必须正好是游戏的 `location.origin`（规范来源）。规则：
  - 任意合法主机名的 `https://` 来源；
  - `http://` 仅允许 `localhost`、`*.localhost`、`127.0.0.0/8`、`[::1]`、`10.0.0.0/8`、`192.168.0.0/16`、`172.16.0.0/12`；
  - 不允许路径、查询、片段、用户名密码、尾斜杠或非规范默认端口。
- `nonce`：16–128 位，仅 `[A-Za-z0-9_-]`。
- 成功：`302` 重定向到 Google 授权页，带 `client_id`、`redirect_uri=<Worker 来源>/auth/callback`、`response_type=code`、`scope=openid email https://www.googleapis.com/auth/drive.file`、`access_type=offline`、`prompt=consent select_account`、`include_granted_scopes=true`、`state`。
- Cookie：HTTPS 用 `__Host-fds_oauth_state`，本地明文 HTTP Worker 回退为 `fds_oauth_state`；`HttpOnly; SameSite=Lax; Path=/; Max-Age=600`，HTTPS 加 `Secure`，值为随机 CSRF secret。没有 Domain 属性。回调时会清除该 Cookie。
- 失败：配置缺失 `503 {"error":"not_configured",...}`；来源非法 `400 {"error":"invalid_origin",...}`；nonce 非法 `400 {"error":"invalid_nonce",...}`。均不设置 Cookie。

### `GET /auth/callback`

由 Google 重定向回 Worker 来源。先校验 state 签名、10 分钟有效期、来源、Cookie 中的 CSRF secret 对应哈希；任何一项失败都返回 `400` 通用中文错误页，页内 `payload` 为 `null`，**不会**向 `window.opener` 发消息。回调响应（包括失败）都会用 `Max-Age=0` 清除 state Cookie。

Google 授权成功且换取 `access_token`、`refresh_token` 成功后，读取 about 的 `user.displayName` / `user.emailAddress`（about 非 2xx、网络异常、字段缺失时降级为空字符串，不阻塞连接），生成加密链接并返回 `200` 页面。页面 CSP 为随机 nonce 的脚本与样式、`default-src 'none'`，脚本把如下对象发给已签名的 `returnOrigin`，随后提供「关闭窗口」按钮（成功时约 1.2 秒后自动尝试关闭）：

```js
// 成功，targetOrigin 为 state 中签名的 return_origin
{
  type: "fantasy-drive-auth",
  version: 1,
  nonce,                 // 发起 start 时的 nonce
  ok: true,
  link: "fdsk1.<iv>.<ciphertext>",
  account: { email: "...", displayName: "..." } // about 失败时均为 ""
}

// 失败（仅当 state 与 CSRF Cookie 已通过校验时发送）
{
  type: "fantasy-drive-auth",
  version: 1,
  nonce,
  ok: false,
  code: "access_denied", // 见下表
  message: "中文固定提示"
}
```

没有 `window.opener` 时不会打印链接，只提示关闭窗口回到游戏重连；需要启用页面脚本来回传结果。页面源码的脚本常量里必然含有链接数据，但页面上不会把它显示为文本。

回调页状态码与错误码：

| 场景 | HTTP | `code`（写入错误消息/页面） | 是否向 opener 发送 |
| --- | --- | --- | --- |
| 成功 | 200 | — | 是，`ok:true` |
| Google `error=access_denied` | 400 | `access_denied` | 是，前提是 state/CSRF 有效 |
| 其他 Google `error` | 400 | `oauth_error` | 同上 |
| 缺少 `code` | 400 | `invalid_request` | 同上 |
| 换码网络/非 2xx/坏 JSON | 502 | `exchange_failed` | 同上 |
| 换码成功但缺 `refresh_token` | 502 | `no_refresh_token` | 同上 |
| state 无效/签名不符/来源非法 | 400 | `state_invalid` | 否，只显示安全错误页 |
| state 过期 | 400 | `state_expired` | 否，只显示安全错误页 |
| Cookie 缺失或 CSRF 不匹配 | 400 | `csrf_mismatch` | 否，只显示安全错误页 |
| Worker 配置缺失 | 503 | `not_configured` | 否，只显示安全错误页 |

Google 返回的 `error_description`、响应体、token、Client secret 等不会进入页面。`message` 始终是 Worker 内置的固定中文提示；游戏应以 `code` 为准，并为未知 code 提供兜底。

### `POST /v1/token`

请求头：`Authorization: Bearer fdsk1...`；不需要 Cookie，也没有 `Access-Control-Allow-Credentials`。

- 成功 `200`：
  ```json
  {"accessToken":"...","expiresIn":3599,"tokenType":"Bearer","scope":"..."}
  ```
  `expiresIn` 为 Google 返回的秒数（数字）；`tokenType` 固定为 `Bearer`；`scope` 为 Google 返回的 scope 字符串（缺失时为空字符串）。
- 缺少/格式错误的 Authorization：`401 {"error":"unauthorized","message":"缺少或无效的访问凭证。"}`。
- 链接格式错、密文被篡改、`SESSION_SECRET` 已轮换、Google 返回 `invalid_grant`：`401 {"error":"reauth","message":"Google 授权已失效，请重新连接。"}`。
- 网络错误、Google 5xx、其他上游错误、缺少/非法 `access_token` 或 `expires_in`：`502 {"error":"upstream","message":"Google 服务暂时不可用，请稍后重试。"}`。
- 配置缺失：`503 {"error":"not_configured",...}`。非 POST/OPTIONS：`405`，`Allow: POST, OPTIONS`。

### `POST /v1/disconnect`

请求头：`Authorization: Bearer fdsk1...`。Worker 解密链接后向 Google revoke 端点发送 `token=<refresh_token>`（`application/x-www-form-urlencoded`）。

- 已撤销或 Google 返回 `400 invalid_token` / `invalid_grant`（视为已失效）：`200 {"ok":true}`。
- 缺少/坏 Bearer：`401`（同上）。链接无效/被篡改/轮换：`401 reauth`。
- 撤销上游网络错误、5xx 或其他未确认的失败：`502 {"error":"upstream",...}`。**此时不能假定已撤销**，游戏应提示用户稍后重试或到 Google 账号授权页手动移除应用访问。
- 非 POST/OPTIONS：`405`。

### CORS 与 OPTIONS

- `OPTIONS /v1/token`、`OPTIONS /v1/disconnect`：`204`，无响应体（即使 Origin 非法也返回 204，但不会带 ACAO）。
- 当请求的 `Origin` 通过同一来源校验（任意合法 HTTPS，或本机/私网 HTTP / `*.localhost`）时：
  - `Access-Control-Allow-Origin: <原样回显的 Origin>`；
  - `Vary: Origin`；
  - `Access-Control-Allow-Methods: POST, OPTIONS`；
  - `Access-Control-Allow-Headers: Authorization, Content-Type`；
  - `Access-Control-Max-Age: 600`；
  - 从不设置 `Access-Control-Allow-Credentials`。
- Origin 缺失、`null`、非法或为未允许的明文 HTTP 公网来源时不返回 ACAO，也不回显该 Origin；服务端无 Origin 的请求仍可处理（浏览器会用 CORS 阻止页面读取）。

## 五、游戏端接入要点

1. 在用户点击事件中直接 `window.open`，避免弹窗被拦截。`WORKER_URL` 是 Worker 来源（无尾斜杠），`nonce` 每次连接新生成，例如 `crypto.randomUUID().replace(/-/g, '')`（32 位十六进制，符合 16–128 位 URL 安全字符）。
2. 在 `message` 监听中同时校验 `event.origin === WORKER_URL`、`event.source === popup`、`data.type === 'fantasy-drive-auth'`、`data.version === 1`、`data.nonce === 本次 nonce`，成功后再接收 `data.link`。不要监听 `*` 发送凭证，也不要把链接广播给其他窗口。
3. 把 `link` 按敏感数据保存在游戏侧（如 localStorage 或自己的加密存档）。后续请求只需 `Authorization: Bearer <link>`；401 `reauth` 时清除/标记旧链接并让用户重新连接；502 可保留链接并提示稍后重试。
4. 拿到 `accessToken` 后，游戏直接调用 Google Drive API 在 `drive.file` 范围内创建/读写自己的备份文件；Worker 不提供文件接口。
5. 取消弹窗或连接失败时，以 `code` 和固定 `message` 展示中文提示，并允许再次点击连接。若旧 state/Cookie 已过期或无效，页面只显示错误，不会向 opener 发送消息；游戏应设置自己的超时或弹窗关闭检测来结束等待。

最小示例（仅展示协议，不含错误处理细节）：

```js
const WORKER_URL = "https://fantasy-drive-oauth.example.workers.dev";
const nonce = crypto.randomUUID().replace(/-/g, "");
const url = new URL("/auth/start", WORKER_URL);
url.searchParams.set("return_origin", location.origin);
url.searchParams.set("nonce", nonce);
const popup = window.open(url, "fantasy-drive-oauth", "popup=yes,width=520,height=680");

function onMessage(event) {
  if (event.origin !== WORKER_URL || event.source !== popup) return;
  const data = event.data;
  if (!data || data.type !== "fantasy-drive-auth" || data.version !== 1 || data.nonce !== nonce) return;
  window.removeEventListener("message", onMessage);
  if (!data.ok) {
    console.warn("Google Drive 连接未完成", data.code, data.message);
    return;
  }
  // data.link 是长期 bearer 能力：仅保存在游戏侧，不要输出到日志或界面。
  saveDriveLinkSecurely(data.link);
  console.info("已连接 Google Drive：", data.account.displayName || data.account.email || "Google 账号");
}
window.addEventListener("message", onMessage);

// 用链接换短时令牌
async function fetchDriveAccessToken(link) {
  const response = await fetch(`${WORKER_URL}/v1/token`, {
    method: "POST",
    headers: { Authorization: `Bearer ${link}` },
  });
  const body = await response.json();
  if (!response.ok) throw Object.assign(new Error(body.message || "Google Drive 暂不可用"), { body });
  return body; // { accessToken, expiresIn, tokenType, scope }
}
```

## 六、设计说明与安全细节

- **无状态 state**：`base64url(JSON payload) + "." + base64url(HMAC-SHA256(base64url payload))`。payload 字段：`v:1, origin, nonce, csrfHash, exp, n`；TTL 600 秒，`exp` 为严格失效边界；`n` 为 16 字节随机数。签名密钥为 `SHA-256("fantasy-drive-oauth:state-hmac:v1" + NUL + SESSION_SECRET)`。服务端不保存 state。
- **CSRF Cookie**：随机 32 字节作为值；state 只保存 `HMAC-SHA256(signingKey, "fantasy-drive-oauth:csrf:v1" + NUL + cookieValue)`。比较使用不提前退出的逐字符异或比较。回调后以 `Max-Age=0` 清 Cookie；在正常弹窗流程里，重放同一回调会因缺少 Cookie 被拒绝。由于没有服务端缓存，若有人同时窃取了 state URL 与 Cookie（且发生在 10 分钟内），Worker 本身不记录「已使用」；Google 的授权码是一次性的，第一次换码后再次换码会被 Google 拒绝，无法再生成第二个链接。
- **链接密封**：`fdsk1.<base64url(iv)>.<base64url(ciphertext||tag)>`。AES-256-GCM，随机 12 字节 IV，128 位 tag，AAD 为 `fantasy-drive-oauth:link-aad:v1`；加密密钥为 `SHA-256("fantasy-drive-oauth:link-aes-gcm:v1" + NUL + SESSION_SECRET)`。明文 JSON：`{v:1,rt,email,displayName,iat}`。链接不设置内部过期时间，属于长期能力；篡改、换密钥、轮换 `SESSION_SECRET` 都会解密失败并返回 `401 reauth`。`SESSION_SECRET` 轮换也会让所有进行中的 state 失效。
- **不回显敏感信息**：Google token/about/revoke 响应正文不会被转发；错误响应和页面只使用固定中文文案及固定错误码。Worker 代码没有任何 `console` 调用；测试验证错误路径下 `console.*` 为空且响应不含测试密钥/token。回调页对可见文本做 HTML 转义，嵌入脚本的 JSON 额外转义 `<`、`>`、`&`、U+2028、U+2029，避免闭合标签/脚本注入。
- **页面安全头**：`Content-Security-Policy: default-src 'none'; script-src 'nonce-…'; style-src 'nonce-…'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`；不设置 COOP，以免切断弹窗的 `window.opener`；`Referrer-Policy: no-referrer`；`X-Content-Type-Options: nosniff`。
- **Worker 运行时**：`src/worker.mjs` 仅使用 `fetch`、`Request`、`Response`、`Headers`、`URL`、`TextEncoder`/`TextDecoder`、`crypto.subtle`、`crypto.getRandomValues`、`atob`/`btoa` 等 Web API；不导入任何 Node 内置模块，不使用 `eval`，不依赖 `nodejs_compat`。

## 七、限制与上线前检查

- **已部署实例的适用边界**：当前实例面向公众游戏开放，已完成一次真实 OAuth 与 Drive 往返，但不保证长期在线、无限额度或无限玩家。Google OAuth 应用未通过敏感权限验证，可能有用户数上限；Cloudflare 费用/限额、Google Drive 配额与授权撤销按账号及平台政策。自行部署请使用自己的账号与凭据。
- **Google 发布与令牌寿命**：Testing 状态约 7 天 refresh token 失效；正式公开可能需要发布、品牌/验证步骤，具体以控制台当前要求为准。OAuth 本身不收费；备份占用玩家自己的 Google Drive 存储配额。Cloudflare 的费用/额度按你当前套餐及最新政策为准；本项目不创建付费资源，也不对价格作保证。
- **无服务端吊销名单和限流**：仅 Google 侧撤销或轮换 `SESSION_SECRET` 能让全部链接失效；若公开给大量玩家使用，建议在 Cloudflare 层加限流/WAF 并监控异常调用。
- **链接由游戏侧保管**：游戏来源页面被 XSS 或链接被日志/截图泄露会导致能力泄露；请只通过 HTTPS 提供游戏（本机/局域网 HTTP 仅开发方便），不要记录链接、nonce 明文或 access token。
- **`drive.file` 不是完整 Drive 权限**：只能操作用户通过 Google 选择器/应用创建的备份文件；如需让用户选择其他备份位置，需在游戏端按 Google 的 Picker/授权方式处理，不在本 Worker 范围内。
- **about 失败不阻塞**：账号信息可能为空字符串；游戏应允许只显示「Google 账号」或邮箱。
- **并发与状态**：无服务端状态存储；多设备同时连接会各自得到不同链接，撤销其中一个不会撤销其他链接，需在游戏端逐个撤销或轮换密钥。回调失败后需要从游戏重新发起连接。
- **同一浏览器一次只完成一个授权弹窗**：CSRF Cookie 名固定，新发起的 `/auth/start` 会覆盖旧的 CSRF Cookie，旧弹窗的回调随后会以 `csrf_mismatch` 失败；关闭旧弹窗并在游戏里重新连接即可。不同浏览器或设备不共享 Cookie，互不影响。
- **兼容日期**：`wrangler.jsonc` 的 `compatibility_date` 为 `2026-12-20`。若你的 Wrangler 版本提示不支持的日期，按 Wrangler 提示调整到其支持的近期日期即可（实现只依赖稳定的 Web API）。

## 八、常见问题

- **启动授权返回 503**：检查 `GOOGLE_CLIENT_ID` 是否写入 `wrangler.jsonc` 并重新部署，`GOOGLE_CLIENT_SECRET` 与 `SESSION_SECRET` 是否通过 `wrangler secret put` 写入；可选 URL 是否误填了非法值。
- **Google 报 `redirect_uri_mismatch`**：Google OAuth 客户端里的 Authorized redirect URI 必须与 `<Worker 来源>/auth/callback` 逐字符一致（包括自定义域、端口，且不能是游戏页面的回调地址）。
- **玩家约 7 天后需要重新连接**：通常是 OAuth 应用仍处于 Testing 状态；发布到生产状态并按控制台完成配置，或让玩家重连。
- **/v1/token 或 /v1/disconnect 返回 `401 reauth`**：链接被改动、`SESSION_SECRET` 轮换、Google 侧授权被撤销或 refresh token 过期；请在游戏中重新连接生成新链接。
- **请求被浏览器 CORS 拦截**：确认游戏页面加载来源是规范 `location.origin`，且满足 HTTPS 或本机/私网 HTTP 规则；不要用 `Origin: null`（如 `file://` 页面）。服务端未批准的来源不会得到 ACAO。
- **玩家需要完全断开**：先调用 `/v1/disconnect` 并确认 `200 {ok:true}`；若返回 502，提示稍后重试，或让玩家到 Google 账号的第三方应用访问权限页移除该应用。