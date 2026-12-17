# 异界幻想 8.2.2.9exp-3 交接（2026-12-17 补齐）

卡来自类脑社区。原作 youyujun233，二创 xianxiano。

本文件是事后补齐的交接说明：exp-3 发布时没有带 handoff。源码包由发布文件反推重建，并已实测可重建出与发布一致的 `frontend.json`（本机 Windows 逐字节一致）。

## 本版改动

- 修复手动导入后更新器找不到前端正则：识别 nohighlight 代码围栏和带 -N 的版本标题，正则 id 变了也能找到。
- 修复成就证据校验：只认本轮、本人、AI 正文的连续原文（至少 8 字）；修复 update 直接完成成就、改奖励提前发放、旧成就进度报错。
- 修复主线写档时 achievements 顶层镜像漏同步；修复成就导入/管理的越权与脚本注入问题。
- 手机端首屏改为异步加载：gzip 加载壳 + IndexedDB 缓存，不访问 GitHub；同时修复提示词、存档迁移和内联 Dexie 问题。

## 发布文件

`releases/v8.2.2.9exp-3/`：

- `frontend.json` — 1,927,708 字节，sha256 `db75f52d1b9030fa396b83809df1c12f2897f9432849e8c14915fb43b092febd`
- `frontend.html` — 5,538,085 字节，sha256 `cda197207c01168c9d5518bcce2e9d4155a3f5997ae6e4a13ec4cfc366fdc5cf`
- `worldbook.json` — 224,660 字节，51 条
- `manifest.json` — sha256 `d1ded19e3ab2481e5e2bf6cf5dec46c294b3ff8af7438fdd7ea133e85065a891`

## 源码包

`source-v8.2.2.9exp-3.zip` 解压后是 `source-8.2.2.9exp-3/`，内含 `game-exp.html`、`frontend-loader-template.html`、`readable-builder/`、`readable-regex-metadata.json`、`build_release.py` 和构建清单。

重建（需要 Python 3 和 Node.js）：

    cd source-8.2.2.9exp-3
    python -X utf8 build_release.py

本机（Windows，zlib 1.3.1）重建出的 `frontend.json` 与发布文件逐字节一致。不同 zlib 版本下 gzip 压缩流字节可能不同；校验会比较除载荷外的字段与加载壳文本，并确认载荷解压出的 HTML 一致。

## 验证

- 2026-12-17 补齐时验证：源码包干净重建出的 `frontend.json` 与发布文件一致（本机 Windows 逐字节一致，跨 zlib 版本按内容比对）；通道 / manifest / 产物哈希一致；加载壳 gzip 载荷解压后与 `frontend.html` 一致。
- 本版发布时的功能验证记录见 Release 页面与仓库提交历史。
- 已知问题：exp-3 手机全屏下加载壳高度只有 150px，进入存档后右侧有紫色竖条；这两项在 exp-4 修复。

## 回滚

上一版 `releases/v8.2.2.9exp-2/` 保留；把 `channels/exp.json` 的 release 改回上一版的 manifest 即可。
