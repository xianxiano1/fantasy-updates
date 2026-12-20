# 异界幻想 8.2.2.9exp-11 · 发布交接

- 发布通道：预览 `exp`；`stable` 保持未发布。
- 检查日期：2026-12-20T07:38:49Z；执行者：Vibe Coder（DeepSeek Harness）。
- 结论：最终候选的本地硬门槛 A、B、规则回归、界面检查、世界书基线、旧包兼容与干净重建均通过。真实 SillyTavern 和实体手机没有验证；发布者已知情并明确要求完成清单后直接推送预览频道，因此保留「未在真实酒馆验证」记录，不写成通过。

## 最终发布文件

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `frontend.json` | 2,137,663 | `f6c2635f66d3f05f4b9efa87414e4003d60e5d35d5d37af58944eb235533e33b` |
| `frontend.html`／`game-exp.html` | 6,165,237 | `3b84f0e7b2b3667313bb3146d84d2192fc94125f8ecaad885b02fe5e9c93fdae` |
| `manifest.json`（30 条备注） | 11,362 | `8626ea05c83d64154a18a73c4bfa3c69e3183f64f51275f035d0ea89444d7dc8` |
| `worldbook.json` | 224,660 | `0c0a29d82bffcb2a0b2bfb2b7e8d2029ef788fc9526daf4b72d320ef7b062892` |
| `channels/exp.json` | 332 | `9dedfa6b5d0d6acaf85954df5bab0ae5f2754427f3b46591920d451acc5e8075` |

更新器载荷的围栏 HTML 文本 SHA-256 为 `2711ea57dd5079a3d5cd71dfe19e9bda8fbc9133a3535714e97b79c82bb2d501`（2,136,966 字符）；这是更新器报告校验的载荷，不是包装文件哈希。清单 `frontend` 的大小与哈希和最终包装一致。世界书与 exp-10 哈希相同，未改，无需重导。

## 硬门槛 A：最终包装直接打开

对最终 `frontend.json` 的 gzip+base64 载荷做正则围栏还原：冷启动解包并进入运行中的 exp-11；去掉内联载荷后只靠 IndexedDB 缓存热启动成功。缓存 5,736,102 字符、1 项，页面错误 0，标题和版本正确。桌面 1280×900 与手机 390×844 截图见归档内 `evidence/`。报告是 `evidence/release-loader.json`，这是隔离 Chromium，不是真实酒馆。

## 硬门槛 B：已发布 exp-10 更新器安装最终 exp-11

起点是仓库原位的已发布 exp-10 `frontend.json`（SHA-256 `b276ca36f66ba972040a1d23104d455212352dc3f042d7715344b5822436222a`）及其内置更新器。在本地模拟 TavernHelper 宿主里：旧包先判断 exp-10 已是最新；切到本次最终 exp-11 频道、清单、frontend 后完成发现新版、下载真实最终包、大小与哈希校验、安装写回所选全局正则、记录完整备份、回读安装版本，并把写回的包装重新打开为运行中的 exp-11（版本、标题、活世界模块与页面无 JS 错误）。另一个角色范围正则保持原样；篡改下载在进入可安装状态前被拒绝。13/13，全部外部请求由本地夹具响应，真实网络 0。证据为 `evidence/updater-exp11.json`、`evidence/updater-exp11-details.json`。真实宿主的导入、权限与写回仍未验证。

## 规则、界面与旧档

- 纯规则 51/51：双路 17、世界事件 15、合并预算 7、活世界 12；日志 `evidence/pure-tests.log`。
- 隔离浏览器 8/8 功能场景，真实模型调用 0、真实网络 0：无事件时四骰仍封存并走公共同步+人物两路；有事件时公共路产出事实与后果，人物路落实相关 NPC 后果；非法回复、硬上限不足与人物路失败不留下半份账本；失败重试复用封存事件和骰；旧双路可回退；到期事件在没有新事件时推进。活世界五类记录通过真实回合提交写入并显示在新页。
- 界面：沿用原入口、原浮窗与原控制；九页签、七个嵌入视图、零独立外壳。总览只保留原记录，世界事件与人物行动并入各自页，五个新页只用活世界账本。桌面新页完整落在浮窗阅读区、关闭的往事栏隐藏且历史栏可正常开合；手机九按钮无重叠或横向溢出，事件列表、详情和返回可操作。结果写在 `evidence/browser-combined.json`，九张截图在 `evidence/`。
- 旧存档范围：真实存档以只读副本进入隔离 IndexedDB（7,200 条日志），新版读取原有资料并写入附加 `_worldLivingV841` 账本，原文件不动。回滚目标是保留原位的 exp-10 及旧频道（SHA-256 `de9e60fae803a472545130a4315522b101d208df3f957520fd949c75264edb8c`）：重新导入旧包装并暂停自动更新，避免再次升级；新账本是附加字段，旧版不显示，剩余在原存档中，重新升级后可再读。没有执行回滚后的整套界面验收，也没有额外演练从更新器备份一键恢复。

## 源码归档与干净重建

`source-v8.2.2.9exp-11.zip` 根目录 `source-8.2.2.9exp-11/`，共 77 个文件，SHA-256 `9a591b581c874ef40e715d07b6266fcf9ba9522024b2acd208e2be6ed8ed4157`。ZIP 校验无重复、无损坏；`verification.json.sourceFiles` 枚举归档内每个路径与哈希。

归档解压到独立临时目录后实际执行 `python -X utf8 build_release.py`，退出码 0；`frontend.json`、`frontend.html`、`manifest.json`、`channels-exp.json`、`frontend-loader-source.html`、`frontend-build-manifest.json`、`SHA256SUMS` 七项生成文件与打包前候选逐字节相同。临时目录已删除。逐项哈希在 `verification.json.checks.cleanRebuild`。

`SHA256SUMS` 覆盖 README、源码 ZIP 与 verification；`verification.json` 绑定最终包装、HTML、清单、世界书、频道基线、报告哈希和归档哈希。
