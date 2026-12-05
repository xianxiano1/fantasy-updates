# 异界幻想 8.2.2.7exp-lab.3-fix.2

卡来自类脑社区。原作 youyujun233，二创 xianxiano。源码包附有原许可。

基于 GitHub 实验分支提交 `b897298751d2fe8f2c45b1911e32991bf8287441` 的 lab.3-fix.1。

- 移除章节剧情的制作、推进和提示词注入。
- 支线按原有人物、地点或状态条件发现，由玩家接受或谢绝。
- 旧内容包导入时读取支线、素材与图库。旧存档已有的章节记录继续留在原档数据中。

从 `fantasy-feature-test` 运行 `python3 lab-build.py` 可重建导入 JSON 和完整 HTML。
酒馆正则使用构建生成的 `frontend-lab.json`。
