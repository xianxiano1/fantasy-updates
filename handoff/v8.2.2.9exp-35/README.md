# 异界幻想 8.2.2.9exp-35 交接记录

- 检查时间：2026-12-28T08:26:28.784Z。执行者：Vibe Coder（Antigravity）。
- 本版基于已发布的 `8.2.2.9exp-34` 开展 20 路零重叠全量死代码/废弃系统清理（净瘦身 99,368 字节）、彻底重构统一临时资源池与全局回合自动清理系统（`03b-temp-pools-and-turns.js`，`window.v835TempPools`）及前端↔AI 交接闭环，并修复 60+ 项实锤缺陷；全部 67 套本地标准回归（1,152 用例）+ 5 份独立回归 100% 通过。不改存档兼容格式，世界书、`channels/stable.json`、线上 Worker 与 `8.2.2.9exp-34` 已发布文件均未改动。

## 硬门槛与证据

- **A (`exp35-release-loader.json`)**：针对最终 `releases/v8.2.2.9exp-35/frontend.json`（SHA-256 `376fc06ac798c1aee7be43e5d11fbb93a94dd80ee014f4b6242af5d357e27308`），冷启动、去载荷热启动、390×844 移动端均通过，`v830ModuleGuard`、`v832WorldRules`、`v832RenderBadges` 就绪，页面错误 0。
- **B (`updater-exp35.json`)**：从已发布的 `8.2.2.9exp-34` 真实前端包自带更新器出发，完成对最终 `exp-35` 的发现、下载、校验、安装写回、篡改拒绝、回读重启与已是最新验证，**23/23 通过**，其他正则未改动。
- **C (`self-updater-exp35-ui.json`)**：启动最终 `exp-35` 前端包，通过真实界面操作自带更新器完成对同代码派生的完整 `8.2.2.9exp-36` 测试构建（不发布、不入归档）的发现、下载、校验、安装写回、篡改拒绝、回读重启与已是最新验证，**23/23 通过**。
- **`clean-rebuild.json`**：将 `source-v8.2.2.9exp-35.zip` 解压到全新临时目录，删除 6 个生成产物后仅用归档内源码重建，9 项产物逐字节一致，临时目录已清理。
- **全量回归**：全部 `exp35-*` 清理/联调/临时资源池单测与历史 `exp34`/`exp33`/`exp32`/`exp30`/`exp29` 回归共 **67 套（1,152 用例）+ 5 份独立脚本全部通过**。

## 未验证与边界

- **真实酒馆与实体手机未验证**：本版未在真实 SillyTavern / TavernHelper 宿主或实体手机签收，隔离 Chromium 与 390×844 模拟视口不能代替真实宿主签收；发布者已明确知情并授权按隔离回归通过后推送。
- **旧存档与云端边界**：本版仅修复已确认缺陷，不改变存档数据结构，v2 压缩写入保持关闭；未把任何真实玩家存档入包，未改动或重新部署线上 `cloud-sync-worker`。
- **回滚**：世界书与 `8.2.2.9exp-34` 发放文件未动，回滚时把 `channels/exp.json` 恢复指向 `releases/v8.2.2.9exp-34/manifest.json`（SHA-256 `fb74910f27502b37aacf0aba6e046393962e3e5437645bc1a9e8a2c34098dac9`）或重新导入 `v8.2.2.9exp-34` 前端即可。

## 归档与重建

- `source-v8.2.2.9exp-35.zip` 包含完整分片源码、构建脚本、全部 全部 `exp35` 清理/联调单测与 A/B/C 验证脚本、`channels-features.json`、脱敏证据与 `clean-rebuild.json`；不含临时测试构建（`exp36-test`）、真存档、`.wrangler`、凭据或密钥。
- 干净重建命令：解压后执行 `node build-from-parts.cjs`，再执行 `python -X utf8 -B build_release.py`（Node 22+、Python 3 标准库）。`SHA256SUMS` 校验本说明、`verification.json` 与源码归档。
