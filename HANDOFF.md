# OnceSeen 项目接续

**2026-12-31 · Windows 本机找回、常规包与安装价值验证。** 分支 `feat/verify-recall-delivery`，本地提交，未推送或发布。按[现场检查](docs/workflow.md#先看现场)核对 Git 与 OpenSpec。普通查询保持本机独立，未接真实浏览资料、模型或远端服务。

## 直接复跑

- 双击 [tools/demo.cmd](tools/demo.cmd)，选乙站，点「对照引文」。分别打开“三类”和“四类”，只有新版应高亮。临时 Chrome 预授两站，准备后自动暂停记录。真实权限框和常规包重装见[完整回归](docs/development.md#回归命令)。先跑演示再做安装试验。
- [本机清单](openspec/changes/recall-visited-article/tasks.md)仍为 7/10，未同步或归档。`7dacec1` 加入同址引文对照、冲突日期选择、暂停缺口、锁定复核与卸载保护。[实测](docs/development.md#引文对照与重新配对)含 27 组浏览器分段回归，以及常规包卸载保留、同版重装拒绝接管、明确解绑清空后更换配置。原包实报锁定，后续用临时副本模拟解锁和临时菜单。沿用 v2 合成库，[成对回退风险](docs/architecture.md#本机怎样从清理中断恢复)仍在。
- [三方对照](docs/research/product.md#三种工具同题实测)未改变结论。共同语料中有五道题能找到目标地址，两款全文工具都找齐了。曾见漏掉授权前访问，分版能排除跨稿拼句。新增[整周暂停与同毫秒反例](learning/README.md#整周暂停和一个词也没搜到怎样区分)。独立教材只读复核，题设仍成立。

## 下一步

按[开发顺序](docs/roadmap.md)优先补本机交付证据。

1. 在干净 Windows 普通账户按[独立复验](docs/development.md#独立复验)走原包、开始菜单和系统锁屏，查系统通信与资源增量。复查 [W01b 首次授权超时](docs/development.md#复跑故障)。1.2、3.1 和 3.3 仍待验收。
2. 安装价值还缺人能否更快认对版本和原段的[盲测](docs/evaluation.md#计分与决策)。Codex 只读工具另测。真人、扩大数据范围或外发前另核[隐私与清理边界](docs/privacy.md)与授权。
3. [平台首轮试验](docs/integrations/delivery.md)已完成，未同步或归档。保留三次重放中止记录，[Q00 文件占用](docs/development.md#复跑故障)未证实同因。缺维护工时与故障频率，暂停扩量。
