# OnceSeen 停更快照

**已废弃。** [ADR 006](docs/decisions.md#adr-006-停止主动开发)记录范围、原因与重启条件。停更前工程基线为 `b90a37c`。本机演示只使用两站合成资料。

## 保留的证据

| 工作 | 最后状态 |
| --- | --- |
| [本机找回](openspec/changes/recall-visited-article/tasks.md) | 7/10。干净账户下的安装、断网与锁屏恢复等[现场验收](docs/roadmap.md#现场验收与独立试用)未完成。未验证日常资料保护和真人收益 |
| [继续查找与原段辨认](openspec/changes/extend-recall-evidence/tasks.md) | 9/9。见[实现与复验](docs/development.md#继续查找与原段复验)和[排序反例](learning/README.md#排第四的文章消失在哪一步) |
| [首轮同机试验](openspec/changes/verify-recall-delivery/tasks.md) | 15/15。仅验证[合成材料与无模型函数](docs/integrations/delivery.md)。主动深搜未实现，无第二轮联调 |

三份清单均保留原状，未同步或归档。勾选数不代表产品验收。

## 直接复跑

- 运行 `.\tools\demo.cmd --evidence`，按[第四篇演示](docs/development.md#从第四篇找回原句)继续到甲站 17，核对 24 日的原段与 29 日的只读参考，打开今天的页面应无高亮。`--first` 仍从空库开始，双击仍对照两版引文。

## 下一步

无开发排期。查证旧结论时先核对[现场](docs/workflow.md#先看现场)与[原始故障](docs/development.md#复跑故障)。未经明确要求不启动演示、试用或联调。
