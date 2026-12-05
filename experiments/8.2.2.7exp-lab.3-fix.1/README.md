# 异界幻想 8.2.2.7exp-lab.3-fix.1

卡来自类脑社区；原作 youyujun233，二创 xianxiano。原有署名及许可随源码保留。

## 本次修复

- 同步更新解析兼容模块及专项测试，实验室继续沿用既有导入方式。
- 修复地图整图重绘无法关闭、取消后无法重试，以及旧请求覆盖新预览的问题。
- 自动变量逐条结算，合法变更和总结继续保存；失败项在下一正常回合定向补正，同一项不反复提醒。
- 修复“初识”关系解析失败，保留关系描述与双方态度。
- 修复酒馆助手渲染时书信模块加载失败，恢复楼层变量重生成。
- 新信、相关信与重读书信保留全文，已读旧信使用摘要并保留约定、期限和待答问题。

完整前端：frontend-8.2.2.7exp-lab.3-fix.1.json；配套世界书：worldbook-8.2.2.7exp-lab.3-fix.1.json。
酒馆正则中导入本版前端并启用，世界书导入配套文件。
源码：source-8.2.2.7exp-lab.3-fix.1.zip；解压后阅读 README-DELIVERY.md。
本目录保留完整前端封装，不是增量补丁。

verification.json 关联当前 HTML、完整前端、世界书、源码 ZIP 的 SHA-256。
verification/current 是本版最终报告的规范化摘要，每份都验证当前 HTML hash 与零失败；
verification/clean-source-zip-rebuild.json 是从这份交付源码 ZIP 新目录重建的字节一致证明。
verification/history 是历史元数据，不能作为本版验收通过凭据。
SHA256SUMS 覆盖除自身外的本版全部文件：

```sh
sha256sum -c SHA256SUMS
```

许可证、上游署名和构建依赖随源码完整保留。
