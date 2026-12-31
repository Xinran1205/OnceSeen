---
name: onceseen-agentflow
description: 设计、复核或在获准后验证 OnceSeen 与 AgentFlow Cloud 的 SDK、Worker、任务恢复和 Direct 对照。
---

# 用同一批证据核对两条执行路径

先查[路线](../../../docs/roadmap.md)和[接入契约](../../../docs/integrations/agentflow.md)。首项本机找回独立验收。平台只做封闭核对，禁止 Worker 等待用户、反连设备或接管深搜。模型决策与工具预算另查[逐轮协议](../../../docs/architecture.md#主动深搜的逐轮协议)。

1. **评审只读。** 按[复核索引](../../../docs/integrations/agentflow.md#复核索引)核对邻仓提交、远端可得性、两份打包配置、公开入口和收据校验。区分源码可见、成功安装与实际交付。缺版本就记录差异，不改平台或跨仓导入内部模块。
2. **获准联调后。** 固定版本，仓外隔离安装。同机独立 OnceSeen 应用服务用同批 1～3 条合成候选分两次独立试验。先跑无平台依赖的 Direct，再用真实 SDK、控制服务和已登记 Worker。核对函数相同，空候选零提交。禁用模型和真实资料。
3. **主动造错。** 用[评测](../../../docs/evaluation.md) Q08 让两路同时错引，按原件、访问时间、版本和段落分别判分。按 Q12 与[故障表](../../../docs/integrations/agentflow.md#失联撤权与迟到)测错版、丢回信、失联、撤权与旧库回退。有编号用 `get`，`resume` 会再次 POST，可能首次受理。未决禁止换键或改道重跑。
4. **交付证据。** 分开记录试验、步骤、请求与平台提交键、Run、尝试、发布编号的关联。按[验收条件](../../../docs/integrations/agentflow.md#首次联调的判定)报告版本、平台终态、业务判断、恢复成本和副本清理。平台问题只整理最小合成复现，另行评审。
