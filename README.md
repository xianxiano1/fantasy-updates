# 异界幻想更新源

当前预览包：**异界幻想 8.2.2.4exp**。

## 许可证

本仓库中由发布者有权授权的项目内容采用 **CC BY-NC 4.0**。非商业自用可修改，自用时无需额外署名。商业使用须另行取得权利人许可。[许可证全文](LICENSE)

对外分享原版或修改版时，必须注明《异界幻想》和许可证，标注 **卡来自类脑社区**（类脑ΟΔΥΣΣΕΙΑ），并署名 **youyujun233** 或 **xianxiano**，任选其一。分享修改版时，标明改动。[类脑社区](https://discord.gg/odysseia) · [项目来源](https://github.com/xianxiano1/fantasy-updates)

> 《异界幻想》 · xianxiano · [卡来自类脑社区](https://discord.gg/odysseia) · [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/deed.zh-hans)

第三方内容沿用各自的许可及署名要求。

## 下载

- [前端正则 JSON](releases/v8.2.2.4exp/frontend.json)
- [配套世界书 JSON](releases/v8.2.2.4exp/worldbook.json)
- [版本与文件校验信息](releases/v8.2.2.4exp/manifest.json)
- [SHA-256 校验文件](releases/v8.2.2.4exp/SHA256SUMS)

## 安装与更新

1. 首次安装时，在酒馆导入配套世界书和前端正则 JSON，启用前端脚本。
2. 游戏的“版本与更新”可选择正式版（stable）或预览版（exp），检查、下载并确认安装。
3. 联网方式可在设置中开启或关闭。部分联网功能（更新、公开统计）可能需要 VPN 才能使用。

## 本版内容

- 修复导入后变更 ID 的前端在更新列表中找不到的问题。
- 安装更新时同步前端正则名称。
- 新增同步角色卡名称选项。

## 源码与交接

- [8.2.2.4exp 源码包、构建步骤和常见问题](handoff/v8.2.2.4exp/)

## 公开统计

首次同意后填写的昵称固定；环境数和打开次数从本版开始计，历史游玩时长沿用。拒绝联网时关闭更新检查和公开统计请求，之后可在设置重新开启。

- 在“游玩时间统计”顶部选择“冒险时光榜”，按累计时长或打开次数查看排名、搜索昵称和翻页；默认页为“我的统计”。
- [公开统计快照](statistics.json)
- 快照由 Cloudflare 服务汇总，并由 GitHub Actions 每 5 分钟尝试更新；可在 Actions 查看实际刷新结果。

## 发布通道

[exp](channels/exp.json) 指向当前预览包。[stable](channels/stable.json) 在正式版发布前保持空通道。

配套世界书共 51 条，文件内原名为“异界幻想世界书 V8.2.1exp”。
