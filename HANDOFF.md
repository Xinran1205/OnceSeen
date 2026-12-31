# OnceSeen 项目接续

**2026-12-31 · Windows 本机找回、常规包与安装价值验证。** 分支 `feat/verify-recall-delivery`，本地提交，未推送或发布。按[现场检查](docs/workflow.md#先看现场)核对 Git 与 OpenSpec。普通查询保持本机独立，未接真实浏览资料、模型或远端服务。

## 直接复跑

- [从空库记第一篇](docs/development.md#从空库到第一篇文章)用 `.\tools\demo.cmd --first`。允许甲站，等就绪，查“记忆”。回到已开文章刷新一次再查，才应找到。双击 [tools/demo.cmd](tools/demo.cmd) 仍预授两站并暂停，选乙站「对照引文」，只有新版“四类”应高亮。两种演示都使用临时 Chrome 和合成库，先跑演示再做安装试验。
- [本机清单](openspec/changes/recall-visited-article/tasks.md)仍为 7/10，未同步或归档。[本轮证据](docs/development.md#首篇记录撤权与锁屏复验)含 `052c351` 的 29 组回归和 `7e2c3b3` 的新记录提示与常规包复验。准备失败可重试，首次入库后不自动重发查询。撤权先撤卡，原生发包前再核权。主动忘记时直到 Chrome 权限移除才允许重授。[工程案例](learning/README.md#为什么已经允许了刷新后还是搜不到)说明只看库会漏掉什么。独立教材题设仍成立。
- [三方对照](docs/research/product.md#三种工具同题实测)结论不变。共同语料中五道有目标的题，两款全文工具都找齐了目标地址。曾见漏掉授权前访问，分版能排除跨稿拼句。卸载保留配对，想重装须保留原 Chrome 配置与扩展。沿用 v2 合成库，[成对回退风险](docs/architecture.md#本机怎样从清理中断恢复)仍在。

## 下一步

按[开发顺序](docs/roadmap.md#下一轮怎样交付)推进。下一次在本仓要求开发，先查 `extend-recall-evidence` 的[任务](openspec/changes/extend-recall-evidence/tasks.md)与现场差异。提案已齐，尚未实施。先复现两项范围提示错误，再从首屏之外找到正确原句，核对同址改稿。以[合成反例](docs/research/retrieval.md#从第四个来源找回原段)和独立新题分开验收。

- **并行现场验收。** [条件与未测项](docs/roadmap.md#现场验收与独立试用)仍保留。原包最近一次 Windows 与 Chrome 都报告锁定，尚缺有人在场的解锁恢复。[手动入口](docs/development.md#回归命令)用 `--manual-lock`。保留 [W01b 超时](docs/development.md#复跑故障)和后续完整复跑记录。
- **平台维持现状。** [首轮试验](docs/integrations/delivery.md)清单已完成，未同步或归档。三次重放中止与 [Q00 文件占用](docs/development.md#复跑故障)未证实同因。缺真实批次损失和维护工时，不扩大接入。
