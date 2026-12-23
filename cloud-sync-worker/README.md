# 异界幻想云同步 Worker（自有多盘 OAuth + 房主共享 UID 云盘）

线上地址：`https://fantasy-drive-oauth.fantasy-xianxiano1.workers.dev`。本目录的 `src/worker.mjs` 是 OAuth 中转与公开说明页；`src/central.mjs` 是 `/v1/cloud/*` 共享盘接口；`schema.sql` 记录 D1 表结构。部署配置在 `wrangler.jsonc`（D1 `fantasy-drive-shared`，不包含任何 secret）。

## 两种模式

- **玩家自有 Google Drive**：沿用 exp26。玩家浏览器授权 `drive.file`，令 Worker 换取短期令牌，密文由浏览器直接存到玩家自己的 Drive；Worker 不保存自有模式密文。
- **房主共享 Google Drive**：普通玩家注册获得顺序 UID，用 UID + 自设/自动生成的 KEY 登录。Worker 每次受保护请求都重新验证 KEY。普通玩家不接触 Google 令牌。房主使用独立高熵凭证，只能通过 `POST /v1/cloud/owner/activate` 绑定自己的加密 refresh 链接；房主不占普通 UID 或配额。
- 房主的 Drive 由服务端维护 `异界幻想` 根文件夹，下面每个 UID 恰好一个以数字命名的子文件夹（如 `1`、`2`）；房主自己是 `房主专属`。归档保留最新三份，删除只匹配当前认证身份的 `player_id`；其他 UID 对内部快照编号只会得到 not-found。

## 密钥与元数据

- 普通 UID KEY：D1 每账号随机盐，PBKDF2-HMAC-SHA256 派生的盐哈希；单次 WebCrypto 调用 100000 轮，串联 3 轮共 300000 轮以适配 Workers 每调用上限。D1 不保存可回用的登录 KEY，原 KEY 仅注册响应返回一次，不能找回或回显。
- 快照口令由玩家自管，浏览器本地用 PBKDF2-SHA256/AES-256-GCM 加密后再上传。服务端不解密快照、不保存口令，也不持久保存完整密文；分块只在内存中转发。
- 房主 Google refresh token 由 OAuth 链接密文保存，经 Worker 的 `SESSION_SECRET` 加密封装；`OWNER_TOKEN_HASH` 与 `GOOGLE_CLIENT_SECRET`、`SESSION_SECRET` 仅存在 Cloudflare secret。不要输出、提交或把真实 owner 凭证放入任何文档/前端。
- D1 还保存配额/已用字节、游戏时长账本、昵称→UID（公开接口只返回昵称/UID/认领时间）、文件索引、上传会话（分块可重试、24 小时过期，完成幂等重放）。房主可在 Drive 网页直接看到/删除自有物理文件。

## 验证状态（2026-12-23）

- `node --test test/worker.test.mjs test/central.test.mjs`：41/41 通过（Google 使用 mock，覆盖双模式、UID+KEY、哈希/限流、配额墙钟、文件夹布局、分块/幂等/取消/过期、跨 UID 读取/下载/删除隔离、昵称与公开页）。日志见交付证据 `worker-central-tests.txt`。
- 线上 Worker 已部署，真实房主已完成 Google 授权并绑定；线上配置 `ownerReady:true`。初版上线曾因 Workers WebCrypto 单次 PBKDF2 最多 100000 轮导致注册 500；已改为三轮串联、重新部署并用真实浏览器验收，不再保留临时诊断日志。
- 真实最终前端验收 25/25：注册并自动认领临时昵称、新文档自动恢复 UID+KEY 登录、加密上传 12,669,147 字节（POST /upload/chunk 返回 200 后 201 共两块）、真实 Drive 下载并解密预览、真实 `/nicks`、跨 UID 下载/删除拒绝、界面删除后快照消失且用量归零。证据 `exp27-real-frontend-drive.json`。验收只用一个临时合成存档与两个一次性测试账号；测试 Drive 文件与 D1 测试行已清理，保留房主绑定与空的 UID 文件夹。
- 未验证：真实 SillyTavern 宿主、实体手机、Owner 在游戏内自行操作、超大数百 MB 存档的耗时、长期自动上传。不要把 mock 单元测试或隔离 Chromium 当作这些签收。

## 接口摘要（共享盘，均 POST）

- 公开：`/v1/cloud/config`、`/v1/cloud/register`、`/v1/cloud/nicks`、`/health`；`/auth/start`、`/auth/callback`、`/v1/token`、`/v1/disconnect` 保留自有模式。
- 认证（`Authorization: Bearer KEY` + `X-Fantasy-UID: 数字或 owner`）：`/v1/cloud/status`、`/playtime`、`/nickname`、`/nickname/release`、`/list`、`/download`、`/delete`、`/upload/start`、`/upload/chunk?...`、`/upload/abort`、旧版 `/upload`。上传错误/缺少归属时不会释放或操作其他 UID 的记录。
- `/upload/start`、`/upload/chunk` 返回成功状态、完成标记与下一分块约定与客户端一致；旧接口上限 32 MiB，分块新接口最大 768 MiB。旧内联接口保留兼容但新客户端使用分块。

## 维护与重建

- 源码只依赖 Workers Web API；本机 Node 测试需要 Node 24+。Wrangler 用 `npx --yes wrangler deploy`，secret 用 `wrangler secret put`，不要写进仓库。
- 发布包会以白名单复制本目录公开源码/测试/说明/schema；不包含 `.wrangler`、真实 owner 链接、任何 DPAPI 文件、授权 helper 或测试账号 KEY。
