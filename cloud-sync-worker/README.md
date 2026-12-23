# 异界幻想云同步 Worker（自有多云盘 + 房主共享 UID 云盘）

线上地址：`https://fantasy-drive-oauth.fantasy-xianxiano1.workers.dev`，当前版本 `0651f016-6391-4b64-82ca-79d5fa0c5a62`。`src/worker.mjs` 负责 OAuth 中转、公开说明页与加密凭据封装；`src/central.mjs` 负责 `/v1/cloud/*` 房主共享盘与 `/v1/webdav/*` 代理。D1 绑定 `fantasy-drive-shared`，部署配置在 `wrangler.jsonc`，不含任何 secret。

## 玩家可用模式

- **玩家自有 Google Drive**：沿用 exp26。浏览器授权 `drive.file`，短期令牌由 Worker 换取，密文直接存到玩家自己的 Drive；Worker 不保存自有模式密文。
- **房主共享 Google Drive**：普通玩家以顺序数字 UID 和自定义/自动生成的 KEY 登录，不用授权 Google。注册只接受 KEY/昵称偏好，UID 由服务端分配，客户端无自选 UID 字段；UID 从 1 顺序递增，不能注册为 0。
- **UID 0 房主统一登录**：与普通账号用同一个数字 UID 表单登录。服务端每次受保护请求重新校验独立高熵凭证的 SHA-256，并将公开身份与内部存储映射固定为 UID 0 / `owner`。没有独立房主登录入口或隐藏接口；普通 KEY 无法登录 UID 0。房主不占普通 UID 与软件配额。
- **坚果云 / 通用 WebDAV**：前端先经 `/v1/webdav/connect` 让 Worker 用账号与应用密码向上游做 PROPFIND 验证，成功后签发 `fdw1.` 加密连接凭据；应用密码不以明文存本机，也不存 D1。之后每个 PROPFIND/GET/PUT/MKCOL/DELETE 经 `/v1/webdav/op`，Worker 解密凭据后只访问验证过的云盘地址与规范化路径。坚果云固定 `https://dav.jianguoyun.com/dav/`，通用模式要求公网 HTTPS、不含账号/查询串；测试专用本机地址仅由测试环境开关开放。

## 密钥与元数据

- 普通 UID KEY：D1 每账号随机盐，PBKDF2-HMAC-SHA256 派生，三次 100000 轮串联适配 Workers 单次上限；只存哈希。原 KEY 仅注册响应返回一次；API 与日志不回显原 KEY 或应用密码。
- 快照口令由玩家自管，浏览器以 PBKDF2-SHA256 310000 轮 / AES-256-GCM 在本机加解密。服务端不解密存档正文。Google 共享盘用 8 MiB 分块、单份最高 768 MiB；WebDAV 经 Worker 的内联封装最高 32 MiB（加密 JSON 信封，写前检查）；两者每份存档保留最新三份。
- 房主 Google refresh token 由 `SESSION_SECRET` 加密封装，线上密文已通过绑定保存。WebDAV 连接凭据使用独立域密钥与 AAD `fantasy-drive-oauth:webdav-credential:v1`，篡改或换密钥后无效。`OWNER_TOKEN_HASH`、`GOOGLE_CLIENT_SECRET`、`SESSION_SECRET` 仅在 Cloudflare secret，不进仓、不进前端或证据。
- D1 保存配额、游玩时长账本、昵称映射、文件索引、分块上传会话与加密设置（如存在）；写接口按已认证 UID 归属操作。房主可直接在自家 Drive 管理物理文件。公开昵称接口只返回昵称、UID 与认领时间。

## 验证状态（2026-12-23）

- `node --test test/*.test.mjs`：46/46 通过。Google Drive、D1 绑定和坚果云上游用隔离 mock；含 UID 0 统一登录、普通注册顺号、哈希验证与限流、跨 UID 拒绝、WebDAV 连接加密域、错误密码、SSRF/协议/路径/方法拒绝、32 MiB 上限、PROPFIND/GET/PUT/MKCOL/DELETE、CORS 与旧 Google 同步状态兼容。日志见交接包 `worker-tests.txt`。
- 当前 Worker 已部署，真实生产配置的房主绑定沿用 exp27 授权；没有重新 OAuth、重置房主凭证或改写房主绑定。真实前端验收与清理记录见交接包。
- **没有用真实坚果云账号做线上端到端验收**：本环境没有用户的应用密码。前端到 Worker 的请求协议、加密信封和界面流程使用隔离模拟验证；真实上线前由玩家在“用户设置”中填写自己的坚果云账号与应用密码即可验证连接，失败会提示而不会保存错误凭据。
- 未验证真实 SillyTavern/实体手机、数百 MiB 长时上传或长期自动上传；隔离 Chromium 与 mock 不替代这些签收。

## 接口摘要（均 POST）

- 公开：`/v1/cloud/config`、`/v1/cloud/register`、`/v1/cloud/nicks`、`/v1/webdav/connect`、`/health`；`/auth/start`、`/auth/callback`、`/v1/token`、`/v1/disconnect` 保留自有模式。
- 共享认证：`Authorization: Bearer KEY` + `X-Fantasy-UID`（数字；UID 0 或旧 `owner` 等价）。路由含 `/v1/cloud/status`、`/playtime`、`/nickname`、`/nickname/release`、`/list`、`/download`、`/delete`、`/upload/start`、`/upload/chunk?...`、`/upload/abort`、旧 `/upload`、`/owner/activate`（仅真实房主身份）。
- WebDAV 数据操作认证：`Authorization: Bearer fdw1....`，请求体仅 `{method,path,depth?,data?}`；PROPFIND 限深度 0/1。地址由服务端验证过的凭据决定，调用方不能指定任意上游 URL。上游错误映射为安全短码，不回传账号、密码或上游正文。

## 维护

- 本机 Node 24+；部署用 `npx --yes wrangler deploy`，不要输出 secret 或把 `.dev.vars`、`.wrangler` 加入源码包。
- 发布白名单复制本目录的 `.gitignore`、`package.json`、`wrangler.jsonc`、`schema.sql`、`src/`、`test/`、本说明；不含缓存、真实 owner 链接、授权 helper、DPAPI、测试 KEY。
