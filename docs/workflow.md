# 从需求到可以复查的交付

## 先看现场

在根目录用 PowerShell 执行 `git status -sb` 和 `git rev-parse HEAD`，核对分支、改动与未跟踪目录。按[本地检查](../README.md#本地检查)准备锁定工具并看 `status`，新会话无需重新初始化。验证环境 Node 24.15.0、npm 11.12.1，最低版本未测。只在任务涉及邻仓时核对其提交与工作区。

```powershell
$env:OPENSPEC_TELEMETRY = '0'
$env:Path = "$(Resolve-Path 'tools/quality/node_modules/.bin');$env:Path"
openspec.cmd --version
openspec.cmd list --specs
openspec.cmd list --json
openspec.cmd status --change recall-visited-article
openspec.cmd validate recall-visited-article --strict --no-interactive
```

[OpenSpec 2.5.0](https://github.com/Fission-AI/OpenSpec/releases/tag/v2.5.0) 由[锁文件](../tools/quality/package-lock.json)固定。先核对现行规格和活动变更，再按[交接](../HANDOFF.md#下一步)选择名称。上例查原现场验收，新增行为另提变更。官方七项技能保留生成状态，升级先在独立工作区比对 `openspec init --tools codex --scope project --language zh-CN --profile core --no-animation` 的结果，核对项目作用域、任务识别与归档。业务约束写在[项目配置](../openspec/config.yaml)。

## 工作如何推进

1. **定结果。** 对照[路线](roadmap.md)与[决定](decisions.md)。写出用户当前卡在哪一步、可用替代和一条错误实现也可能通过的例子。会改变权限、成本或数据格式的决定，查版本与证据，交代退出代价。
2. **定范围。** `openspec/specs/` 是验收后同步的现行契约，未归档变更先看状态。一个提案一个可验收结果。场景写行为和拒绝后的副作用，设计写职责与回退，清单按依赖排序。纯编辑或工具维护无需虚构产品提案。联调先标明[所处阶段](roadmap.md)，核对这轮要改变的决定与授权，保留前一轮原判据。
3. **先写独立判据。** 获准实施后，从合成输入和预期开始。让错引、撤权后迟到或删除复活的坏例子确实失败，再接通最短用户流程。逐段验证，修复后保留原断言，并对整轮差异做回归。
4. **独立复核。** 从用户入口跟到实际落点或持久状态。检查是否只看返回码、两路共用错误答案、漏掉未采集和超时。报告位置、影响、复现、预期与实际。不能用模拟覆盖真实边界。
5. **交接。** 更新事实原文与图，复核[教材影响](#工程案例与独立教材)。清单只勾有证据的项。验收后按授权同步与归档，并改好活动变更链接。提交、推送、发布分别核对授权。

### 一轮开发做到哪里

按[路线](roadmap.md)选择一个用户能走完的流程，先查其提案、场景、设计和未完成任务。清单分组用于确定依赖，在已授权范围内可连续完成相关项。原行为有误时先按原判据修复，新增行为按对应提案验收。尚无同步规格时合读活动变更，不把后续功能塞进原清单，也不用新演示抵扣原有现场验收。等待现场、独立验收人或外部授权时，标明缺口与继续条件，推进不依赖它的工作。

- **验证随风险安排。** 先复现关键错误，授权、原件关联、删除和不可逆副作用在依赖它们之前验证。普通交互按一条可走通的路径集成，阶段末按累计影响统一回归。复用同一构建和条件下已有结果，修复后重验受影响路径。
- **控制重复投入。** 优先扩充能揭露错误的现有例题。新增驱动前说明原有入口漏掉什么，以及结果会改变哪个决定。缺少真人或系统现场时，重复模拟不能关闭缺口。连续两轮围绕同一设施时，先核对用户多完成了哪一步，再决定是否继续。
- **回看开发精力。** 跨多轮可参考产品交互 45%、检索与原生能力 25%、关键验证 20%、调研复核与知识沉淀 10%。仅供发现偏向，不按行数、提交、Token 或单轮配额计分。优先保护可信度，不能为比例削减必要验证或提前引入模型。

## 检查覆盖

```powershell
$env:OPENSPEC_TELEMETRY = '0'
npm.cmd run check --prefix tools/quality
git diff --check
git diff --cached --check
git status --short -uall
```

- [检查脚本](../tools/quality/check.mjs)用 Git 清单包含新增未忽略文件，解析 YAML、Markdown 文件链接、图片、标题片段及技能名称和描述。[反例测试](../tools/quality/check.test.mjs)覆盖中文与重复标题、目录层级、大小写、坏链接、YAML 重复键和技能名错配。[样本检查](../tools/quality/fixture.test.mjs)另查事件、版本、相对时间、隐藏答案和平台示例能否互相对应。当前仅支持项目内文件及常见 Markdown 标题，不验证外部网址、原始 HTML、复杂标题渲染、图形布局、内容真伪和脱敏。仓外资料使用仓库名、相对位置或已核对的公开链接。
- OpenSpec doctor 与严格校验检查项目关系和规格结构。材料齐全、任务已勾、行为验收、平台交付、用户实际受益分别取证。Git diff 不含未跟踪文件，需按清单另查编码、敏感信息、行尾与意外产物。检查失败修原问题，不降规则。
- 本机主路径要用实际扩展、薄桥、安装包中的 Python 服务和 React 页面测试。先跑[本机入口反例](evaluation.md#本机入口的拒绝测试)，再查[权限、删除与恢复](privacy.md#删除怎样验收)。证明关闭独立应用服务后仍能搜，确认失去本机授权后不能搜。没有运行入口时记录未测。暂未建立远端 CI。
- 分别按[深搜对照](evaluation.md#云端判断与受限补搜)、[首轮交付](integrations/agentflow.md#首次联调的判定)或[后台批次](evaluation.md#后台批次怎样验收)验收。标明模拟、同机真实进程或真实远端，三者证据不可互代。

## 工程案例与独立教材

每轮开发按[教学技能](../.agents/skills/onceseen-teach/SKILL.md)复核同一目标下的累计变化。先查[工程案例](../learning/README.md)能否定位新的失败或改判，再查独立教材的题设、解释、练习和答案是否仍成立。分别报告改了哪里，或检查过什么、为何不改。若仅修复了复跑命令，工程原文需要更新，读者的判断题可能仍成立。

**本机预览。** 先读学习仓 `AGENTS.md` 和专题 `AUTHORING.md`。只在本轮授权范围内维护 `tech-knowledge/lessons/onceseen/`。改书稿或阅读器后，在该目录用 Node.js 24 和已安装的 Chrome 或 Edge 重建离线页。首行仅在首次准备或锁文件变化时运行。

```powershell
npm.cmd ci --prefix reader --ignore-scripts --no-audit --no-fund
npm.cmd run build --prefix reader
npm.cmd run check --prefix reader
```

构建入口为 `node reader/build.mjs`。检查命令核对 `index.html` 与当前书稿是否一致。打开实际文件抽查改动章节、站内检索、回读链接和折叠答案。再到学习仓根目录执行 `python -B scripts/study.py check`、`git diff --check`、`git status --short -uall`，另查新增文件与被忽略的离线页。备课不改正式课堂进度。

**网站发布。** 学习仓现有 `agentflow-pages.yml` 只部署 AgentFlow 教材。OnceSeen 的本机构建不会更新在线网站。提交、推送、变更发布配置和部署各按本轮明确授权，不能沿用其他课程的授权。若获准发布，先核对部署范围及原课程保留方式，发布后再验证实际网址和版本。

## 两仓怎样交接

两仓各自维护[路线](roadmap.md)。交接时写明仓库和步骤名称，区分原生深搜、首轮交付与有条件的后台批次。核对双方当次实际版本、未提交差异和证据来源，保留历史试验固定版本。相邻仓库缺失时继续独立工作。

本仓保存合成复现与判分依据。先排除本机授权、输入、转换、验收与计时问题。发现平台问题只交可共享的最小复现、实际影响、预期与观察差异和复验条件。平台仓独立判断是否修改。本仓收到候选修复后，在授权范围内用原反例复验，并查 Direct 和普通查询能否独立工作。缺版本、原始记录或复验授权就保留未验证项，继续本机工作。

## 借鉴了平台的哪些做法

参考 [AgentFlow-Cloud](integrations/agentflow.md#版本与可复现边界) 的 `AGENTS.md`、`HANDOFF.md` 和 `docs/workflow.md`，只保留一个路线入口和短交接。沿用 `docs/trace.md` 和 `agentflow-spec-review` 中从故障追到验收的做法，目前直接在任务引用题号，不另建覆盖矩阵。参照 `learning/README.md` 与 `agentflow-teach` 区分工程证据和教学推导。平台的发布许可、开发节奏、调度与多租户设施均不继承。
