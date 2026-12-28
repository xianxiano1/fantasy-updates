# 异界幻想 8.2.2.9exp-33 交接记录

- 检查时间：2026-12-28T03:55:20.593Z。执行者：Vibe Coder（Antigravity）。
- 本版自已发布的 `8.2.2.9exp-32` 重制技能阶位与人物等级视觉呈现：彻底移除发光圆角胶囊，把全 8 档等级段与 0–10 阶（可调至 20 阶）+ 额外无限自定义阶位特效直接做在列表条本体上，遵循「原来没有就没有，原来有就用原来的」原则，消除人物社交行窄屏挤占折行。世界书、`channels/stable.json`、线上 Worker 与 `8.2.2.9exp-32` 已发布文件均未改动。

## 硬门槛与证据

- **A (`exp33-release-loader.json`)**：针对最终 `releases/v8.2.2.9exp-33/frontend.json`（SHA-256 `be56d2c41dfeb21e5d97513833e58ec3a1c0e2831c4e0c4ac6fc3a8dd86a5e3f`），冷启动、去载荷热启动、390×844 移动端均通过，`v830ModuleGuard`、`v832WorldRules`、`v832RenderBadges` 行特效接口就绪，页面错误 0。
- **B (`updater-exp33.json`)**：从已发布的 `8.2.2.9exp-32` 真实前端包自带更新器出发，完成对最终 `exp-33` 的发现、下载、校验、安装写回、篡改拒绝、回读重启与已是最新验证，**23/23 通过**，其他正则未改动。
- **C (`self-updater-exp33-ui.json`)**：启动最终 `exp-33` 前端包，通过真实界面操作自带更新器完成对同代码派生的完整 `8.2.2.9exp-34` 测试构建（不发布、不入归档）的发现、下载、校验、安装写回、篡改拒绝、回读重启与已是最新验证，**23/23 通过**。
- **`clean-rebuild.json`**：将 `source-v8.2.2.9exp-33.zip` 解压到全新临时目录，删除 6 个生成产物后仅用归档内源码重建，9 项产物逐字节一致，临时目录已清理。
- **视觉与全量回归**：新增 `exp33-row-tier-visuals.cjs` 与 390×844 对比截图（`exp33-preview-skills.png`、`exp33-preview-social-nearby.png`、`exp33-preview-social-followed.png`），连同 `exp-32` / `exp-30` / 历史 P1/P2 共 32 套回归通过。

## 未验证与边界

- **真实酒馆与实体手机未验证**：本版未在真实 SillyTavern / TavernHelper 宿主或实体手机签收，隔离 Chromium 与 390×844 模拟视口不能代替真实宿主签收；发布者已明确知情并授权按隔离回归通过后推送。
- **旧存档与云端边界**：本版仅调整视觉呈现与窄屏布局，不改变存档数据结构，v2 压缩写入保持关闭；未把任何真实玩家存档入包，未改动或重新部署线上 `cloud-sync-worker`。
- **回滚**：世界书与 `8.2.2.9exp-32` 发放文件未动，回滚时把 `channels/exp.json` 恢复指向 `releases/v8.2.2.9exp-32/manifest.json`（SHA-256 `5de690b0f10b8fa341f95580942cc2fd4a96314797484f6f3bc6b345708ccfee`）或重新导入 `v8.2.2.9exp-32` 前端即可。

## 归档与重建

- `source-v8.2.2.9exp-33.zip` 包含完整分片源码、构建脚本、A/B/C 与 `exp33-row-tier-visuals.cjs` 等全部验证脚本、`channels-features.json`、脱敏证据与 `clean-rebuild.json`；不含临时测试构建（`exp34-test`）、真存档、`.wrangler`、凭据或密钥。
- 干净重建命令：解压后执行 `node build-from-parts.cjs`，再执行 `python -X utf8 -B build_release.py`（Node 22+、Python 3 标准库）。`SHA256SUMS` 校验本说明、`verification.json` 与源码归档。
