# 异界幻想前端验收工具

用于检查酒馆正则前端经过 Markdown、HTML 净化、代码块提取和酒馆助手 iframe 渲染后，内容是否完整、页面是否可操作。具体通过条件见同目录的「验收标准流程.md」。

## 环境

- Node.js 20 或更新版本。
- 安装依赖的 SillyTavern；本次使用 1.19.1。
- 该酒馆中已安装酒馆助手，并保留其 src 目录和可运行的前端构建文件。
- 真实验收另需 Chromium 和 playwright-core。

在本目录安装检查器依赖：

```sh
npm ci --ignore-scripts --no-audit --no-fund
```

工具从 --host-root 指定的酒馆安装目录加载其真实依赖和处理函数。可以通过 --browser 指定 Chromium 可执行文件、通过 --playwright 指定 playwright-core 的模块路径。

## 完整检查

在工具包根目录执行，下列路径按本机位置替换：

```sh
node delivery-analysis/tavern-html-check/check.cjs \
  --host-root /path/to/SillyTavern \
  --browser /path/to/chrome \
  --playwright /path/to/playwright-core \
  --reference references/exp-original.json \
  --reference references/lab-original.json \
  --out my-acceptance \
  frontends/exp-fixed.json \
  frontends/lab-fixed.json
```

每个输入对应一个 --reference，顺序一致。入口测试消息默认为 youyujun233，其他前端可用 --message 指定。

完整检查先对两种自动修正 Markdown 设置执行隔离处理，再启动独立酒馆、全新测试数据和专用浏览器。隔离配置将酒馆首次安装向导标记为已完成；脚本先载入真实宿主模块，再用同步条件等待 settingsReady 与 APP_READY 均就绪，并记录实际助手设置，才导入测试正则。冷启动最多等待 180 秒，页面单次处理仍使用 5 秒门槛。分别测试 srcdoc、Blob；点击系统设置和创建流程，关闭并再次打开，追加普通消息，重新渲染并刷新。结束时停止本次启动的进程并清理测试数据。

报告记录最终输入的 SHA-256、环境和源码指纹、阶段耗时、异常、截图及操作结果。窄屏测试按实际聊天滚动使按钮进入可见区域，再执行普通点击；每个关键页面保存滚动到顶部、底部的真实宿主视口截图，并记录聊天区域与 iframe 坐标。automatedPassed 表示自动检查结果；finalAccepted 初始为 false，由负责交付的 AI 查看真实运行结果与截图后，在独立复测记录中作最终判定。本次最终报告对最终两版输入重新执行完整检查；若后续仅重跑真实酒馆阶段，工具包内的合并脚本可在逐项核对输入与宿主、助手源码指纹后合并报告，并保留原始报告指纹。

## 离线定位

在完整命令中添加 --offline，可定位正则、Markdown、HTML、样式和助手转换问题。--timeout-ms 默认 7000，控制文字处理阶段的独立超时；AST 等分析阶段使用另设预算。真实页面格式处理超过 5000 毫秒失败，超过 1000 毫秒记录性能提示。

CSS 按选择器和值的结构比较；允许 calc() 乘号附近不影响语义的空格变化，同时保持字符串内容、数值及选择器关系。助手的视口高度转换以同一助手处理原始 HTML 的结果为参考。

## 检查器自测

```sh
TAVERN_ROOT=/path/to/SillyTavern \
  node delivery-analysis/tavern-html-check/self-test.cjs
```

自测涵盖正常处理、代码块符号实体还原、Markdown 开关、捕获组、宏、HTML 实体、代码围栏、JavaScript 变化、CSS 选择器和值、HTML 标识，以及正则回溯超时。故意损坏的样本应被拒绝，正确样本应通过。实际卡死旧文件的检查结果另存于 reports/broken-original/，对应旧输入位于 fixtures/broken-original-frontend.json。

## 本次交付布局

- frontends/：两版可导入前端，与单独交付文件的 SHA-256 相同。
- references/：本次固定的已发布参考 JSON。
- delivery-analysis/：明文构建脚本、Markdown 兼容模块及本检查器。
- reports/：完整验收结果、检查器自测、旧版失败证据及最终复测记录。
- SHA256SUMS：工具包内文件的校验清单。

构建脚本检查固定输入的 SHA-256、解出的 HTML SHA-256 和脚本 AST；保留正则元数据，生成 nohighlight 代码块。JavaScript 使用语法级特殊字符转义，CSS 使用注释配平；剩余的星号和下划线写成 HTML 字符实体，由酒馆代码块处理正常还原，使自动修正无需为每个格式符号反复重建整条长消息。HTML 显示字符也使用等价实体。最终前端直接包含可读源码。

工具包另保留构建脚本原有的两个输入路径，可在工具包根目录重建：

```sh
TAVERN_ROOT=/path/to/SillyTavern \
  FRONTEND_OUTPUT_DIR=./rebuilt \
  node delivery-analysis/build-plain-frontends-20261212.cjs
```

重建脚本校验固定输入指纹，并在目标文件已存在且内容不同的情况下停止。
