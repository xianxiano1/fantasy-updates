# 异界幻想 8.2.2.9exp-28 交接记录

- 检查时间：2026-12-23T14:47:30.328Z。执行者：Vibe Coder（DeepSeek Harness）。
- 本版新增设置顶部“用户设置”与可见 UID/账号状态；UID 0 房主在普通数字 UID 登录框用原高熵凭证登录；注册自动顺序发 UID、支持自定义 KEY 与昵称；云存档入口位于“存档与数据”；新增坚果云/通用 WebDAV 的加密凭据代理。自有 Google Drive、共享盘隔离/配额/昵称与 VPN 提示保留。Worldbook、stable 与 exp27 已发布文件未改。

## 真实部署与验证

- Worker 已部署，线上最终版本 0651f016-6391-4b64-82ca-79d5fa0c5a62，ownerReady:true，沿用原房主 Google 加密绑定，没有重新 OAuth、重置凭证或改房主绑定。最终 frontend.json SHA-256 199d5189d099e425dfeffed2012a60b593acf602af010054faa5d7447812b214。
- 隔离前端对真实最终 HTML、真实 Worker/D1/房主 Google Drive 验收 30/30（exp28-real-frontend-drive.json）：自动分配 UID、自定义 KEY 只显示一次、自定义昵称写入公开映射；新文档凭本机连接恢复；口令加密合成存档经真实 Worker 上传到专属目录（密文 1335811 字节），再下载解密预览；另一有效 UID 不能列出/下载/删除，错误 KEY 401；界面删除真实 Drive 文件并释放额度。
- UID 0 房主用同一个普通 UID/KEY 表单和原凭证登录，真实返回 uid=0、role=owner、unlimited=true；独立列表不含测试玩家快照，普通测试 KEY 以 UID 0 请求被拒。报告不含房主凭证。
- 只用随机 KEY 的一次性临时账号、合成存档、临时昵称，不读用户正式存档。所有测试快照（含失败重试的孤立测试快照）经真实删除 API 清理；D1 测试账号、昵称、额度/时长/设备/会话、上传会话及序列已清理；最终检查见 exp28-live-cleanup.json。房主绑定及原有设置保留。

## 硬门槛与证据

- Worker exp28-worker-tests.txt：46/46，Google/D1/坚果云上游为隔离 mock，覆盖加密、协议、限额与隔离。
- 合成最终界面 exp28-settings-cloud-ui.json：45/45、0 页面错误；含旧自有 Google 连接升级不清空本机同步记录、切换账号清空、注册无 UID 输入、自定义 KEY/昵称、可见 UID、UID 0 同表登录、隔离和模拟坚果云客户端加解密上传下载删除。Worker 与坚果云均为脚本内模拟，相关 PNG 是夹具画面。
- A exp28-release-loader.json：最终 staged 冷启、去载荷热缓存、390×844 无溢出、0 页面错误。
- B updater-exp28.json：已发布 exp27 真实包自带更新器升级到最终 exp28，23/23，含下载校验、写回回读重开、篡改拒绝、其他正则未改。
- C self-updater-exp28-ui.json：最终 exp28 自带更新器通过界面升级到同代码仅换版本标记派生的完整 exp29 测试构建，23/23；测试构建不发布、不在归档内，哈希见 verification.json。
- clean-rebuild.json：ZIP解到全新临时目录，删除生成物后仅用归档内输入重建，九项逐字节一致。

## 未验证与边界

- 旧存档验证范围：本版未改存档格式、主线写档或读档迁移逻辑；A 用最终前端与隔离加载器验证冷/热启动进入游戏，合成界面回归验证旧版自有 Google 同步元数据同账号首次保存仍保留、切换账号才清空，真实环境只操作一次性合成快照，未拿正式玩家存档试验，也未另做跨版本旧档迁移签收。
- 未用真实坚果云账号做线上端到端验证：环境没有用户应用密码。表单、fdw1 加密凭据、固定坚果云上游、路径/SSRF/方法拒绝、32MiB 上限与模拟上传下载删除均通过自动回归；真实连接需玩家自行在“用户设置”填账号与应用密码。
- 未在真实 SillyTavern/TavernHelper 或实体手机签收；仅隔离 Chromium 与 390×844 模拟视口。未实测数百MB长时上传或长期自动上传。真实服务验收使用 1335811 字节合成密文以确保可重复；更多分块与边界由 Worker mock 回归覆盖。
- 自有 Google OAuth 应用为生产但未通过 Google 验证，可能有用户上限、撤销或不活跃过期；坚果云/通用 WebDAV 依赖其服务条款与凭据。共享模式国内需合规代理。
- 回滚：不改存档格式或世界书，可在设置退出/断开本机连接，不删云端。fdw1 是本版私有加密连接格式，旧版无法使用，回退 exp27 后应在旧版重新连接目标云盘。

## 归档

- source-v8.2.2.9exp-28.zip 包含有序源码/构建输入、公开 Worker 源码/测试/schema、五个验证脚本与打包脚本、脱敏证据及 clean-rebuild 结果；不含浏览器配置、.wrangler、凭据 helper、明文测试 KEY 或 exp29 派生构建。
- 重建：解压后先 node build-from-parts.cjs，再 python -X utf8 build_release.py（Node 24+、Python 3 标准库）。SHA256SUMS 校验本说明、verification.json、source ZIP。
