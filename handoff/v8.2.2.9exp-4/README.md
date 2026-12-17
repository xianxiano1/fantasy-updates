# 异界幻想 8.2.2.9exp-4 交接

卡来自类脑社区。原作 youyujun233，二创 xianxiano。

## 本版改动

- 修复进入存档后右侧紫色竖条：去掉打包时残留在 HTML 末尾的 Markdown 围栏，避免它变成 iframe body 的文本节点，把游戏面板挤窄约 10px。
- 修复手机/全屏下加载壳高度只有 150px、内容被裁切：保留 TavernHelper 的 overflow:hidden、iframe 高度和视口变量，恢复 --TH-viewport-height。
- 修复变量 AI 看不到现有自定义成就数据：提示词附带当前玩家可管理的自定义成就（id、名称、owner、品质、描述、条件、奖励、完成状态、进度 key），补读请求也携带。
- 修复手动导入后更新器找不到前端正则：识别 nohighlight 代码围栏和带 -N 的版本标题，正则 id 变了也能找到。
- 保留成就证据校验、写档镜像和导入安全修复；手机端使用 gzip 加载壳 + IndexedDB 缓存，不访问 GitHub。

## 发布文件

`releases/v8.2.2.9exp-4/`：

- `frontend.json` — 加载壳正则，1,930,608 字节，sha256 `17aadcf4677fbd1969c18fd1b5cab3dee033a91cb0d8075967680b6d54dd3991`
- `frontend.html` — 完整 HTML，5,539,119 字节，sha256 `8a4feda3145000601b2db491ba78ca483ff82da7a699b121fb88dc38906c8866`
- `worldbook.json` — 配套世界书，51 条
- `manifest.json` — 版本清单，sha256 `35662a2497c198a61ef7ad44fe68ad207027708c03344e55ecb740400c83f9b8`

## 源码包

`source-v8.2.2.9exp-4.zip` 解压后是 `source-8.2.2.9exp-4/`，内含构建输入（game-exp.html、frontend-loader-template.html、readable-builder/、readable-regex-metadata.json）、`build_release.py` 和 `evidence/`。

重建（需要 Python 3 和 Node.js）：

    cd source-8.2.2.9exp-4
    python -X utf8 build_release.py

本机（Windows，zlib 1.3.1）重建出的 `frontend.json` 与发布文件逐字节一致。不同 zlib 版本下 gzip 压缩流字节可能不同；校验会比较除载荷外的字段与加载壳文本，并确认载荷解压出的 HTML 一致。

## 验证

2026-12-17 在无头 Chrome + 本地测试酒馆（127.0.0.1:8000）上重跑：

| 检查 | 结果 |
| --- | --- |
| 手机全屏 | 390×844 视口；iframe 278×844，frameHeight 844px，overflow hidden，--TH-viewport-height 844px |
| 假存档布局 | 进入后 .game-panel 278×844，body 无文本节点，scrollbarWidth 0 |
| 真实存档副本 | 导入成功，加载后 278×844；管理员诊断 7/7 采集步骤 passed，errors 0、scriptErrors 0、findings 0；status=partial 为诊断自身的覆盖上限 |
| 成就提示词 | 抓到的分步变量提示词含「### 现有自定义成就」与已完成/进行中两条，不含其他玩家的成就 |
| 更新器识别 | frontendVersion() 7 个用例全过：nohighlight/html/无围栏、改过 id、标题带 -N 等 |

详细字段与哈希见 `verification.json`，日志、测试脚本和截图在源码包 `evidence/`。

## 回滚

上一版 `releases/v8.2.2.9exp-3/` 保留。回滚时把 `channels/exp.json` 的 release 改回 `releases/v8.2.2.9exp-3/manifest.json`（manifestSha256 `d1ded19e3ab2481e5e2bf6cf5dec46c294b3ff8af7438fdd7ea133e85065a891`）。
