# 异界幻想 8.2.2.9exp-5 交接

卡来自类脑社区。原作 youyujun233，二创 xianxiano。

## 本版改动

- 修复导入酒馆正则后格式丢失：与酒馆对齐——裸正则不再强制全局；替换串只认 $n、$<name> 和 {{match}}，$'、$` 等按原样保留；补上 trimStrings。
- 修复显示规则和提示词规则混用：显示只跑 markdownOnly，拼提示词只跑 promptOnly。Meowssiah 的「思维链对AI隐藏」恢复生效，AI 历史不再被塞进折叠栏 HTML 的 CSS/JS 文本。
- 对齐深度和 placement 编号：显示深度改成最新一条为 0；placement 改用酒馆的 1/2/5/6，旧配置加载时自动迁移。
- HTML 代码围栏按行首识别，正文里的 ``` 不再把界面截成碎块。
- 正则编辑器保存时保留原有 trimStrings；placement 勾选项和酒馆编号一致。
- 补齐酒馆正则语义：查找表达式支持 substituteRegex 宏替换（RAW / ESCAPED）；替换结果和 trimStrings 也过宏替换；编辑消息保存时按「在编辑时运行」开关处理；用户消息显示也套用 markdownOnly 规则。
- 修复正文嵌入块（iframe）偶尔停在 150px 占位或被裁一半：外部字体、图片拖住加载时也先按内容量高度，随高度变化的内容（如 68vh）会一直量到稳定，并补上边框 2px。

## 发布文件

`releases/v8.2.2.9exp-5/`：

- `frontend.json` — 加载壳正则，1,933,792 字节，sha256 `1c1f606015602127af5f5730c73ec334a592e45ec5a3f97a8ca5617363e4b5fd`
- `frontend.html` — 完整 HTML，5,545,474 字节，sha256 `b4e3cc8ec00e3f98c07015e1f93efd55829ab3e09f3dc10c0361bede1e0c2594`
- `worldbook.json` — 配套世界书，51 条（未改）
- `manifest.json` — 版本清单，sha256 `f5d6db55e4d9523ed7c9cba18ca718afce7dabe7a12b3c4d4a94512aac48fa28`

## 源码包

`source-v8.2.2.9exp-5.zip` 解压后是 `source-8.2.2.9exp-5/`，内含构建输入（game-exp.html、frontend-loader-template.html、readable-builder/、readable-regex-metadata.json）、`build_release.py` 和 `evidence/`。

重建（需要 Python 3 和 Node.js）：

    cd source-8.2.2.9exp-5
    python -X utf8 build_release.py

本机（Windows，zlib 1.3.1）重建出的 `frontend.json` 与发布文件逐字节一致。不同 zlib 版本下 gzip 压缩流字节可能不同；校验会比较除载荷外的字段与加载壳文本，并确认载荷解压出的 HTML 一致。

## 验证

2026-12-18 在无头 Chrome + 本地测试酒馆（127.0.0.1:8000）上重跑：

| 检查 | 结果 |
| --- | --- |
| 语法检查 | 28 个内联 script，0 错误 |
| 正则引擎单元测试 | 52 项全过：flags、替换串 $ 语义、trimStrings、三态、placement、depth 边界、substituteRegex 宏替换、isEdit/runOnEdit |
| v0.86 显示 | 2 个 iframe（446px / 68px，含边框），天气头、摘要、行动选项正常，正文出块 |
| Meowssiah 显示 | 2 个 iframe（59px / 479px）：折叠栏 + 完整神谕面板，正文可见 |
| v0.86 提示词 | 8,092 字，无 CSS，含正文，无 draft 思维链 |
| Meowssiah 提示词 | 8,135 字（改前 52,119 字），无 CSS/折叠栏文本，思维链已隐藏 |
| 回归断言 | 26/26 通过（含 iframe 高度收敛、2px 边框和 ST 宏桥接） |

详细字段与哈希见 `verification.json`，日志、测试脚本和截图在源码包 `evidence/`。

iframe 自动高度这一版一并修了：不再等 `load` 才开始量（外网字体/图片拖住加载时不会停在 150px），随高度变化的 vh 内容会反复量到稳定（带防振荡），并补上边框 2px。

## 回滚

上一版 `releases/v8.2.2.9exp-4/` 保留。回滚时把 `channels/exp.json` 的 release 改回 `releases/v8.2.2.9exp-4/manifest.json`（manifestSha256 `35662a2497c198a61ef7ad44fe68ad207027708c03344e55ecb740400c83f9b8`）。
