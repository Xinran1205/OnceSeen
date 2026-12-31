# OnceSeen 项目接续

**2026-12-31 · 设计评审，等待明确开工。** 工作区有大量未跟踪材料，先按[现场检查](docs/workflow.md#先看现场)核对。当前没有产品代码、安装包或已同步的产品规格。未采集真实数据，未提交、推送或发布。

## 获准后从哪里开始

- 读[产品流程](docs/product.md)、[ADR 003](docs/decisions.md#adr-003-windows-交付方式)和[活动清单](openspec/changes/recall-visited-article/tasks.md)。`recall-visited-article` 从 1.1 开始，先冻结合成题和独立答案。扩展自带 React 整页，复用原生桥连接 Windows 打包 Python 服务，首轮不开本机网页端口。
- [第一段演示](docs/roadmap.md#第一段演示怎样看)到 2.2，先让一篇文章可查、可回、可清。随后完整复验 [W01–W03](docs/evaluation.md#本机入口的拒绝测试)，尤其是断桥期间已撤权再授。尚未验证安装、权限、删除残留和双安装收益。

## 哪些证据可以沿用

- [工程检查](docs/workflow.md#检查覆盖)覆盖结构与样本一致性。产品题均待实跑。[双字查询探针](docs/research/retrieval.md#为什么不能直接启用全文搜索)只测了 SQLite CLI，需在打包运行时复验。
- [AgentFlow 契约](docs/integrations/agentflow.md#版本与可复现边界)已核对 `218afc0` 及远端评审分支，未安装或联调。等本机有独立只读候选后另立对照，主动深搜按[路线](docs/roadmap.md)单独验收。
- [工程案例](learning/README.md)和[独立教材](docs/README.md#学习入口)已对齐首日、同文错引和撤权反例。离线页由书稿生成，Git 忽略。正式课堂与线上网站未变。
