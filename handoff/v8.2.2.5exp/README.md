# 异界幻想 v8.2.2.5exp 接手说明

本目录对应 **8.2.2.5exp**。源码包、测试记录与发布清单属于同一个构建。今后每次发版，都在 `handoff/v版本号/` 同步放入源码包、接手说明、验证记录和 SHA-256 校验文件。

## 文件

- [源码包](source-v8.2.2.5exp.zip)：前端基线、模块、构建脚本、测试、配套世界书、统计服务参考源码及最小打包模板。
- [验证记录](verification.json)：282 项回归、9 项 Chromium 隐私测试及本版摘要。
- [校验文件](SHA256SUMS)。源码包内另有 `SOURCE-SHA256SUMS`，可逐项校验解压内容。
- [导入与发布文件](../../releases/v8.2.2.5exp/)。

## 构建与验证

```sh
sha256sum -c SHA256SUMS
unzip source-v8.2.2.5exp.zip
cd fantasy-v8.2.2.5exp
sha256sum -c SOURCE-SHA256SUMS
cd fantasy-feature-test
npm ci --ignore-scripts
python3 patch-chapter-summary.py
python3 build-exp.py
python3 run-exp-regression.py
cd browser-driver
npm ci --ignore-scripts
cd ..
CHROMIUM_PATH=/path/to/chrome node privacy-browser-tests.cjs
cd ../fantasy-github-release
python3 prepare-exp-release.py
```

Node.js 24 与 Python 3.12 已验证。浏览器测试使用独立 Chromium，`CHROMIUM_PATH` 填本机浏览器可执行文件。测试拦截第三方资源和统计响应，检查真实浏览器的请求发起、持久化及冷暖启动，不会向线上统计服务写入测试数据。基础游戏功能由回归测试覆盖。

`game-confirm.html` 为构建基线；`patch-chapter-summary.py` 生成中间文件，`build-exp.py` 生成带隐私启动页的 `game-exp.html`。`privacy-policy.md` 是随包内嵌的协议，须与发布仓库 `PRIVACY.md` 一致。打包输入中保留旧版前端模板供精准替换，配套世界书保持 51 条。

## 本版改动与入口

- `privacy-bootstrap.js` 只读取本地隐私选择；游戏 HTML 以 JSON 数据保存，首次待选择或拒绝时不解析游戏和外部资源。同意后才写入并启动游戏。
- `updater-consent.js` 展示随包协议全文及同意、拒绝、重新选择和撤回入口。拒绝后停留在离线启动页；首次填写的公开昵称沿用。
- `updater-startup.js` 使用协议版本 1、设置 schema 3；旧环境需重新确认。发送前重读选择，状态切换取消在途任务，页面停止后阻止后台发送；跨窗口通过 BroadcastChannel 通知重读及重载。
- `updater-ui.js` 保留“版本与更新”，游戏中关闭联网后重新载入离线启动页。撤回会单独发删除请求，成功后清除本地统计身份；仅切离线会保留已有公开记录。
- `build-exp.py` 同时转义 JSON 载荷的尖括号和 `&`，避免宿主 HTML 实体解码或 EJS 在同意前识别到游戏资源或模板标签。
- 根 `LICENSE` 是标准 CC BY-NC 4.0；中文项目声明与维护者承诺全文位于仓库 README 的代码块。

## 每次发版的接手归档

1. 更新构建版本及相关断言，完成回归与浏览器验收。
2. 运行 `prepare-exp-release.py`，核对版本、摘要和世界书条数。
3. 将 staging 内本版本的 `releases/` 和 `channels/exp.json` 同步到发布仓库；按既定规则维护正式通道及首页。
4. 在发布仓库更新 README、PRIVACY.md、LICENSE 后运行：

```sh
python3 prepare-handoff.py --repo /path/to/fantasy-updates
```

5. 将 `handoff/v8.2.2.5exp/`、发布文件、exp 指针及本次文档一起提交，再创建对应 prerelease；下载线上文件核对摘要。仓库 `Verify versioned release handoff` 会检查当前通道对应的源码包、接手说明、测试证据和摘要是否齐全。

## 接手注意

游戏逻辑回归会解包内部游戏 HTML，隐私门控另由 `privacy-browser-tests.cjs` 验证。旧酒馆验收脚本保留为实验记录，若复用必须先处理新的隐私启动页，再等待 `v81.ready`。本版执行了独立 Chromium 与窄屏几何检查；未进行手机屏幕操作或本版真实酒馆端到端重验。截图已保存于执行工作区，未作人工视觉审查。

离线开关约束本前端，宿主酒馆、其他扩展及浏览器各自的请求适用其自身设置。统计服务当前使用 DELETE 删除记录，尚无服务端撤回标记；客户端取消不能保证已到达服务端的迟到写入不会重建记录，仍在线的旧版本环境也可能再次上报。删除记录不能清除 Git 历史或第三方副本。细节见 [隐私说明](../../PRIVACY.md)。统计服务和快照文件中的 `8.2.2.2exp` 为既有数据格式标识，勿随前端版本机械替换。

授权、来源及转载署名见 [仓库 README](../../README.md#许可证)。
