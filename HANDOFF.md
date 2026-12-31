# OnceSeen 项目接续

**2026-12-31 · Windows 本机继续查找与辨认历史原段已交付。** 分支 `feat/verify-recall-delivery`，仅本地提交。接手先按[现场检查](docs/workflow.md#先看现场)核对差异。[extend-recall-evidence](openspec/changes/extend-recall-evidence/tasks.md) 9/9，未同步或归档。仍只用两站合成资料，普通搜索独立本机运行。

## 直接复跑

- 运行 `.\tools\demo.cmd --evidence`，按[第四篇演示](docs/development.md#从第四篇找回原句)继续到甲站 17，核对 24 日的原段与 29 日的只读参考，打开今天的页面应无高亮。`--first` 仍从空库开始，双击仍对照两版引文。
- [实现与复验](docs/development.md#继续查找与原段复验)见 `c82231c`，133 项 Python、89 项扩展、30 组浏览器回归及三个演示自检通过。常规原包两次实报解锁，重启、维护、重装和重新配对通过，均未替换空闲信号。保留 v2 库，旧包回退只验过隔离服务。[工程案例](learning/README.md#排第四的文章消失在哪一步)补入排序反例。独立教材原有题设与答案仍成立，未改学习仓。

## 下一步

- **当前做本机 A。** 按[应用步骤 1.1、1.2](docs/roadmap.md#下一轮怎样交付)另提变更。先复跑 [H4、H5](docs/research/retrieval.md#同分先看正文能否减少翻页)。先让人看到第三段除冰方法，再验证同文重访时如何按日期指对访问。保留现有排序，另留新题。
- **并行做 Windows 现场。** [原清单](openspec/changes/recall-visited-article/tasks.md)仍为 7/10。按[步骤 1.3](docs/roadmap.md#现场验收与独立试用)补干净账户、真实菜单、断网、手动锁屏恢复和独立验收，复核[后台重启后迟到的核实页面](docs/privacy.md#本机界面防护)。未验证真人收益和日常资料保护。保留[历史复跑故障](docs/development.md#复跑故障)。
- **联调停点。** [首轮同机试验](docs/integrations/delivery.md)已完成。原生深搜还未实施，缺实际后台批次损失和恢复负担，未启用[第二轮对照](docs/roadmap.md#怎样比较执行路径)。两仓互不等待。
