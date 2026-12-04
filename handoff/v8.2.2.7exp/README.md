# 异界幻想 8.2.2.7exp 交接

## 构建

解压后保留 `fantasy-feature-test`、`fantasy-github-release`、`fantasy-stats-service` 三个目录的相对位置。

```sh
sha256sum -c SHA256SUMS
unzip source-v8.2.2.7exp.zip
cd fantasy-v8.2.2.7exp/fantasy-feature-test
npm ci --ignore-scripts
python3 patch-chapter-summary.py
python3 build-exp.py
python3 verify-clean-rebuild.py
python3 run-exp-regression.py
cd ../fantasy-github-release
python3 prepare-exp-release.py
```

编辑 `build-exp.py` 或各模块，最终前端为 `game-exp.html`。打包器从 8.2.2.1 预览 V4 的导入 JSON 换入最终 HTML。导入文件在 `assets/v8.2.2.7exp/`。打包时如发现同版本已有不同文件，先核对并归档旧产物。配套世界书沿用 51 条。

## 常见故障

- 导入后卡在加载。先看开发者工具中第一条脚本异常，核对实际 iframe 与构建版的 HTML 摘要。不要只查导入 JSON 能否解析。正则替换会解释特殊的美元符号，内联 Worker 传输仍需保留现有转义。酒馆 EJS 扩展也可能把脚本里的标签字面量当模板。
- iframe 自身已就绪但酒馆界面转圈。核对酒馆及助手版本、消息渲染和外部资源加载。测试脚本使用隔离角色和聊天。不要直接在玩家聊天里执行安装和回退验收。
- 管理员诊断卡住。存档、快照和 JSON 序列化应在 Worker 内。打开后优先看 `diagnosis`，按楼层、角色、请求 ID 和时间回查原始记录。操作总耗时包含等待，判断主线程卡顿时看长任务和帧间隔。超限项见 `diagnosis.coverageGaps`，快照跳过样例见 `snapshotStorage.recentSkipped`。
- 诊断里找不到失败。确认采集发生在故障之后，检查报告的存档与玩家及资源覆盖。当前报告保留有限的历史，并只能标注采到的证据。
- 更新器找不到当前前端。先确认使用局部还是全局正则，核对宿主的正则 ID、规则名与来源。用真实酒馆检查写入及回读、刷新后的角色名和回退结果。
- 更新脚本报附件接口错误。发布版本使用仓库 `releases/v版本号/`、`handoff/v版本号/` 和 `channels/exp.json`，三处文件摘要应对应同一构建。

## 验证

`verification.json` 关联源码包、发布包和验证结果。核心回归在 `final-regression-results.json`，真实宿主在 `tavern-worldbook-results.json`。浏览器测试使用独立的 SillyTavern 1.19.1、酒馆助手 4.12.3 和 Chromium。

在隔离酒馆运行 `node tavern-worldbook-checks.cjs --release-smoke` 可复测发布包启动、真实世界书安装和恢复。完整路径记录在 `tavern-worldbook-full-run.json`，9 项功能检查通过，浏览器零异常断言收到酒馆自身 AI Horde 状态接口的 500 响应引发的异常。独立重现见 `tavern-host-network-check.log`。快速复测使用固定的酒馆状态应答，真实正则和世界书接口照常执行。

卡来自类脑社区。署名 youyujun233 / xianxiano。许可见随包 LICENSE 与 PROJECT-README。
