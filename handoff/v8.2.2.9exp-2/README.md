# 异界幻想 8.2.2.9exp-2 发布说明

## 版本

- 版本号：`8.2.2.9exp-2`
- 通道：`exp`
- 基于上传的 `frontend-8.2.2.9exp-1-full-fix.json` 修改
- 没有改 GitHub 远端（本地构建完成后由发布步骤提交）

## 这次修了什么

### 成就

- 证据校验恢复为：必须是**本轮、当前玩家、AI 正文**里的连续原文，至少 8 个字；空证据、错证据、旧楼层、玩家输入、其他玩家楼层都不能再完成成就。
- 去掉 `award` 里硬编码的 `allowDirect:true`；只有聚合编辑/手动指令的直改模式才跳过剧情证据。
- `update` 带 `completed:true` 不能再被日常剧情 AI 用来直接完成成就。
- `progress` 不再在省略 `targets` 时自动填满全部目标，必须明确指定进度目标。
- `update` 修改奖励时，只有成就已经完成才会发放，修复“没完成也发头衔/技能”。
- 旧版自定义成就没有 `v81Progress` 时，`award`/`progress` 会先初始化，不再报 TypeError。
- `award` 对已有多个目标的成就，会使用该成就自己的目标列表，不再报“进度目标不属于预先定义的名册”。
- 主线写档前同步 `state.achievements` 顶层镜像，修复刷新后本轮新成就丢失。
- 自定义成就管理按当前玩家过滤，避免多人存档里改/删别人的成就。
- 成就导入做字段清洗，管理页改用 DOM `textContent` 渲染，修复导入恶意 JSON 的脚本注入。
- 成就导入补了 archive/state 判空。

### 其他静态分析修复

- 世界推演 `world-detail-2` 提示词里的 `${config.referencePrevious?...}` 改为正常中文说明，不再把 JS 表达式原样发给 AI。
- 存档迁移 `migrateV433_Skills` 的局部标志 `migrationOccurred` 写错成外层 `migrationPerformed`，已修正。
- 内联 Dexie 缺少 `enqueueNativeMicroTask` 定义，改为浏览器原生 `queueMicrotask(e)`。
- 去掉 `scene` 历史过滤里的 `(true)&&` 残留。
- 去掉 `v823VariableReview` 里重复的 `achievements` 键。
- 删除重复的 `autosizeTextarea` 函数声明。

### 手机端首屏性能

`frontend.json` 的 `replaceString` 不再是 5.16M 字符 / 57k 行的完整 HTML，而是一个 **gzip + base64 的离线加载壳**：

- `frontend.json` 1,927,676 字节；完整 HTML 5,538,059 字节。
- 完整 HTML gzip 后 1,442,420 字节，base64 后 1,922,328 字符，作为隐藏 textarea 放在加载壳里。
- 加载壳先显示“正在准备界面…”，再异步 `DecompressionStream('gzip')` 解压，写进**同一个 iframe**。
- 解压结果按版本+SHA-256 存 IndexedDB；后续打开直接读本地缓存。
- **运行时不访问 GitHub**：没挂梯子的用户也能打开；不需要单独拉 `frontend.html`。
- 不改变 `window.parent.TavernHelper` 的同源关系（不是把 iframe `src` 指向远程地址）。
- `frontend.html` 也一起发布，作为完整 HTML 源文件和后续小加载壳方案的基础。

## 发布文件

发布目录 `releases/v8.2.2.9exp-2/`：

- `frontend.json` — 加载壳正则（1,927,676 字节，sha256 `c0f797bb8f518d7eac1686d65f070f8149b155ba01533d8fcba681d53b446805`）
- `frontend.html` — 完整 HTML（5,538,059 字节，sha256 `ea8e6e4bbbc8306dc98f4d99ce6b1ccaff5da332f1000674aa4e6a2fc4e668ab`）
- `worldbook.json` — 原世界书，未改（51 条）
- `manifest.json` — 新版本清单

`channels/exp.json` 最后改为指向 `releases/v8.2.2.9exp-2/manifest.json`。

## 验证

- 28 个内联脚本 Acorn 解析通过，0 语法错误。
- 加载壳 base64 解压后与 `frontend.html` 的 SHA-256 一致。
- 旧更新器版本正则接受 `8.2.2.9exp-2`；不接受 `8.2.2.9-2exp`。
- 公开回归：479/485 通过；4 个失败套件均为已知旧测试/传输误报：
  - `feature-tests` 1 项：旧断言仍要求“混合坏指令整批拒绝”，本版按修复目标改为“单条跳过、其余继续”。
  - `diagnostic-collector-tests` 4 项、`fix-diagnostics-tests` 加载即失败：旧测试用 `JSON.parse` 读 JS 字符串，`\x5f` 不是合法 JSON 转义；单独按 JS 求值后诊断 worker 语法通过。
  - `fix-updater-tests` 1 项：测试比较源码文本，明文传输把标识符转义了；运行逻辑不变。
- `updater-startup-tests` 22/22、`updater-core-tests` 44/44 已通过。
- 成就复现：没证据、错证据、旧楼层、玩家消息、单字证据均被拒绝；`update completed:true` 被拒绝；未完成改奖励不再发；正常有效证据可完成；旧成就 `award` 可正常初始化进度。

## 兼容性/升级说明

- 官方 `main` 的 `channels/exp.json` 目前是 `8.2.2.9exp-1`，带更新器，可以自动收到 `8.2.2.9exp-2`。
- `8.2.2.9exp`（不带 -1）前端里没有 `fantasy-updater-core`，也没有更新器相关代码，**收不到自动更新**；这些用户需要手动导入一次新 `frontend.json`。
- 版本号必须用 `8.2.2.9exp-2`。旧更新器的版本正则是 `^v?(\d+(?:\.\d+){1,4})(?:-?(stable|preview|exp)(?:-v?(\d+))?)?$`，`8.2.2.9-2exp` 会报“版本号格式无效”。
- 上传顺序：先上传 `releases/v8.2.2.9exp-2/` 全部文件，确认 `frontend.json` 可下载，最后改 `channels/exp.json`。这样不会出现 channel 已切但文件还没上传的 404。

## 回滚

上一版 `releases/v8.2.2.9exp-1/` 保留。回滚时把 `channels/exp.json` 恢复为旧内容：

```json
{
  "schemaVersion": 1,
  "channel": "exp",
  "release": {
    "version": "8.2.2.9exp-1",
    "manifest": "releases/v8.2.2.9exp-1/manifest.json",
    "manifestSha256": "77cfbfbbf098f2d071339e654d34dd16b88cb59e8e68672a72576834056a6fbb",
    "page": "https://github.com/xianxiano1/fantasy-updates/releases/tag/v8.2.2.9exp-1"
  }
}
```

## 后续可做

- 8.2.2.9exp-2 用户的更新器已经能读取新版本；下一次可以改成真正的 4KB 小加载壳 + 独立 `frontend.html`，由更新器在更新时把完整 HTML 缓存到 IndexedDB，运行时只读缓存。
- 这次为了兼容旧更新器和无梯子用户，加载壳内嵌 gzip 负载，外层仍有约 1.9MB 文本；比原来的 5.16M 字符/57k 行小很多，但还能继续优化。
- 首屏还可以去掉/延后 Google Fonts `@import`、Font Awesome 同步 CSS 和启动视频；把 html2canvas/polygon-clipping 等非首屏库改成按需加载。
