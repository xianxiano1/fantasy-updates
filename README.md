# 异界幻想更新源

当前预览包：**异界幻想 8.2.2.9exp-5**。

## 更新公告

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

升级说明：已装 exp-2/exp-3/exp-4 的可直接走更新器；更早版本请手动导入一次 frontend.json。本版是对 8.2.2.9exp-5 的同版本补丁：之前已导入过旧 exp-5 的，请重新手动导入一次 frontend.json（更新器按版本号判断，不会提示同版本更新）。

## 许可证

本仓库中由发布者有权授权的项目内容采用标准 **CC BY-NC 4.0**。完整标准文本见根目录 [LICENSE](LICENSE)，官方许可文本见 [Creative Commons BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/legalcode.txt)。该标准许可仅适用于发布者有权授权的内容。非商业自用可修改，自用无需额外署名；对外分享时请保留原有署名与来源信息，并依标准许可履行署名条件。

下方是项目使用声明与维护者公开承诺，不替代或修改标准许可；此前已有效授出的许可继续有效。

### 项目使用声明与维护者承诺

```text
异界幻想非商业使用许可及全面禁止商用承诺
版本 1.0 · 2026-12-03

一、适用范围

本许可适用于本项目中发布者拥有相应权利、有权按本许可授权的内容。第三方内容沿用各自的许可和署名要求；发布者不代替第三方处分其权利。

本文件为项目自定义许可及发布维护者的公开承诺。此前已依 CC BY-NC 4.0 有效授出的许可继续有效，其原文保存在 licenses/CC-BY-NC-4.0-legacy.txt。已授出的权利不因本次变更而被追溯撤销。本许可的使用及分享条件仅适用于按本许可授权的内容，不向此前已有效授出的 CC BY-NC 4.0 许可追加条件；旧授权材料的使用及署名仍按原许可条件执行。

二、允许的非商业使用

在遵守本许可的前提下，允许免费进行非商业使用、复制、修改和分享。非商业自用可修改，自用时无需额外署名。

本许可在所涉著作权及类似权利的存续期内适用，为全球性、免许可费、非独占的许可。遵守本许可的人可持续依本许可使用相应内容。

三、全面禁止商用

本项目及其修改版禁止用于商业目的，包括销售、收费分发、付费访问、收费托管、广告变现，以及捆绑到付费产品或服务中获利等。

禁止商用规则适用于所有主体。原作者、权利人、发布者、维护者、贡献者或普通使用者的身份，均不构成本项目规则中的商用例外。本项目不提供另行商业授权的例外。

项目发布维护者 xianxiano（包括其本人）公开承诺：不将本项目或其修改版用于商业目的，不以权利人、发布者或维护者身份为自身或他人开设商业使用的例外。

四、分享时的署名与来源

对外分享原版或修改版时，必须：

1. 注明《异界幻想》和本许可，附本许可全文或有效链接。
2. 标注“卡来自类脑社区”（类脑ΟΔΥΣΣΕΙΑ）。
3. 署名 youyujun233 或 xianxiano，任选其一。
4. 分享修改版时标明改动，并保留已有的必要版权、来源、许可及第三方署名信息。

类脑社区：https://discord.gg/odysseia
项目来源：https://github.com/xianxiano1/fantasy-updates

五、违约与恢复

违反本许可时，违约者依据本许可取得的许可权利自动终止。自发现违约起三十日内完成纠正的，相关许可权利自动恢复；也可由有权许可者明确恢复。恢复许可不影响对既有违约依法追究责任。

六、权利边界

法律允许无需取得许可的使用、适用的法定例外及限制，不受本文件缩减。未明确授予的权利仍由各权利人保留；本许可不授予商标、专利、人格、隐私等其他权利，也不表示原作者或发布者对修改版的背书。

发布维护者的禁商用承诺表达其对自身的公开约束，不构成著作权转让。若需永久限制著作权人自身商业利用或另行授权的法定权利，应另行作出具备相应法律效力的安排，不能仅依本文件宣称该等权利已被永久消灭。

七、免责与解释

在法律允许的范围内，项目内容按现状提供，不作适销性、特定用途适用性、无侵权或无错误等保证；提供者不承担因使用本项目产生的损失责任。法律不允许排除或限制的责任除外。

个别条款无效或不可执行时，在法律允许范围内作最小必要调整，其余条款继续适用。本许可不要求使用者放弃依法不能放弃的权利。
```

## 下载

