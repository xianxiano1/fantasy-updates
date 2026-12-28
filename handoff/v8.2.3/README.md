# 异界幻想 8.2.3 正式版交接记录

- 检查时间：2026-12-28T15:08:11.006Z。星驰完成全量回归，Antigravity 准备正式包，Codex 复跑 A/B/C 并校验发布归档。通道：**stable**（首个正式版，此前 `channels/stable.json` 的 `release` 为 `null`）。
- 本版把已发布的 `8.2.2.9exp-35` 代码线提升为正式版，并完成终审加固（三段式思维链正则隐藏、自定义规则全链路联动、7 天自动清理 NPC 保护、真存档图鉴/护盾/按次增益等缺陷修复、云存档连接卡精简）。构建验收：**90/90 个本地回归入口通过**，其中 67 套标准回归共 1,152 项。不改存档兼容格式。世界书与 `8.2.2.9exp-35` 完全相同。`channels/exp.json`、线上 `cloud-sync-worker` 与 `8.2.2.9exp-35` 已发布文件均未改动。

## 硬门槛与证据

- **A (`v823-release-loader.json`)**：针对最终 `releases/v8.2.3/frontend.json`（SHA-256 `29120ccdc6b0130429f038c2bd9b61c3eea0f63c1e1b7e0adb92f56d073df11a`），冷启动、去载荷热启动、390×844 移动端均通过，`v830ModuleGuard`、`v832WorldRules`、`v832RenderBadges`、`v835TempPools` 就绪，页面错误 0。
- **B (`updater-v823.json`)**：以仓库内已发布的 `8.2.2.9exp-35` 真实前端包及其内置更新器为起点，选 **stable** 通道，对最终 `8.2.3` 完成发现、下载、校验、安装写回、篡改拒绝、回读重启与已是最新，并追加同版重装保留原备份、界面一键回滚恢复原记录、无页面错误与失败请求等检查，**28/28 通过**，其他正则未改动。
- **C (`self-updater-v823-ui.json`)**：启动最终 `8.2.3` 前端包，通过真实界面操作自带更新器，在 stable 通道升级到同代码派生的完整 `8.2.4-test` 测试构建（仅供本地测试，不入归档），完成发现、下载、校验、安装写回、篡改拒绝、回读重启、已是最新，并同样验证同版重装备份与界面一键回滚，**28/28 通过**。
- **`clean-rebuild.json`**：将 `source-v8.2.3.zip` 解压到全新临时目录，删除 7 个生成产物（含 `channels-stable.json`）后仅用归档内源码重建，10 项文件逐字节一致，且与 `releases/v8.2.3/`、`channels/stable.json` 中的发放文件一致，临时目录已清理。
- **世界书**：`worldbook.json` SHA-256 `0c0a29d82bffcb2a0b2bfb2b7e8d2029ef788fc9526daf4b72d320ef7b062892`，与 `8.2.2.9exp-35` 逐字节相同，世界书未改，无需重导。
- **全量回归**：构建目录 90/90 入口（67 套标准回归 1,152/1,152 项、8 套独立脚本、15 套历史版本浏览器验收）及 Worker 三份测试 46/46，详见归档内的“evidence/regression-summary.json”。本包 `verification/` 下的脚本为回归与门槛脚本的归档。

## 未验证与边界

- **真实酒馆与实体手机未验证**：本版未在真实 SillyTavern / TavernHelper 宿主或实体手机签收，隔离 Chromium 与 390×844 模拟视口不能代替真实宿主签收。发布者已明确知情并授权按隔离回归通过后推送。
- **真存档只读测**：对真实存档副本做了只读检查（B01–B08 共 8/8 通过。存档前后 SHA-256 一致），存档本身**不入包**、不在本归档中，也未被修改。`realArchiveUsed=false` 指本包的 A/B/C 与重建证据均未使用真实存档。
- **云端边界**：本版未改动或重新部署线上 `cloud-sync-worker`，未做真实线上云端写入测试。测试均不调用真实模型与真实更新源。
- **回滚**：`8.2.2.9exp-35` 的发放文件、标签与世界书均未动。stable 通道可把 `channels/stable.json` 恢复为 `release: null`，或手动重新导入 `v8.2.2.9exp-35` 前端（`channels/exp.json` 继续指向 `8.2.2.9exp-35`，其清单 SHA-256 `6fd02e3b5e46ccd76e71c12a9c8e3357be9c4415a91749b359f4a04876b3e65c`）。已安装 `8.2.3` 的玩家也可在「版本与更新」使用一键回滚恢复升级前的正则。

## 归档与重建

- `source-v8.2.3.zip` 包含完整分片源码、构建脚本、`verification/` 顶层全部回归与门槛脚本（含 `v823-*` 三份硬门槛脚本、`v823-make-next-test.py` 与 `v823-package.py`）、`channels-features.json`、脱敏证据与 `clean-rebuild.json`。不含 `8.2.4-test` 测试构建、真存档、`.wrangler`、凭据或密钥。
- 干净重建命令：解压后执行 `node build-from-parts.cjs`，再执行 `python -X utf8 -B build_release.py`（默认 stable 通道，实测 Node 24 和 Python 3.12）。`SHA256SUMS` 校验本说明、`verification.json` 与源码归档。
