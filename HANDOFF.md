# OnceSeen 项目接续

**2026-12-31 · Windows 本机找回、常规包与安装价值验证。** 分支 `feat/verify-recall-delivery`，本地提交，未推送或发布。按[现场检查](docs/workflow.md#先看现场)核对 Git 与 OpenSpec。普通查询保持本机独立，未接真实浏览资料、模型或远端服务。

## 直接复跑

- [从空库记第一篇](docs/development.md#从空库到第一篇文章)用 `.\tools\demo.cmd --first`。允许甲站，等就绪，查“记忆”。回到已开文章刷新一次再查，才应找到。双击 [tools/demo.cmd](tools/demo.cmd) 仍预授两站并暂停，选乙站「对照引文」，只有新版“四类”应高亮。两种演示都使用临时 Chrome 和合成库，先跑演示再做安装试验。
- [本机清单](openspec/changes/recall-visited-article/tasks.md)仍为 7/10，未同步或归档。[本轮证据](docs/development.md#首篇记录撤权与锁屏复验)含 `052c351` 的 29 组回归和 `7e2c3b3` 的新记录提示与常规包复验。准备失败可重试，首次入库后不自动重发查询。撤权先撤卡，原生发包前再核权。主动忘记时直到 Chrome 权限移除才允许重授。[工程案例](learning/README.md#为什么已经允许了刷新后还是搜不到)说明只看库会漏掉什么。独立教材题设仍成立。
- [三方对照](docs/research/product.md#三种工具同题实测)结论不变。两款全文工具在共同语料中找齐了五个可命中的目标地址。曾见漏掉授权前访问，分版能排除跨稿拼句。卸载保留配对，想重装须保留原 Chrome 配置与扩展。沿用 v2 合成库，[成对回退风险](docs/architecture.md#本机怎样从清理中断恢复)仍在。

## 下一步

按[开发顺序](docs/roadmap.md)优先补本机交付证据。

1. 在干净 Windows 普通账户按[独立复验](docs/development.md#独立复验)走原包、开始菜单、断外网通信核查和系统锁屏，查资源增量。[原包手动复验](docs/development.md#回归命令)用 `--manual-lock`，须有人在场。仅见锁定或模拟解锁不能算通过。1.2、3.1 和 3.3 仍待验收，保留 [W01b 首次授权超时](docs/development.md#复跑故障)。
2. 安装价值还缺人能否更快认对版本和原段的[盲测](docs/evaluation.md#计分与决策)。Codex 只读工具另测。真人、扩大数据范围或外发前另核[隐私与清理边界](docs/privacy.md)与授权。
3. [平台首轮试验](docs/integrations/delivery.md)已完成，未同步或归档。保留三次重放中止记录，[Q00 文件占用](docs/development.md#复跑故障)未证实同因。缺维护工时与故障频率，暂停扩量。
