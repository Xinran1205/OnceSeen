# OnceSeen 项目接续

**2026-12-31 · Windows 本机找回、常规包与安装价值验证。** 分支 `feat/verify-recall-delivery`，本地提交，未推送或发布。按[现场检查](docs/workflow.md#先看现场)核对 Git 与 OpenSpec。普通查询保持本机独立，未接真实浏览资料、模型或远端服务。

## 直接复跑

- 本机已准备依赖和测试包时，双击 [tools/demo.cmd](tools/demo.cmd)。演示用临时 Chrome 和独立库。普通搜索优先上周，也可切换到只看上周，打开后核对原段。演示会预授两站，权限验收请跑 [完整回归](docs/development.md#回归命令)。不要先安装常规包。
- [活动清单](openspec/changes/recall-visited-article/tasks.md)仍为 6/10，未同步或归档。`d9ce7c2` 区分索引遗漏和原文损坏，按已确认的站点修复，冻结页释放旧结果。[25 组浏览器回归](docs/development.md#校验撤权与恢复实测)通过，含真实设置撤权和标签冻结。沿用 v2 合成库，旧版无自动迁移，[成对回退风险](docs/architecture.md#本机怎样从清理中断恢复)仍在。
- `6e7eb24` 串通常规包安装到卸载。原包收到锁定信号后拒绝配对。后续用临时扩展副本模拟解锁、隔离桌面配对、临时菜单快捷方式维护。[四题对照](docs/research/product.md#同一份合成访问的历史页对照)中，只有本机搜索命中正文独有词，只有 Chrome 历史找回授权前访问。
- [工程案例](learning/README.md#只查到一篇转载能断言另一篇没记下来吗)新增 Q12b/c。独立教材只读复核，安装价值题的判断仍成立。下次获准修订时可更新 `JOURNAL.md` 中双字检索和重授的实测依据。

## 下一步

按[开发顺序](docs/roadmap.md)优先补本机交付证据。

1. 在干净 Windows 普通账户按[独立复验](docs/development.md#独立复验)走原包、开始菜单和系统锁屏，查系统通信与资源增量。1.2、3.1 和 3.3 仍待验收。
2. 4.1 增加可用全文扩展与相同可见语料对照。合成样本不能判断日常收益。扩大数据范围前另核[隐私与清理边界](docs/privacy.md)与授权。
3. [平台首轮试验](docs/integrations/delivery.md)已完成，未同步或归档。保留三次重放中止的记录，本轮 [Q00 文件占用](docs/development.md#复跑故障)未证实同因。缺维护工时与故障频率，暂停扩量。
