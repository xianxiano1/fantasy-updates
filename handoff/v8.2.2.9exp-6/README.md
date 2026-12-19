# 异界幻想 8.2.2.9exp-6 交接

卡来自类脑社区。原作 youyujun233，二创 xianxiano。

本包是 **8.2.2.9exp-6 预览包**（2026-12-20 重新打包）：在内部重构版基础上完成指令结算性能优化、孤儿代码清理和两类真实缺陷修复。

升级说明：已装 exp-5 或正常发布的 exp-6，可在“版本与更新”检查本版；之前安装过同版本号的 exp-6 内部重构包不会收到同版本更新提示，请重新手动导入一次 `frontend.json`。更早版本若更新器无法识别，也请手动导入。

## 本版改动

- 【性能】指令结算 `applyChanges` 不再为了过滤已删除角色而每次读取整份存档。删除名单随成功读取、提交事务和绕过 `put` 的真实写点显式维护；调用方拿到的是一份拷贝，失败事务不会污染缓存。真实 7200 条日志旧档的页内中位数：典型 3 条更新 **337.8 → 83.7 ms（−75.2%）**，空批量 **326.9 → 85.4 ms**；调用追踪确认每次结算的整档读取从 1 次降为 0 次。保存 1037 → 995 ms，无实测回退；冷启动、生成与历史重绘没有稳定大幅变化。
- 【缺陷】`y_insert`、文书 `y_document_add`、领地与领地事件创建遇到已存在的 ID 不再用空壳覆盖完整记录。重复新增明确失败并保留旧记录全部字段；同批合法更新、合法新增及自动生成 ID 仍正常，部分失败如实上报。
- 【缺陷】NPC 休养按子句识别否定、已解除和转折后的危险状态。“健康，无中毒迹象”“已痊愈，无流血”“非战斗状态”不再误拦截恢复 HP/MP；“无中毒但仍在战斗”“流血不止”“中毒未恢复”等仍阻止。该检查是保守的文本规则，不是通用临床语义解析。
- 【清理】按作用域和全源码引用核验后移除 14 个文件中的 36 个零引用声明（含旧 D3 force-layout 适配器、未使用的提示词常量、旧渲染/兼容辅助函数等）。声明及相邻旧许可证注释共减少 62,801 字节，含本版修复与优化后成品净减 **57,279 字节（约 1%）**。保留仍有调用的停用功能钩子、动态入口和诊断日志。
- 【内部重构】存档读写集中到单一入口，移除存储监视器对数据库方法的运行时覆盖；新快照直接保存 JSON，旧压缩快照仍可读；API 上下文与地图编辑改为显式注册/方法；清理空入口和调试日志。该条是 exp-6 相对 exp-5 的基础改动，本次沿用其最终形态。

上述缺陷在优化前版本即可复现，不是性能改动引入。详细位置、取舍与被否决的方案见交接包内 `evidence/optimization-exp6/optimization-report.md`。

## 发布文件

`releases/v8.2.2.9exp-6/`：

- `frontend.json` — 加载壳正则，1,978,516 字节，sha256 `bab4b6313d7787d7aa3b736d0344f366bd787c5e91b2df0c5232cdba801ad74a`
- `frontend.html` — 完整 HTML，5,687,503 字节，sha256 `68fa6ba74596c7918e8db7bb94945438b74e85ff8b9e077d0e9f3238e6b48f1c`
- `worldbook.json` — 配套世界书，51 条（未改），224,660 字节，sha256 `0c0a29d82bffcb2a0b2bfb2b7e8d2029ef788fc9526daf4b72d320ef7b062892`
- `manifest.json` — 版本清单，6,281 字节，sha256 `c13447822a4d4f86a83c1dbd669cbf5cddfc470083ac7c7b42b9d5a53e2cf55f`
- `SHA256SUMS` — 上述四个发布文件的 SHA-256 清单

`channels/exp.json` 指向本版 manifest，`manifestSha256` 为 `c13447822a4d4f86a83c1dbd669cbf5cddfc470083ac7c7b42b9d5a53e2cf55f`；`channels/stable.json` 保持空通道。优化前后的 `frontend.html` 均保留加载壳和 gzip+base64 载荷格式；本次未改加载器模板。

## 源码包

`source-8.2.2.9exp-6.zip`（7,659,902 字节，sha256 `eee69a53b5f318821c346c90f3beac0474ca64f947d09cdf7a55211e470d99e8`，60 个文件，解压后 21,807,594 字节）解压后是 `source-8.2.2.9exp-6/`，内含：

