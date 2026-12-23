# 异界幻想 8.2.2.9exp-27 交接记录

- 检查时间：2026-12-23T13:41:09.809Z。执行者：Vibe Coder（DeepSeek Harness）。本版保留玩家自有 Google Drive，新增房主共享盘：普通玩家用 UID+KEY 登录、口令加密分块上传、每 UID 独立文件夹、游玩时长赚配额与昵称映射。Worldbook 与 stable 未改。

## 真实部署与验收

- Worker 已部署到 https://fantasy-drive-oauth.fantasy-xianxiano1.workers.dev ，最终版本 8c44e73d-46e0-4d62-8a9f-36e419ee2db8；配置 ownerReady:true。房主已完成真实 Google 授权并绑定；本包不含房主登录凭证、授权链接或 DPAPI。
- 重点修复：真实前端首次注册返回 500。Cloudflare 日志定位为 Workers WebCrypto PBKDF2 单次上限 100000 轮（源码原 210000）；改为 3 轮各 100000，移除临时诊断后重新部署，真实前端验收通过。
- 真实服务验收 25/25（evidence/exp27-real-frontend-drive.json）：最终本地前端、真实 Worker/D1/Google Drive；临时 UID 1 与 UID 2。前端注册出 UID1并自动认领临时昵称；原游玩时长受墙钟宽限约束，余额待核验；新文档自动恢复 UID+KEY；8 MiB 分块上传合成加密快照 12,669,147 字节（两次 chunk 返回 200、201，约33.2秒）；独立 list 显示真实 Drive 文件名为 异界幻想共享云存档 · 1 · 验收临时存档 · r1.fdrive；真实下载解密到游戏预览；另一有效 UID 列表为空，下载404，删除 deleted:false 后 A 仍保有快照；错误KEY 401；界面删除后文件/用量归零。
- 测试账号、临时昵称、会话、指标已从 D1 清理，UID序列重置；保留房主绑定与空的测试 UID 文件夹（可由首个真实 UID 复用）。报告不含测试KEY或口令。

## 硬门槛与证据

- 单元测试 worker-central-tests.txt：41/41，Google 与 D1 为 mock，不能代替线上。
- 合成前端 exp27-shared-ui.json：28项通过，真实最终HTML、mock Worker；用于补充UI状态。
- A：最终 staged frontend.json 冷启、去载荷热缓存、390x844 通过，0页面错误（exp27-release-loader.json + 三张截图）。
- B：已发布 exp26 真实前端自带的更新器升级到最终 staged exp27，23/23：发现、下载真实包、校验、写回、回读、重开；篡改拒绝，其他正则未改（updater-exp27.json）。
- C：最终 staged exp27 自带更新器通过真实渲染UI升级到由本次源码派生重建的完整 exp28 测试构建，23/23：写回、回读、重开成功，篡改不可安装。该测试包仅供隔离验收，不发布也不在交接源码包内（self-updater-exp27-ui.json）。
- clean-rebuild.json：把交接ZIP解到新临时目录，删除六项可重建生成物，只用归档内输入重建；九项产物逐字节一致。

## 边界与回滚

- 未在真实 SillyTavern/TavernHelper 宿主或实体手机验收；隔离Chromium与模拟正则宿主不能代替真实签收。房主用一次性隔离辅助页面授权，不等于游戏内房主按钮的真实 OAuth 弹窗已验收。
- 未使用真实玩家存档；全部为合成夹具。未实测数百MB耗时、24小时过期、长期并发或多轮配额稳定性。较早的33秒上传尝试超时后已清理，后续完整实跑通过。
- OAuth应用虽发布生产但未通过Google验证，可能有用户上限、撤销或不活跃过期。共享模式国内需可用VPN/代理；Drive/Cloudflare配额和费用依各自账号。
- 回滚可把频道指回 releases/v8.2.2.9exp-26 或使用更新器本地备份；不覆盖旧版或stable。已有exp27密文仍在房主Drive，不应擅删；回滚只停止新客户端调用共享接口。
