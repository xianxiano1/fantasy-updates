# 异界幻想 V8.2.2.6exp 交接

基于 8.2.2.5exp 修复管理员诊断卡住整个酒馆的问题。源码包包含构建基线、模块、测试、配套世界书和发布输入。解压后保留三个同级目录。线上预览通道入口为仓库 `channels/exp.json`。

## 构建与验证

```sh
sha256sum -c SHA256SUMS
unzip source-v8.2.2.6exp.zip
cd fantasy-v8.2.2.6exp/fantasy-feature-test
npm ci --ignore-scripts
python3 patch-chapter-summary.py
python3 build-exp.py
python3 run-exp-regression.py
cd ../fantasy-github-release
python3 prepare-exp-release.py
```

`game-confirm.html` 是构建基线，依次生成 `game-summary-fixed.html` 和 `game-exp.html`。导入包在 `assets/v8.2.2.6exp/`，发布文件在 `staging/v8.2.2.6exp/`。打包器遇到不同的已有产物会停止，应先核对并归档旧产物。`build-exp-manifest.json` 记录最终 HTML 和模块摘要；外层 `verification.json` 记录源码包各文件、测试与发布包摘要。

## 诊断实现

- `diagnostic-collector.js` 对主线程证据按 section 分段投影，限制深度、节点和字符串长度，跳过 getter；捕获错误时避免序列化任意大对象。采集支持取消，结束后释放 Worker 和对象 URL。
- `diagnostic-worker.js` 在独立 Worker 中以只读事务读取实际 IndexedDB，扫描日志、检查有限数量快照、读取保留证据并生成格式化 JSON。压缩快照沿用现有 codec；同时限制输入、单次及累计解压大小、验证条数与扫描时间。性能记录只选取最新 16 条。
- DOM 结构检查分段扫描至多 512 个元素；达到上限会记录 `scanComplete: false` 和 `scanStopCode: DOM_SCAN_LIMIT`，报告状态为 `partial`。
- `patch-admin-diagnostics.py` 将上述模块和现有 codec 嵌入前端，转义传输中的美元符号，防止正则替换解释 `$'` 等字符串。诊断界面用 textarea 展示 JSON；复制、下载、同范围重新打开复用报告，手动采集刷新，关闭取消正在执行的任务。
- 报告采用 `schema: fantasy.admin.diagnostics`、`schemaVersion: 3`，包含版本、时间、运行环境、接口状态、API 配置摘要、阶段及耗时、错误码、脱敏异常证据、快照校验及覆盖信息。发生截断、跳过或失败时标记 `partial`，具体范围见 `coverage` 与 `collectionSteps`。世界书正文读取显式标记跳过。
- Worker 不可用或启动失败时输出结构化失败信息；数据库读取保持在 Worker 内。主线程只提供当前运行时的有限证据。
- 沿用 .5 世界书内容查重、绑定保留和角色卡名称同步。条目及设置相同的书可复用，只忽略顶层书名；内容不同则另建空闲名称。名称同步默认勾选，下载前可取消；回退恢复本次更新前状态。

## 联网白名单

- 官方更新是代码执行例外：仅从 `raw.githubusercontent.com/xianxiano1/fantasy-updates/main/` 读取固定通道、版本清单和 `frontend.json` / `worldbook.json`；检查版本路径、文件大小、SHA-256 和固定前端 ID，下载完成后由用户确认安装。
- 前端原有 polygon-clipping 0.15.3 和 html2canvas 1.4.1 固定内嵌随包分发，运行时不从 CDN 下载这两个脚本。构建前核对原始 npm 包完整性与本地文件 SHA-256；完整 MIT 许可及 polygon-clipping 内含的 splaytree 3.1.0 许可同时写入最终前端，来源与摘要见 `vendor-dependencies.json`。酒馆助手自行注入的宿主运行库由宿主提供。
- 统计与排行榜仅访问固定 `fantasy-stats-service.fantasy-xianxiano1.workers.dev` 的指定端点。响应按 JSON 数据处理，未知字段、重复键、重定向、异常类型、超限数据和可疑昵称均拒绝，昵称与更新说明使用文本节点展示。
- Worker 对绕过前端的请求独立执行端点、方法、请求体、字段及身份验证，并在查询环境前限流。公开接口只投影昵称、累计值和版本；写入凭据只授权单个统计环境。
- 快照脚本固定统计源、GitHub 仓库、分支和输出文件，workflow 在运行前核对脚本哈希；GitHub 写入令牌仅提供给最后的发布步骤。固定来源是信任边界，SHA-256 用于核对同次发布的文件一致性。
- `fantasy-stats-service/security-live-results.json` 保存真实云端的非法请求验证，所有 POST 都在业务写入前拒绝；运行 `python3 run-security-regression.py` 可执行本机 Worker / snapshot 测试，并把命令、计数、输出和源码摘要保存至 `test-results.json`。
- `fantasy-github-release/leaderboard/` 保存网页排行榜源码；运行其中的 `node security-tests.mjs` 可复测固定来源、字段/类型/大小/昵称校验、文本渲染和 CSP。`security-test-results.json` 保留 19 项通过记录及源码摘要。