- [完整前端正则 JSON](releases/v8.2.2.9exp-5/frontend.json)
- [配套世界书](releases/v8.2.2.9exp-5/worldbook.json)
- [版本信息](releases/v8.2.2.9exp-5/manifest.json)
- [源码与验证](handoff/v8.2.2.9exp-5/README.md)
- [Release](https://github.com/xianxiano1/fantasy-updates/releases/tag/v8.2.2.9exp-5)
- [lab 非编码版](https://github.com/xianxiano1/fantasy-updates/tree/experiment/laboratory-v1/experiments/8.2.2.9exp-lab.1)
- [酒馆 HTML 兼容性验收工具包](tools/tavern-html-check/README.md)

## 历史版本

### 8.2.2.9exp-4

- 修复进入存档后右侧紫色竖条：去掉打包时残留在 HTML 末尾的 Markdown 围栏，避免它变成 iframe body 的文本节点，把游戏面板挤窄约 10px。
- 修复手机/全屏下加载壳高度只有 150px、内容被裁切：保留 TavernHelper 的 overflow:hidden、iframe 高度和视口变量，恢复 --TH-viewport-height。
- 修复变量 AI 看不到现有自定义成就数据：提示词附带当前玩家可管理的自定义成就（id、名称、owner、品质、描述、条件、奖励、完成状态、进度 key），补读请求也携带。
- 修复手动导入后更新器找不到前端正则：识别 nohighlight 代码围栏和带 -N 的版本标题，正则 id 变了也能找到。
- 保留成就证据校验、写档镜像和导入安全修复；手机端使用 gzip 加载壳 + IndexedDB 缓存，不访问 GitHub。

### 8.2.2.9exp-3

- 修复手动导入后更新器找不到前端正则：识别 nohighlight 代码围栏和带 -N 的版本标题。
- 修复成就证据校验与成就导入/管理的越权与脚本注入问题；修复主线写档时 achievements 顶层镜像漏同步。
- 手机端首屏改为异步加载：gzip 加载壳 + IndexedDB 缓存，不访问 GitHub；修复提示词、存档迁移和内联 Dexie 问题。

### 8.2.2.9exp-2

- 修复成就证据校验：只认本轮、本人、AI 正文的连续原文（至少 8 字）；修复 update 直接完成成就、改奖励提前发放、旧成就进度报错。
- 修复主线写档时 achievements 顶层镜像漏同步；修复成就导入/管理的越权与脚本注入问题。
- 手机端首屏改为异步加载：正则里只放 gzip 压缩的加载壳，完整界面解压后注入同一个 iframe，不访问 GitHub；解压结果缓存到 IndexedDB。
- 修复世界推演提示词中的未求值表达式、存档技能迁移标志写错变量、内联 Dexie 缺少 microtask 函数。

### 8.2.2.9exp-1

- 换为非编码版。

### 8.2.2.8exp-1

- 修复旧存档文书变量新增、更新、状态与删除的执行问题。
- 任务只记录奖励和进度；提交按钮加入交接意图，实际报酬由变量AI按正文用普通指令结算并更新任务状态。
- 变量失败按条记录并在后续正常回合定向补正，合法变量、正文与总结继续保存。
- 修复前台存档计时：后台与退出停计，本地显示各存档时长，联网统计仅发送账号累计。
- 修复酒馆助手中的书信脚本加载，兼容旧更新器的下载和校验。
- 附真实旧存档副本验收、公开回归与实际源码ZIP重建证据。



### 8.2.2.7exp

- [8.2.2.7exp 前端正则 JSON](releases/v8.2.2.7exp/frontend.json)
- [8.2.2.7exp 配套世界书 JSON](releases/v8.2.2.7exp/worldbook.json)
- [8.2.2.7exp 版本与文件校验信息](releases/v8.2.2.7exp/manifest.json)
- [8.2.2.7exp SHA-256 校验文件](releases/v8.2.2.7exp/SHA256SUMS)

- 旧统计昵称可以更换或撤回，重新启用时沿用累计次数和游玩时长。
- 世界书查重优先检查配套书，单本无关世界书读取失败时继续处理。
- 管理员诊断新增错误和耗时摘要，按楼层和请求定位失败步骤，优先校验最新快照。
- 非流式加载动画居中显示，统计小字移至右下方。
- 备份页改为单层滚动，整理手机上的按钮。正文配色可以用当前正文试色。


各版本的前端与世界书均独立保留；下表的“前端”和“世界书”可直接下载 JSON，Release 页面也提供版本化附件。

| 版本 | 本版变化与状态 | 下载 |
| --- | --- | --- |
| 8.2.2.6exp | 管理员诊断移到 Worker，更新统计和外部资源校验。历史预览版。 | [前端](releases/v8.2.2.6exp/frontend.json) · [世界书](releases/v8.2.2.6exp/worldbook.json) · [源码](handoff/v8.2.2.6exp) · [Release](https://github.com/xianxiano1/fantasy-updates/releases/tag/v8.2.2.6exp) |
| 8.2.2.5exp | 世界书按内容查重复用，保留原书与绑定；修复角色卡名称刷新。历史预览版。 | [前端](releases/v8.2.2.5exp/frontend.json) · [世界书](releases/v8.2.2.5exp/worldbook.json) · [源码](handoff/v8.2.2.5exp) · [Release](https://github.com/xianxiano1/fantasy-updates/releases/tag/v8.2.2.5exp) |
| 8.2.2.4exp | 修复重新导入后前端 ID 改变导致安装列表为空；新增名称同步选项。历史预览版。 | [前端](releases/v8.2.2.4exp/frontend.json) · [世界书](releases/v8.2.2.4exp/worldbook.json) · [源码](handoff/v8.2.2.4exp) · [Release](https://github.com/xianxiano1/fantasy-updates/releases/tag/v8.2.2.4exp) |
| 8.2.2.3exp | 增强安装回读、世界书按版本导入、变量上下文与总结等待。已知重新导入后可能找不到安装位置，后续版本已修复。 | [前端](releases/v8.2.2.3exp/frontend.json) · [世界书](releases/v8.2.2.3exp/worldbook.json) · [归档](handoff/v8.2.2.3exp) · [Release](https://github.com/xianxiano1/fantasy-updates/releases/tag/v8.2.2.3exp) |
| 8.2.2.2exp | 加入更新通道、可选公开统计、冒险时光榜、章节总结等待与性能证据。历史预览版。 | [前端](releases/v8.2.2.2exp/frontend.json) · [世界书](releases/v8.2.2.2exp/worldbook.json) · [源码](handoff/v8.2.2.2exp) · [Release](https://github.com/xianxiano1/fantasy-updates/releases/tag/v8.2.2.2exp) |
| 8.2.2.1-preview-v4 | 预览确认修正版 V4，后续更新的构建基线。 | [前端](releases/v8.2.2.1-preview-v4/frontend.json) · [世界书](releases/v8.2.2.1-preview-v4/worldbook.json) · [Release](https://github.com/xianxiano1/fantasy-updates/releases/tag/v8.2.2.1-preview-v4) |

## 安装与更新

1. 首次安装时，在酒馆导入配套世界书和前端正则 JSON，启用前端脚本。
2. 游戏的“版本与更新”可选择正式版（stable）或预览版（exp），检查、下载并确认安装。
3. 联网方式可在设置中开启或关闭。部分联网功能（更新、公开统计）可能需要 VPN 才能使用。

## 本版内容

见上方 [更新公告](#更新公告)。

## 源码与交接

每个新版本均在 `handoff/v版本号/` 保存对应源码包、接手说明、验证记录和 SHA-256 校验文件；发布检查会核对当前通道的接手材料。

- [8.2.2.9exp-5 源码包、构建步骤和验证记录](handoff/v8.2.2.9exp-5/)
- [8.2.2.9exp-4 源码包、构建步骤和验证记录](handoff/v8.2.2.9exp-4/)
- [8.2.2.9exp-3 源码包与补齐的交接说明](handoff/v8.2.2.9exp-3/)
- [8.2.2.7exp 源码包、构建步骤和验证记录](handoff/v8.2.2.7exp/)
- [8.2.2.6exp 源码包、构建步骤和验证记录](handoff/v8.2.2.6exp/)
- [8.2.2.5exp 源码包、构建步骤和常见问题](handoff/v8.2.2.5exp/)

## 公开统计

公开统计的处理范围、公开方式与撤回操作见下方隐私说明。

- 在“游玩时间统计”顶部选择“冒险时光榜”，按累计时长或打开次数查看排名、搜索昵称和翻页；默认页为“我的统计”。
- [网页排行榜](https://xianxiano1.github.io/fantasy-updates/)：直接读取固定统计服务，显示昵称、累计时长和打开次数，支持昵称搜索和手机浏览。
- [公开统计快照](statistics.json)
- 快照由 Cloudflare 服务汇总，并由 GitHub Actions 每 5 分钟尝试更新；可在 Actions 查看实际刷新结果。

## 隐私

不要求提供真实姓名、手机号、邮箱等真实身份信息。联网统计需经同意；昵称、游玩统计、随机环境标识及网络请求的处理范围、公开方式和撤回说明见 [隐私说明](PRIVACY.md)。

## 发布通道

[exp](channels/exp.json) 指向当前预览包。[stable](channels/stable.json) 在正式版发布前保持空通道。

配套世界书共 51 条，文件内原名为“异界幻想世界书 V8.2.1exp”。
