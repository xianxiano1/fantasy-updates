# 异界幻想 8.2.2.9exp-30 交接记录

- 检查时间：2026-12-27T06:39:46.856Z。执行者：Vibe Coder（Antigravity）。
- 本版自已发布的 `8.2.2.9exp-28` 递进（包含 `exp-29` 的云存档后台上传、原生编码及 11 项 P1 / 8 波高价值 P2 修复），新增前端外围模块故障隔离壳（`v830ModuleGuard`）、声明式 `WEBDAV_PRESETS`、云同步模块级 `reload()` 与独立远程功能开关 `channels/features.json`。世界书、`channels/stable.json`、线上 Worker 与 `exp-28` 已发布文件均未改动。

## 硬门槛与证据

- **A (`exp30-release-loader.json`)**：针对最终 `releases/v8.2.2.9exp-30/frontend.json`（SHA-256 `eb033d2bdc2ed69a5307439cbe60e35095ea268588de056bda458178766bd02c`），冷启动、去载荷热启动、390×844 移动端均通过，`v830ModuleGuard` 就绪，页面错误 0。
- **B (`updater-exp30.json`)**：从已发布的 `8.2.2.9exp-28` 真实前端包自带更新器出发，完成对最终 `exp-30` 的发现、下载、校验、安装写回、篡改拒绝、回读重启与已是最新验证，**23/23 通过**，其他正则未改动。
- **C (`self-updater-exp30-ui.json`)**：启动最终 `exp-30` 前端包，通过真实界面操作自带更新器完成对同代码派生的完整 `8.2.2.9exp-31` 测试构建（不发布、不入归档）的发现、下载、校验、安装写回、篡改拒绝、回读重启与已是最新验证，**23/23 通过**。
- **`clean-rebuild.json`**：将 `source-v8.2.2.9exp-30.zip` 解压到全新临时目录，删除 6 个生成产物后仅用归档内源码重建，9 项产物逐字节一致，临时目录已清理。
- **本地全量回归**：`build-8.2.2.9exp-30` 全部 25/25 套本地单测与真实 Chrome 存档/加载验收通过（含 `exp30-fault-isolation`、`exp30-sync-config-flags`、`exp30-worker-modules`、`exp30-hygiene` 及历史 P1/P2 回归）。

## 未验证与边界

- **真实酒馆与实体手机未验证**：本版未在真实 SillyTavern / TavernHelper 宿主或实体手机签收，隔离 Chromium 与 390×844 模拟视口不能代替真实宿主签收；发布者已明确知情并授权按隔离回归通过后推送。
- **旧存档与云端边界**：本版不改变玩家存档结构，v2 压缩写入保持关闭；未拿正式玩家存档试验，未改动或重新部署线上 `cloud-sync-worker`，未另行发起真实云盘或真实坚果云端到端写入测试。
- **回滚**：世界书与 `8.2.2.9exp-28` 发放文件未动，回滚时把 `channels/exp.json` 恢复指向 `releases/v8.2.2.9exp-28/manifest.json`（SHA-256 `23268345ab01672047bb42c080993c5e4bbcdad9015ed36b8992d8dfd5cf4b26`）或重新导入 `v8.2.2.9exp-28` 前端即可。

## 归档与重建

- `source-v8.2.2.9exp-30.zip` 包含完整分片源码、构建脚本、A/B/C 与架构验证脚本、`channels-features.json`、脱敏证据与 `clean-rebuild.json`；不含临时测试构建（`exp31-test`）、`.wrangler`、凭据或密钥。
- 干净重建命令：解压后执行 `node build-from-parts.cjs`，再执行 `python -X utf8 -B build_release.py`（Node 22+、Python 3 标准库）。`SHA256SUMS` 校验本说明、`verification.json` 与源码归档。
