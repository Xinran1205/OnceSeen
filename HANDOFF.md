# OnceSeen 项目接续

**2026-12-31 · Windows 本机找回、常规包与安装价值验证。** 分支 `feat/verify-recall-delivery`，本地提交，未推送或发布。按[现场检查](docs/workflow.md#先看现场)核对 Git 与 OpenSpec。普通查询保持本机独立，未接真实浏览资料、模型或远端服务。

## 直接复跑

- 双击 [tools/demo.cmd](tools/demo.cmd)，按[说明](docs/development.md)选择乙站、切换同址的“三类”和“四类”，点回原页核对高亮。临时 Chrome 预授两站，准备后自动暂停记录。真实权限框另见[完整回归](docs/development.md#回归命令)。先跑演示再做安装试验。
- [本机清单](openspec/changes/recall-visited-article/tasks.md) 7/10，未同步或归档。`106c177` 支持逐版回源和按站查找，收紧扩展资源策略。`b881a26` 在卸载前检查占用。[26 组浏览器回归及常规包整链](docs/development.md#分版查找与安装对照)通过。原包报告锁定，后续在临时扩展副本模拟解锁，维护使用临时菜单。沿用 v2 合成库，旧版无自动迁移，[成对回退风险](docs/architecture.md#本机怎样从清理中断恢复)仍在。
- `4c090f0` 完成[三方合成对照](docs/research/product.md#三种工具同题实测)。共同语料中五道有目标的题，两款全文工具都找全了地址。曾见漏掉授权前访问，分版则排除了跨稿拼句。新增[工程案例](learning/README.md#两句话都搜得到能证明它们同时出现过吗)。独立教材只读复核，安装价值判断题仍成立，后续可在获准时补新反例。

## 下一步

按[开发顺序](docs/roadmap.md)优先补本机交付证据。

1. 在干净 Windows 普通账户按[独立复验](docs/development.md#独立复验)走原包、开始菜单和系统锁屏，查系统通信与资源增量。1.2、3.1 和 3.3 仍待验收。
2. 安装价值还缺人能否更快认对版本和原段的[盲测](docs/evaluation.md#计分与决策)。Codex 只读工具另测。真人、扩大数据范围或外发前另核[隐私与清理边界](docs/privacy.md)与授权。
3. [平台首轮试验](docs/integrations/delivery.md)已完成，未同步或归档。保留三次重放中止记录，[Q00 文件占用](docs/development.md#复跑故障)未证实同因。缺维护工时与故障频率，暂停扩量。
