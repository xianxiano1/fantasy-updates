# 异界幻想 8.2.2.9exp-5 交接

卡来自类脑社区。原作 youyujun233，二创 xianxiano。

本包是 **8.2.2.9exp-5 的同版本补丁**（2026-12-19，第 8 轮全量审查修复）：重新打包并覆盖发布文件。更新器按版本号判断，不会向已装旧 exp-5 的用户弹同版本更新；旧 exp-5 请重新手动导入一次 `frontend.json`。

## 本版改动

- 修复导入酒馆正则后格式丢失：与酒馆对齐——裸正则不再强制全局；替换串只认 $n、$<name> 和 {{match}}，$'、$` 等按原样保留；补上 trimStrings。
- 修复显示规则和提示词规则混用：显示只跑 markdownOnly，拼提示词只跑 promptOnly。Meowssiah 的「思维链对AI隐藏」恢复生效，AI 历史不再被塞进折叠栏 HTML 的 CSS/JS 文本。
- 对齐深度和 placement 编号：显示深度改成最新一条为 0；placement 改用酒馆的 1/2/5/6，旧配置加载时自动迁移。
- HTML 代码围栏按行首识别，正文里的 ``` 不再把界面截成碎块。
- 正则编辑器保存时保留原有 trimStrings；placement 勾选项和酒馆编号一致。
- 补齐酒馆正则语义：查找表达式支持 substituteRegex 宏替换（RAW / ESCAPED）；替换结果和 trimStrings 也过宏替换；编辑消息保存时按「在编辑时运行」开关处理；用户消息显示也套用 markdownOnly 规则。
- 修复正文嵌入块（iframe）偶尔停在 150px 占位或被裁一半：外部字体、图片拖住加载时也先按内容量高度，随高度变化的内容（如 68vh）会一直量到稳定，并补上边框 2px。
- 补齐按消息角色覆盖角色名（characterOverride）：显示和编辑时，玩家消息的 trimStrings 里 {{char}} 用酒馆用户名（name1），AI 消息用当前角色名（name2）；替换结果和查找宏仍用全局角色名，与酒馆一致。
- 编辑消息保存时补齐整段宏替换：跑完「在编辑时运行」的正则后，再像酒馆一样对整段做一遍 substituteParams（{{user}}、{{char}} 等）。
- 正文嵌入块高度把 body 自己的上边距、下内边距/边框和底部外边距都算进去（顶部/底部不再被裁）；去掉「连续调整 60 次就停手」的限制，动画式持续长高的内容也会跟到稳定，只在高度来回振荡时停手。
- 【总扫描修复】正则编辑器补齐宏下拉的三个选项，打开后原样回显 substituteRegex，确认保存不再被清空；旧 placement 配置升到 v3，0→1、4→5、5→6，exp-5 已保存的 v2 重复 5 还原为 6。
- 【总扫描修复】新建正则规则默认不勾「仅格式显示」；缺 findRegex/null/空文本提前返回，不再生成 /undefined/ 或 /null/；placement 显式 [] 表示不运行，只有缺失才回退 AI 输出。
- 【总扫描修复】HTML 代码块结束反引号允许长于开头（CommonMark），支持 CRLF 和连续代码块；旧楼原地重渲染按日志位置重新计算显示深度，编辑、润色、恢复原文、重算不再被 maxDepth 规则误判为最新楼层。
- 【总扫描修复】npc-update 内置提示词示例改为合法数字列号；y_update 在解析与应用两层拒绝非数字字段名，不再往人物行写垃圾键；y_atlas 的 places/location 补丁保留 direction、relativeTo，不再静默丢字段。
- 【架构修复】35 个解析/提取/应用包装器和 21 个状态/载入/保存包装器收进统一 V829CommandPipeline 注册表，不再层层覆盖全局函数；停止暴露空的 v824Commands.notice()，清理未用变量与提示词中不存在的 y_summary 指令名。
- 【架构修复】指令参数个数、y_update 字段规则、地点扩展字段、停用人物列（23/24/29）集中进 V829CommandSchema；初始化按 40 个阶段记录进度，任一步失败显示持久告警并禁用发送/重新生成，不再带着半套模块继续写存档。
- 【总扫描修复·续】人物列 0–38 全量收进 V829CharacterColumns：显示名、审阅名、格式语义、状态和默认标志只定义一次；CORE 与默认规则由主表生成，变量审阅列名与 37/38 归档列不再手写；23/24/29 停用、31 旧现金、32–35 保留列、37/38 已归档列均明确标注。
- 【架构修复·续】指令结算去掉最外层整份 state/delta 复制：入口直接下传，命令隔离层复制 delta、最终 applyChanges 生成新 state；唯一会提前改写 base 的 opening-skills 只在有开局待补标记时复制工作副本。
- 【源码整理】game-exp.html 拆成 head.html + 20 个按职责命名的 main/*.js + tail.html，共 22 个有序源码片段，由 build-from-parts.cjs 按校验和拼接回原单文件产物；发包形态不变。
- 【回归修复】成就提示词示例的 apply 测试改用带 12 号 AI 日志和连续引用的夹具，按发放→改名→删除依次应用；44 个提示词示例 apply 全部无异常、无空作用。
- 【全量审查修复】修复第 7 轮全量静态审查确认的 155 条问题（17 高 / 78 中 / 60 低），覆盖命令结算、正则与日志、创角与地图、成就与提示词、领地与多主角数据、战斗与文书、图鉴音乐、成就轮回、地图更新、邮件诊断性能等，并补齐复核发现的跨入口残留。

## 发布文件

`releases/v8.2.2.9exp-5/`：

- `frontend.json` — 加载壳正则，1,995,900 字节，sha256 `25d219a75c75510dcd81b90b8f2808fc0035a9712d2306387fe2c55a8278fd85`
- `frontend.html` — 完整 HTML，5,739,235 字节，sha256 `efc926214578cfc3b3f2ef364ad60d49e5f6696c017cba9ef729f7e0807c5a05`
- `worldbook.json` — 配套世界书，51 条（未改），sha256 `0c0a29d82bffcb2a0b2bfb2b7e8d2029ef788fc9526daf4b72d320ef7b062892`
- `manifest.json` — 版本清单，sha256 `bf30147a45f60bb79c5339318cbe3c69735c6f4f1b6f0f7b4b3bba5da5bb5c57`
- `SHA256SUMS` — 上述四个发布文件的 SHA-256 清单

`channels/exp.json` 指向本版 manifest，`manifestSha256` 为 `bf30147a45f60bb79c5339318cbe3c69735c6f4f1b6f0f7b4b3bba5da5bb5c57`。

## 源码包

`source-8.2.2.9exp-5.zip`（8,196,037 字节，sha256 `fff85ccaaac3a00e1b53723763050189fa6c0e03df545c605b343bb2d299f807`）解压后是 `source-8.2.2.9exp-5/`，内含：

- 构建输入：`game-exp.html`、`frontend.html`、`frontend-loader-template.html`、`readable-builder/`、`readable-regex-metadata.json`、`worldbook.json`
- 有序源码片段：`source/`（head + 20 个 `main/*.js` + tail，以及 `parts.json`）
- 构建脚本：`build-from-parts.cjs`、`build_release.py`
- 验证证据：`evidence/fix8/`（报告、155 条逐条结果、11 组回归结果与脚本、两轮独立复核、集成浏览器与旧存档验证结果、语法/单测/覆盖日志）

重建（需要 Python 3 和 Node.js）：

    cd source-8.2.2.9exp-5
    python -X utf8 build_release.py

`build_release.py` 会先校验 22 个源码片段与 `parts.json`、`game-exp.html` 一致，再生成加载壳与 `frontend.json`。在本机（Windows，Python 3.12.10）从本源码包干净重建出的 `frontend.json` 与 `frontend.html` 和发布文件逐字节一致。不同 zlib 版本下 gzip 压缩流字节可能不同；发布校验会比较除载荷外的字段与加载壳文本，并确认载荷解压出的 HTML 一致。

## 验证

2026-12-19 对最终构建 `game-exp.html`（sha256 `efc926214578cfc3b3f2ef364ad60d49e5f6696c017cba9ef729f7e0807c5a05`）验证：

| 检查 | 结果 |
| --- | --- |
| 语法检查 | 28 个内联 script，0 错误；`parts.json` 与 `game-exp.html` 一致 |
| 正则引擎单元测试 | 60/60 通过 |
| 155 条修复覆盖 | 155/155 有处理结果：154 fixed，1 already_fixed（K-7，经测试确认原已修复，未强改），0 unresolved；17 条高严重度全部落地 |
| 上轮修复回归 | 19/19 通过 |
| 分组回归与独立复核 | 11 组子代理回归、复核追加用例 8/8、两轮独立只读复核发现均已修复并复测；明细见 `evidence/fix8/agent-*`、`review-ab.json`、`review-df.json` |
| 新构建集成浏览器 | 10/10 通过，0 未捕获页面异常：非围栏 XSS 阻断、内置闪烁动画保留、HTML 围栏隔离、日志查看器/属性/物品栏转义、NPC 名称与头像白名单、关系编解码器正常 |
| 旧存档兼容 | 真实 `从1开始的异世界生活` 存档：7200 条日志，内容 SHA-256 保持 `d7448b9b47a4038a9aead68886ccc3e72d759719df7c6c5af0af4255e096e47d`；99 名人物、各非空表计数完整；渲染最近 20 条，发送按钮可用；0 个 pageerror（仅 favicon 404） |
| 源码包重建 | 通过：从本 ZIP 干净重建的 `frontend.json`、`frontend.html` 与发布文件逐字节一致 |

详细字段与哈希见 `verification.json`；修复报告、逐条覆盖结果、测试脚本、结果 JSON 和日志在源码包 `evidence/fix8/`。

验证边界：本次未连接真实 SillyTavern 宿主/外部 AI/图片接口做网络端到端；真实宿主取消、性能弹窗、多主角 Dexie 轮回与更新器真实安装流程建议在有宿主环境时再走一遍。领地校准有意收紧为仅领地/住宅房间家具指令及目标领地白名单；旧自定义成就中无法映射 v81 的条件会标 `legacy_disabled`；头像仅接受 png/jpeg/webp base64 data URL（≤4MB）。

## 回滚

- 回退到上一版本：把 `channels/exp.json` 的 release 改回 `releases/v8.2.2.9exp-4/manifest.json`（exp-4 的 manifestSha256 `35662a2497c198a61ef7ad44fe68ad207027708c03344e55ecb740400c83f9b8`）。
- 回退到旧 exp-5 补丁：将 `releases/v8.2.2.9exp-5/`、`channels/exp.json`、`handoff/v8.2.2.9exp-5/` 与标签 `v8.2.2.9exp-5` 恢复到旧补丁提交 `3418d5216f435573ad07c5507e90b46a3627d32e`。
