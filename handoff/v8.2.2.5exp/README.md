# 异界幻想 V8.2.2.5exp 交接

基于 8.2.2.4exp，加入世界书查重并修复角色卡名称刷新。源码包包含构建基线、模块、测试、配套世界书和打包输入。解压后保留三个同级目录。线上发布入口为仓库 `channels/exp.json`。

## 构建与验证

```sh
sha256sum -c SHA256SUMS
unzip source-v8.2.2.5exp.zip
cd fantasy-v8.2.2.5exp/fantasy-feature-test
npm ci --ignore-scripts
python3 patch-chapter-summary.py
python3 build-exp.py
python3 run-exp-regression.py
cd ../fantasy-github-release
python3 prepare-exp-release.py
```

`game-confirm.html` 是构建基线，依次生成 `game-summary-fixed.html` 和 `game-exp.html`。导入包在 `assets/v8.2.2.5exp/`，发布文件在 `staging/v8.2.2.5exp/`。打包器遇到不同的已有产物会停止，应先检查并归档旧产物再重建。`build-exp-manifest.json` 记录最终 HTML 和模块摘要；`verification.json` 记录源码包每个文件及发布包的摘要。

## 本版实现

- `updater-core.js` 扫描完整世界书名称列表，严格比较全部条目、uid、元数据与设置，仅忽略顶层 `name`。对象字段排列不影响比较。发现相同内容即复用；不存在相同内容时使用新版名称及空闲后缀另建。确认安装前再次核对待复用书；安装和回退沿用原有绑定；回退仅清理本次新增且仍与安装内容一致的书。
- `updater-tavern.js` 识别全局、角色和预设中的前端，兼容导入后重新分配的 ID。角色卡改名通过 `/api/characters/merge-attributes` 同时更新 `name` 与 `data.name`，回读后调用宿主 `getCharacters()` 刷新列表及编辑器。头像键继续定位角色和聊天。
- `updater-ui.js` 的“同步角色卡名称”默认勾选，下载前可取消。取消时沿用自定义名；回退恢复该次更新前名称。安装后另行手动修改的名称沿用手动值。
- 从 .4 首次升 .5 由 .4 更新器执行，完整查重和本版名称选项从加载 .5 后生效。已有配套书时，首次升级可取消“额外导入配套世界书”。希望立即使用新版改名功能时可直接导入 .5 前端，再执行之后的更新。

## 验证记录与真实酒馆复测

`final-regression-results.json` 为当前构建的完整回归结果，`tavern-worldbook-results.json` 为真实酒馆记录。外层 `verification.json` 逐项核对测试脚本、报告、源码和发布包的摘要。

真实验收使用工作区 SillyTavern release 1.19.1（82b64a45c34facbc98ff4b9f33c067d3ccab6a17）、酒馆助手 main 4.12.3（326fb95b5dad16594e8f39bdafe325ee59fbb64f）和独立 ARM64 Chromium，视口 430×932。通过真实宿主世界书/角色卡/正则 API 及更新页按钮执行；更新源使用仅供测试的 8.2.2.99exp 清单，统计请求由测试应答。外部库和样式经 Playwright 请求客户端取原始响应，以处理此环境 Chromium 的 CDN 连接阻塞。

复测需按 `fantasy-feature-test/RENDER-LAB.md` 准备官方酒馆及酒馆助手，在独立浏览器打开 8018 并开放 CDP 9225，测试角色名为“异界幻想渲染测试”。然后：

```sh
cd fantasy-feature-test/browser-driver
npm ci --ignore-scripts
cd ..
node tavern-worldbook-checks.cjs
```

脚本创建独立夹具并在结束时恢复初始正则、角色名，清理本次新增书。测试前应使用专门验收环境。历史 `tavern-*.cjs` 保留以便追溯；本版实际执行范围以两个汇总报告为准。

## 常见问题

- 内联 JS 解析失败：检查宿主 HTML 实体解码前后是否改变引号和尖括号，分别解析并实测启动。
- 启用 EJS 后卡加载：检查脚本字符串是否被识别为模板标签；用启用 EJS 的宿主确认。
- 重生成确认后停顿：检查确认到首个请求的耗时及请求次数，备份范围须由执行操作明确传入。
- 更新列表空白：检查本地 ID、内容识别与候选版本；用本地导入的角色正则复测。
- 角色卡写盘后仍显示旧名：检查宿主刷新接口是否执行，分别核对磁盘、缓存、列表、编辑器及页面重载后的名称。
- 启动超时：先区分外部 CDN 请求阻塞与脚本异常，再看管理员诊断的失败阶段和主线程长任务。

## 许可与署名

项目许可与完整中文声明见随包 `LICENSE`、`PROJECT-README.md` 及发布仓库 README。卡来自类脑社区（类脑ΟΔΥΣΣΕΙΑ），署名 youyujun233 / xianxiano。保留源文件内原作者、二创与第三方署名，以及 Font Awesome Free 的 CC BY 4.0、JSZip 的 MIT 或 GPLv3 授权声明。