- 构建输入与最终产物：`game-exp.html`、`frontend.html`、`frontend-loader-template.html`、`readable-builder/`、`readable-regex-metadata.json`、`worldbook.json`、`frontend.json`、`manifest.json`、`channels-exp.json` 等。
- 有序源码片段：`source/`（`head.html` + 20 个 `main/*.js` + `tail.html`，以及 `parts.json`）。
- 构建脚本：`build-from-parts.cjs`、`build_release.py`。
- 公开证据：`evidence/optimization-exp6/` 下的最终报告、死代码清单、评论保留核对、缺陷与缓存专项结果、领域及生成/读档回归、发布产物校验。为脱敏，副本只将本机绝对工作区路径替换为 `<workspace>`，未改观测数据或计数；不包含用户存档、IndexedDB、浏览器 profile、原始性能采样或私有探针。

重建（需要 Python 3 和 Node.js）：

    cd source-8.2.2.9exp-6
    python -X utf8 build_release.py

`build_release.py` 先核对 22 个源码片段与 `parts.json`、`game-exp.html` 一致，再生成加载壳、`frontend.html` 和 `frontend.json`。已在独立临时目录从本 ZIP 干净重建：`frontend.json`、`frontend.html`、`manifest.json`、`channels-exp.json`、`frontend-loader-source.html`、`frontend-build-manifest.json`、`SHA256SUMS` 均与发布构建逐字节一致。跨平台重建时若 zlib 的 gzip 流字节不同，发布校验会核对除压缩载荷外的元数据、加载壳文本，并确认载荷解压结果逐字节等于 `frontend.html`。

## 验证

2026-12-20 对最终构建 `game-exp.html`（sha256 `68fa6ba74596c7918e8db7bb94945438b74e85ff8b9e077d0e9f3238e6b48f1c`）的记录：

| 检查 | 结果 |
| --- | --- |
| 发布产物与加载器 | 9/9：SHA256SUMS、manifest/frontend/worldbook 哈希、频道指向、版本与脚本名、gzip+base64 载荷逐字节解码、模板未改、备注存在 |
| 重复 ID、休养与缓存专项 | 24/24，页面错误 0；含重复对象/数组/文书/领地/事件、同批合法更新、19 个休养状态、缓存提交/回滚/批量替换失效 |
| 领域差分回归 | 41/41，覆盖 15 个领域组，含多轮和部分失败；最终版与重构基线对照 |
| 状态生成与读档差分 | 19/19 相等并通过，页面错误 0；测试工具等待启动恢复定时器后再装 spy，未改产品行为 |
| 阶段契约与管道差分 | 阶段契约 24/24；管道差分 5/5 用例相等（空批量、典型更新、部分失败、两回合） |
| 真实旧档兼容 | 真实只读副本 7200 条日志、15 个快照（14 个压缩旧格式 + 1 个 JSON）可读；回写重读日志数、状态与首屏渲染正常，页面错误 0；只写全新临时 profile |
| 加载壳与诊断 | gzip 加载壳冷/热启动均到 ready，标题为本版；诊断默认静默，显式开启才记录，页面错误 0 |
| 评论分类核对 | 相对 exp-5 原稿少 58 条，全部属于已删孤儿代码及相邻旧许可证；意外缺失 0，加载器模板未变 |
| 源码包干净重建 | 通过，七个生成文件均与发布构建逐字节一致 |

性能只针对已测页面内路径；原始采样和同脚本对比表见报告。源码包证据是公开副本，完整原始测量与脚本由维护者保留。

验证边界：没有连接真实 SillyTavern 宿主做联网更新/安装端到端，没有调用真实模型、外部图片接口或网络加速器。删除名单缓存按单页面实例维护；应用自身写路径已维护或失效，但另一标签页或 DevTools 直接写同一个 IndexedDB 不会收到通知，不支持多标签同时修改同一存档。保存与进档仍是整档读写，不在本次优化收益内；减少 HTML 字节不等于测过堆内存下降。

## 回滚

- 回退预览通道到上一版：把 `channels/exp.json` 的 `release` 恢复为 exp-5：`version` 为 `8.2.2.9exp-5`，`manifest` 为 `releases/v8.2.2.9exp-5/manifest.json`，`manifestSha256` 为 `bf30147a45f60bb79c5339318cbe3c69735c6f4f1b6f0f7b4b3bba5da5bb5c57`，`page` 为前版标签地址；同时移除或撤回 exp-6 的频道更新和标签。
- 已下载 exp-6 的客户端回退时，可手动重新导入 exp-5 的 `releases/v8.2.2.9exp-5/frontend.json`；实际游戏数据与旧存档格式未因本版发布被改写。
