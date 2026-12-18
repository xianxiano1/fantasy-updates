# 异界幻想 8.2.2.9exp-lab.2 修订 2

卡来自类脑社区（类脑ΟΔΥΣΣΕΙΑ）。原作 youyujun233，二创 xianxiano。

`8.2.2.9exp-lab.2` 修订 2 的接手修复版。导入同目录的 `frontend-8.2.2.9exp-lab.2.json`，配套世界书为 `worldbook-8.2.2.9exp-lab.2.json`。本版关闭更新器（`updater: false`）。

## 这版修了什么

- **世界推演**：推理模型把 2048 token 全花在思考上、正文为空时，界面只显示「接口请求失败，请检查连接和模型设置」。
  现在默认 `budget 12000 → 60000`、`maxOutput 2048 → 16384`（旧存档里仍是旧默认值的会在加载时自动迁移），
  并如实提示「推理已耗尽输出额度…请提高国家与地区推演的最大输出 Token」。
- **正文保存**：游玩时间时钟每 5 秒 tick 一次，会让保存事务误判「保存期间存档持续变化」，正文进未保存恢复区。
  冲突比对现在忽略 `v81Playtime` 的时钟派生字段；删除 / 恢复角色的同一类竞态也修了。
- **正则引擎对齐 SillyTavern**（与 8.2.2.9exp-5 同一批）：裸串不默认全局；替换只认编号组、命名组与 `{{match}}`；
  显示规则（markdownOnly）与提示词规则（promptOnly）不再混用；placement 改用酒馆编号 1/2/5/6（旧配置自动迁移）；
  显示深度最新一条为 0；HTML 围栏只认行首；正则编辑器保存保留 `trimStrings`。

详细根因、改动与验证见源码包里的 `接手修复说明.md`，以及本目录 `verification.json`、`verification/final-runs.json`。

## 验证

- 单元测试 75 个文件（node --test 计 555 条）：全过。整轮 73/75 直接通过，另 2 个只是负载下 jsdom 启动超时，单独重跑全过。
- 真实 Chrome 浏览器套件 15 个文件：全过。
- 真 Chrome 探针：发送、编辑保存、时钟竞态均通过。
- 从 `source-8.2.2.9exp-lab.2.zip` 解压到空目录后 `python -B -X utf8 lab-build.py` 重建，产物字节一致，`verify.py` 通过。

## 源码

`source-8.2.2.9exp-lab.2.zip`。解压后在源码根目录执行 `python -X utf8 rebuild.py`（需要 Python 3 和 Node.js 20+，依赖随包）。
输出 `fantasy-feature-test/frontend-lab.json`。

Windows 上 `rebuild.py` 会清掉环境变量导致 Node 启动失败；可在 `fantasy-feature-test` 下直接执行 `python -B -X utf8 lab-build.py`，
再回根目录 `python -B -X utf8 verify.py`。
