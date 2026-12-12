# 酒馆 HTML 兼容性验收工具包

用途：检测前端 HTML 经过 **SillyTavern 的正则替换、Markdown 自动修正、HTML 净化和代码块提取，再由 TavernHelper（酒馆助手）渲染为 iframe** 后，脚本、样式、页面结构是否损坏，以及页面按钮能否继续操作。

本目录完整保存用户指定的 2026-12-12 工具包：原有 **114 个文件**逐字节保留，包含检查脚本、固定参考输入、最终 exp/lab 前端、旧版失败反例、原始报告及截图。新增本说明与 `PUBLICATION-SHA256SUMS` 方便浏览和核对。

- [原工具说明](delivery-analysis/tavern-html-check/README.md)
- [验收标准流程](delivery-analysis/tavern-html-check/验收标准流程.md)
- [本轮验收报告](验收报告.md)
- [最终验收记录](reports/final-acceptance.json)
- [人工复测与截图核对记录](reports/manual-review.json)

## 运行环境

需要 Node.js 20 或更新版本、已安装依赖的 SillyTavern 和 TavernHelper。真实宿主测试另需 Chromium 与 playwright-core。本次记录环境为 SillyTavern 1.19.1、TavernHelper 4.13.0、Chromium 159，使用 430 × 932 手机视口。酒馆助手安装还需保留源码 `src` 和可运行的前端构建文件。

先在 `delivery-analysis/tavern-html-check` 目录执行：

```sh
npm ci --ignore-scripts --no-audit --no-fund
```

以下命令均从本目录（`tools/tavern-html-check`）运行。将 `/path/to/...` 替换成本机实际位置。

## 完整验收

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

每个输入对应一个 `--reference`，顺序一致。检查器会覆盖 Markdown 自动修正的开启/关闭，并在独立测试酒馆中分别测试助手的 srcdoc、Blob 两种模式，操作设置和创建页面、追加消息、重新渲染及刷新，记录输入指纹、异常、耗时和截图。真实测试会启动专用宿主及浏览器，结束时清理它创建的进程和测试数据。

完整运行结束后检查输出目录的 `acceptance.json`。`automatedPassed` 表示自动检查结果；`finalAccepted` 初始为 false，需要结合实际运行结果及截图另行记录最终复测判定。

## 离线定位和自测

完整命令添加 `--offline` 可只检查正则替换、Markdown、JavaScript/CSS/HTML 等价性及助手转换。此时不需要浏览器参数。

```sh
node delivery-analysis/tavern-html-check/check.cjs \
  --host-root /path/to/SillyTavern \
  --offline \
  --reference references/exp-original.json \
  --reference references/lab-original.json \
  --out my-offline-check \
  frontends/exp-fixed.json \
  frontends/lab-fixed.json
```

```sh
TAVERN_ROOT=/path/to/SillyTavern node delivery-analysis/tavern-html-check/self-test.cjs
```

旧问题输入是 `fixtures/broken-original-frontend.json`，对应失败记录见 `reports/broken-original/`；它应被检查器拦截。最终修正版在 `frontends/`，与这次验收记录中的输入哈希一致。

## 文件与结论范围

- `frontends/`：当轮最终可导入的 exp、lab 非编码版。
- `references/`：固定已发布参考输入。
- `delivery-analysis/`：构建脚本、Markdown 兼容模块和完整检查器。
- `reports/`：离线及真实宿主结果、旧失败反例、截图和 OCR 核对证据。
- `SHA256SUMS`：原工具包 113 个其余文件的校验值；本文件保持原样。
- `PUBLICATION-SHA256SUMS`：本目录所有其他文件的发布校验值。

检查结果针对已记录的宿主/助手版本和输入哈希，覆盖 HTML 传输、渲染与上述交互。更换输入、宿主版本或助手配置后应重新运行；完整游玩和联网模型生成需对应业务验收。

包内 `.private/real-upgrade-8229-inputs/8.2.2.9exp-frontend.json` 是构建脚本原路径所需的**已公开版本前端参考副本**，与 `references/exp-original.json` 相同。保留该相对路径可直接复现原构建。

原始压缩包 SHA-256：`ac9a36fa84770d469fc06bb5a915e5b0776b42c5eae5469dc130920e3a73140b`。
