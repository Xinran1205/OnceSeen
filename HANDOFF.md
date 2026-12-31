# OnceSeen 项目接续

**2026-12-31 · Windows 本机找回，第二轮开发。** 分支 `feat/recall-visited-article`，已按授权做本地提交，未推送或发布。按[现场检查](docs/workflow.md#先看现场)核对 Git 与 OpenSpec。仍然只用隔离合成资料，未接真实站点、模型或云服务。

## 直接复跑

- 本机已准备依赖和测试包时，双击 [tools/demo.cmd](tools/demo.cmd)。演示用临时 Chrome 和独立库。普通搜索优先上周，也可切换到只看上周，打开后核对原段。演示会预授两站，权限验收请跑 [完整回归](docs/development.md#回归命令)。不要先安装常规包。
- [活动清单](openspec/changes/recall-visited-article/tasks.md)已完成 1.1、1.3、2.1–2.3、3.2，现行规格尚未同步。先看[实测与替代条件](docs/development.md#这轮实际验证了什么)。新建合成库采用 v2，旧版不自动迁移。单库错配会拒绝接入，整套回退仍可能找回旧记录。见[恢复协议](docs/architecture.md#本机怎样从清理中断恢复)。
- [工程案例](learning/README.md)新增误检和单库回退。独立教材 `JOURNAL.md#library-generation` 收录 `762c159` 与 `5e5ae38` 对照，已重建[本机阅读页](docs/README.md#学习入口)。未改正式进度、其他课程或部署。

## 下一轮优先顺序

1. 用干净的 Windows 普通账户或隔离虚拟机完成 1.2、3.1。把常规包安装、真实配对、Chrome 设置撤权、第二配置、开始菜单清除、系统锁屏与冻结恢复、卸载串起来。核对本机通信和资源增量。当前开发机验证的是各个环节。
2. [W01–W03](docs/evaluation.md#本机入口的拒绝测试)保留恢复与撤权反例。开发机可并行处理[索引内容损坏但行数相同](docs/research/retrieval.md)时的诊断，测成本和误报。扩到真实资料前另验[隐私与清理边界](docs/privacy.md)。3.3 独立复跑和 4.1 安装价值比较仍待做。
3. [平台交付对照](openspec/changes/verify-recall-delivery/proposal.md)仅已提案，按[接入契约](docs/integrations/agentflow.md)独立启动。前次只读核对平台 `218afc0`，实施前重查。未构建、安装或联调。普通搜索保持离线独立。后续深搜另验。
