# 异界幻想 8.2.2.9exp-17 交接记录

- 检查时间（UTC）：2026-12-21T02:24:48.075Z
- 执行者：Vibe Coder（DeepSeek Harness）
- 最终 `frontend.json` SHA-256：`614ecc98dd59b055c6ce34488244e377bb80b5af7b692b75d5c76a816d08006a`
- 最终加载载荷 HTML SHA-256：`67654b96713cfa560dafc004e3fa6c0e3968f31deca2448399de0678d0842e80`
- 最终 `manifest.json` SHA-256：`e5bb24a3b0e5300411571d5cd82823881fa837bb6c74e4c915c1025b438c1549`
- 最终 `worldbook.json` SHA-256：`0c0a29d82bffcb2a0b2bfb2b7e8d2029ef788fc9526daf4b72d320ef7b062892`（与 exp16 相同，未改，无需重导）
- 最终源码 ZIP SHA-256：`411062832dedb53b56a76a9fc551441d1d39c556f04ebda1559ca8dcefa65478`

## 硬门槛

- A 加载壳：针对最终发布包的 `exp17-release-loader.json` 通过；冷启动与去载荷缓存热启动就绪，标题和版本为 exp17，页面错误 0。
- B 更新器：从 exp16 真实已发布前端包内置更新器起跑，`updater-exp17.json` 与详情均 23/23；发现 → 下载真实 exp17 → 哈希/大小校验 → 写回一个全局正则 → 回读哈希 → 备份 → 重新打开 exp17。篡改包报校验错误。仅隔离 Chromium 与模拟宿主，无真实网络写入。
- 干净重建：从本交接源码归档解到空临时目录执行 `python -X utf8 build_release.py`；9 个生成文件与最终候选逐字节一致，退出码 0，临时目录已删。详见归档内 `evidence/clean-rebuild.json`。

## 实验范围与未签收项

- 五个模块有纯规则、原生导演入口、y_ 解析提交或合成回调测试；这不等同于全部真实界面按钮、真实模型结果分支、跨刷新持久化均已验证。
- 通用合理性预审只用于正文主剧情。真实 API 变量样本确认变量结算未加该预审；最后冻结包未再次调用真实供应商。
- 未在真实 SillyTavern 或实体手机签收。未用用户正式存档试验，原档与压缩包未修改。

## 回滚

保留 exp16 完整旧版文件、旧频道基线与更新器备份。若需回滚，将 `channels/exp.json` 指回 exp16 清单并重装旧包或恢复备份；新版写过的存档不应假定可无损降级。
