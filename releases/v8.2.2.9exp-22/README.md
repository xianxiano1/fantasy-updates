# 异界幻想 8.2.2.9exp-22 交接源码

本版继续修变量结算的按需读取：修正可读旧信按名称补读后仍发摘要却标成“已完整展开”的缺陷，并归集变量请求的真实报账字段。未改世界书和正文主流程。

## 本版改动

- **真实原列交付**：点名、按 ID、`findData`、`loadPerson` 与写入复核统一先经 `resolveDetails` 校验。可读旧信只有实际交付原列后才计入完整展开；摘要不再冒充原文。不可读或来自其他角色的隐藏信保持隐藏，不谎报展开。
- **不冒领补读状态**：首轮必需记录不算补读；只有真正交付的补读才进入补读标记、关系扩展和旧信回执。可选资料先独立预览，确认能读取且装得下软预算，接受后才提交交付状态。补读后保留首轮已选历史。
- **真实用量归集**：归一化保留输入、输出、缓存命中、未命中、推理字段，同义别名不重复相加，缺值保留未知。变量请求的持久化用量记录 `settlementId`、`trigger`、`round`、`reason`、`strategy`、`attempt`；新 NPC 能力补齐的附属调用也透传同一跟踪信息。没有新增账单报表或账单对账。
- **未实施的建议**：不做单消息尾追加或追加式补读，不引入本地新规则引擎或 MCP。补读仍是额外上游请求，每次重发完整打包载荷。

## 重建

```powershell
python -X utf8 build_release.py
```

该命令先核对 `source/parts.json` 的分段字节与 SHA-256，再拼装单文件玩法页、生成前端正则包装、更新清单和校验和。

## 验收

- `verification/test-exp22-variable-budget.cjs`：91 项合成预算回归。
- `verification/test-exp22-variable-projection.cjs`：50 项原列交付、隐藏信、可选预览与历史保留回归。
- `verification/test-exp22-usage-telemetry.cjs`：31 项用量规范化与跟踪字段白名单回归。
- `verification/test-exp22-variable-browser.cjs`：106 项隔离浏览器断言、6 个场景；原档只读，IndexedDB 副本，本地合成模型响应。实测本地启发式：自动首轮 47,942；写复核/模型补读次轮 48,167；名称补读次轮 48,190；手动预览 47,531。
- `verification/exp22-release-loader-gate.cjs`：最终发布包真实冷启动与去载荷缓存热启动。
- `verification/exp22-release-updater-gate.cjs`：上一已发布 exp21 真实包内置更新器升级到最终 exp22，含写回、回读、重开、篡改拒绝。
- `verification/exp22-ui-self-updater-gate.cjs`：最终 exp22 包内置更新器通过界面升级到独立派生的完整 exp23 测试包；测试包不发布。
- `verification/exp22-handoff.cjs`：整理最终证据、源码归档并做干净重建逐字节核对。

报告在 `evidence/exp22-*`、`evidence/updater-exp22*`、`evidence/self-updater-exp22-ui*`。没有调用真实计费模型、没有真实 SillyTavern 或实体手机签收；合成 `usage` 只验证归一化与透传，不是实际账单。世界书未改，无需重导；stable 未改。
