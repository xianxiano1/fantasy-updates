# 异界幻想 8.2.2.9exp-34 交接记录

- 检查时间：2026-12-28T05:09:08.534Z。执行者：Vibe Coder（Antigravity）。
- 本版基于已发布的 `8.2.2.9exp-33` 对全部 38 个前端分片、外层加载壳与构建脚本开展 15 路零重叠全量静态审查与定点修复，共修复 **256 项实锤缺陷（51 高危 / 156 中危 / 49 低危）**，新增 16 组回归单测，全部 46 套本地回归（40 组 Node + 6 组真实 Chrome）100% 通过。不新增玩法、不改存档格式，世界书、`channels/stable.json`、线上 Worker 与 `8.2.2.9exp-33` 已发布文件均未改动。

## 硬门槛与证据

- **A (`exp34-release-loader.json`)**：针对最终 `releases/v8.2.2.9exp-34/frontend.json`（SHA-256 `84fb5446a49ddb2ff8534866a77f65782a163f80cad1c2e661ab7fe22bab55aa`），冷启动、去载荷热启动、390×844 移动端均通过，`v830ModuleGuard`、`v832WorldRules`、`v832RenderBadges` 就绪，页面错误 0。
- **B (`updater-exp34.json`)**：从已发布的 `8.2.2.9exp-33` 真实前端包自带更新器出发，完成对最终 `exp-34` 的发现、下载、校验、安装写回、篡改拒绝、回读重启与已是最新验证，**23/23 通过**，其他正则未改动。
- **C (`self-updater-exp34-ui.json`)**：启动最终 `exp-34` 前端包，通过真实界面操作自带更新器完成对同代码派生的完整 `8.2.2.9exp-35` 测试构建（不发布、不入归档）的发现、下载、校验、安装写回、篡改拒绝、回读重启与已是最新验证，**23/23 通过**。
- **`clean-rebuild.json`**：将 `source-v8.2.2.9exp-34.zip` 解压到全新临时目录，删除 6 个生成产物后仅用归档内源码重建，9 项产物逐字节一致，临时目录已清理。
- **全量回归**：16 组 `exp34-L*-fixes.cjs` 新增单测 + `exp33-row-tier-visuals.cjs` + 6 组 `exp-32` + 4 组 `exp-30` + 历史 `exp-29` P1/P2 共 **46/46 套回归全部通过**。

## 未验证与边界

- **真实酒馆与实体手机未验证**：本版未在真实 SillyTavern / TavernHelper 宿主或实体手机签收，隔离 Chromium 与 390×844 模拟视口不能代替真实宿主签收；发布者已明确知情并授权按隔离回归通过后推送。
- **旧存档与云端边界**：本版仅修复已确认缺陷，不改变存档数据结构，v2 压缩写入保持关闭；未把任何真实玩家存档入包，未改动或重新部署线上 `cloud-sync-worker`。
- **回滚**：世界书与 `8.2.2.9exp-33` 发放文件未动，回滚时把 `channels/exp.json` 恢复指向 `releases/v8.2.2.9exp-33/manifest.json`（SHA-256 `a8248532a7790bce278e9053ae94ee42c546d4e812341895f89ac6c0a0665152`）或重新导入 `v8.2.2.9exp-33` 前端即可。

## 归档与重建

- `source-v8.2.2.9exp-34.zip` 包含完整分片源码、构建脚本、全部 16 组 `exp34` 单测与 A/B/C 验证脚本、`channels-features.json`、脱敏证据与 `clean-rebuild.json`；不含临时测试构建（`exp35-test`）、真存档、`.wrangler`、凭据或密钥。
- 干净重建命令：解压后执行 `node build-from-parts.cjs`，再执行 `python -X utf8 -B build_release.py`（Node 22+、Python 3 标准库）。`SHA256SUMS` 校验本说明、`verification.json` 与源码归档。