## 验证记录与真实酒馆复测

`final-regression-results.json` 是 18 套回归汇总。`tavern-diagnostic-results.json` 验证诊断期间宿主输入与心跳、报告格式、缓存复制下载、取消及恢复；夹具为 48 条每条约 512 KiB 的快照和 4,000 行错误元数据。`tavern-worldbook-results.json` 验证最终导入 JSON 的真实安装、世界书查重、名称同步及回退。外层 `verification.json` 关联测试脚本、报告、源码与发布包摘要。历史版本报告保留以供追溯，本版已执行检查以 verification 中列出的记录为准。

真实宿主：SillyTavern release 1.19.1（82b64a45c34facbc98ff4b9f33c067d3ccab6a17）、酒馆助手 main 4.12.3（326fb95b5dad16594e8f39bdafe325ee59fbb64f）和独立 ARM64 Chromium。外部库和样式经 Playwright 请求客户端取原始响应，以处理该环境 Chromium 的 CDN 连接阻塞。更新源使用 8.2.2.99exp 夹具；公开统计请求由测试应答。

按 `fantasy-feature-test/RENDER-LAB.md` 准备独立验收酒馆，端口 8018，浏览器 CDP 9225，角色头像键为“异界幻想渲染测试.png”。随后执行：

```sh
cd fantasy-feature-test/browser-driver
npm ci --ignore-scripts
cd ..
python3 verify-diagnostic-repeat.py
node tavern-worldbook-checks.cjs
```

连续复测要求同一最终构建三轮各 14/14 通过、每轮报告小于 300000 bytes、测量期间宿主最大心跳间隔小于 500ms；每轮 JSON、trace、CPU profile 均绑定摘要保留。复测器遇到已有结果会停止，重跑前需核对并归档。计时窗口内通过页面原生按钮点击启动采集，避免测试驱动为 iframe 的大段 srcdoc 属性生成节点预览带来的额外内存分配；仍测量采集、界面更新、取消恢复与压缩快照过程。

脚本使用独立夹具，结束时清理新增数据并恢复初始状态。复测使用专门验收环境。旧版客户端执行首次升级时仍使用其自身更新器；载入 .6 后启用本版诊断与 .5 的查重、名称同步逻辑。

## 常见问题

- Worker 语法错误：比较构建内 workerSource 与实际 iframe 的源码摘要，检查正则替换传输中的美元符号及 HTML 实体解码。
- 报告为 partial：按 `coverage`、`limits`、`collectionSteps` 确认截断、跳过或失败的具体范围；保留原报告供 agent 分析。
- Worker 不可用：核对浏览器 Worker/Blob 支持及 CSP，按报告错误码处理。
- 诊断仍有停顿：区分采集阶段、DOM 显示、宿主输入处理及其他长任务，记录宿主心跳和 CPU 证据。
- 角色名称仍旧：分别核对磁盘、缓存、列表、编辑器及重载后的名称。
- 外部资源加载超时：区分 CDN 请求阻塞与脚本异常。

## 许可与署名

项目许可与完整中文声明见随包 `LICENSE`、`PROJECT-README.md` 及发布仓库 README。卡来自类脑社区（类脑ΟΔΥΣΣΕΙΑ），署名 youyujun233 / xianxiano。保留源文件内原作者、二创与第三方署名，以及 Font Awesome Free 的 CC BY 4.0、JSZip 的 MIT 或 GPLv3 授权声明。
