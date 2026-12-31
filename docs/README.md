# OnceSeen 阅读地图

## 当前设计基线

按问题查停更前的证据与限制。项目状态见[停更决定](decisions.md#adr-006-停止主动开发)。

| 要判断什么 | 从这里查 |
| --- | --- |
| 怎样跑演示、构建、测试和卸载 | [Windows 开发与试验](development.md) |
| 谁需要、能找什么、何时停止 | [用户流程](product.md) · [历史路线](roadmap.md) |
| 哪些已确认，为什么这样选 | [决策与改判条件](decisions.md) |
| 本机实现与未实施的深搜怎样分工 | [部署与查询](architecture.md) · [逐轮协议和预算](architecture.md#主动深搜的逐轮协议) |
| 撤权、断桥和删除有何区别 | [授权与副本生命周期](privacy.md) |
| 怎样证明找对，何时拒收 | [评测和计分](evaluation.md) · [合成底稿](evaluation/fixture.yaml) |
| 平台实际能力、安装与恢复 | [AgentFlow 契约与复跑](integrations/agentflow.md) · [首轮双路实测](integrations/delivery.md) · [未开展的对照](roadmap.md#怎样比较执行路径) · [批次判分](evaluation.md#后台批次怎样验收) |
| 最后验证到哪里 | [短交接](../HANDOFF.md) · [协作约定](../AGENTS.md) · [工作流](workflow.md) |

**本机找回分开验收。** [继续查找与辨认原段](../openspec/changes/extend-recall-evidence/tasks.md)见[桌面演示](development.md#从第四篇找回原句)、[排序取舍](research/retrieval.md#同分先看正文能否减少翻页)与[未解决的反例](roadmap.md#下一轮怎样交付)。已有本机能力与现场验收沿用原变更。[提案](../openspec/changes/recall-visited-article/proposal.md)定范围，[场景](../openspec/changes/recall-visited-article/specs/article-recall/spec.md)定可见行为，[设计](../openspec/changes/recall-visited-article/design.md)说明实现边界，[任务](../openspec/changes/recall-visited-article/tasks.md)记录每步交付。

[首轮联调提案](../openspec/changes/verify-recall-delivery/proposal.md)中的“尚未实施”记录提案时点。实际范围查[清单](../openspec/changes/verify-recall-delivery/tasks.md)，成功、提前中止和未测项见上表首轮实测。

## 研究依据

- [产品与竞品](research/product.md)含 [Chrome 历史、全文扩展和曾见的同题实测](research/product.md#三种工具同题实测)，分开看授权前损失和版本辨认。
- [Windows 与采集](research/windows.md)从权限证据追到安装、本机页面、配对、升级与断桥清除。
- [检索与记忆](research/retrieval.md)含双字查询探针、索引、模型与成本算例。
- [Agent 运行与端云](research/runtime.md)比较单一规划循环的部署方式、状态恢复与推理预算。

文章按核查日记录外部事实。来源变更时只更新受影响的判断，保留原决定的证据和失效原因。

## 学习入口

**追查一个工程问题**，从[本仓案例](../learning/README.md)开始。引文正确、地址正确，为什么仍不能标记“已定位”？按现象找到合成题、设计依据和复跑原文，区分已测依赖与待验产品行为。

**练习独立设计与验收**，打开同级 `tech-knowledge/lessons/onceseen/` 的《凭几个细节找回原文》。从 `README.md` 导航，读 `00-source.md` 追查错链，在 `LAB.md` 独立判断首日授权和改稿，读 `01-install.md` 权衡双安装成本。去 `JOURNAL.md` 看哪些证据改变了判断。`ROUTE.md` 给出完整学习路线。

可直接读书稿，或打开该目录生成的离线单文件 `index.html`。该文件由本机构建，Git 忽略它。缺文件时见[重建和检查步骤](workflow.md#工程案例与独立教材)。无需私人资料，缺学习仓也能单独检查工程。
