# 复核与保存历史交付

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

[OpenSpec 2.5.0](https://github.com/Fission-AI/OpenSpec/releases/tag/v2.5.0) 由[锁文件](../tools/quality/package-lock.json)固定。按[停更快照](../HANDOFF.md)选择原变更，区分现行规格和未归档记录。上例查原现场验收。官方七项技能保留生成状态，升级先在独立工作区比对 `openspec init --tools codex --scope project --language zh-CN --profile core --no-animation` 的结果，核对项目作用域、任务识别与归档。业务约束写在[项目配置](../openspec/config.yaml)。

## 工作如何推进

按[停更决定](decisions.md#adr-006-停止主动开发)限定范围。查证时先固定原版本、题目、合成输入与独立判据，再沿用户入口追到实际落点或持久状态。缺资料时标明哪项无法核实。只读核对不创建新请求，不用今天的复跑覆盖当年的记录。

### 一轮开发做到哪里

没有排期。若明确委托专项维护，先写清需要纠正的行为和失败反例，保留历史限制。关键风险先验，相关修改统一回归并只更新负责该事实的原文。纯编辑无需新建产品提案。任务只勾有证据的项。提交、推送、发布分别核对授权。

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

按[教学技能](../.agents/skills/onceseen-teach/SKILL.md)核对明确指定的案例或勘误。[工程案例](../learning/README.md)保留失败路径与复跑依据，独立教材保留原有题目、讲解与解答。

**本机预览。** 先读学习仓 `AGENTS.md` 和专题 `AUTHORING.md`。只在本轮授权范围内维护 `tech-knowledge/lessons/onceseen/`。改书稿或阅读器后，在该目录用 Node.js 24 和已安装的 Chrome 或 Edge 重建离线页。首行仅在首次准备或锁文件变化时运行。

```powershell
npm.cmd ci --prefix reader --ignore-scripts --no-audit --no-fund
npm.cmd run build --prefix reader
npm.cmd run check --prefix reader
```

构建入口为 `node reader/build.mjs`。检查命令核对 `index.html` 与当前书稿是否一致。打开实际文件抽查改动章节、站内检索、回读链接和折叠答案。再到学习仓根目录执行 `python -B scripts/study.py check`、`git diff --check`、`git status --short -uall`，另查新增文件与被忽略的离线页。备课不改正式课堂进度。

**网站发布。** 学习仓现有 `agentflow-pages.yml` 只部署 AgentFlow 教材。OnceSeen 的本机构建不会更新在线网站。提交、推送、变更发布配置和部署各按本轮明确授权，不能沿用其他课程的授权。若获准发布，先核对部署范围及原课程保留方式，发布后再验证实际网址和版本。

## 两仓怎样交接

历史联调按[原始试验](integrations/delivery.md)中的版本、输入与判据复核。先区分本机授权、转换、验收和平台交付，再记录可共享的最小合成反例。仅在明确授权时复跑，不向邻仓派发工作。

## 借鉴了平台的哪些做法

[平台契约](integrations/agentflow.md#版本与可复现边界)与本仓共享按任务查证据、由反例核验交付的做法。平台的开发计划和发布许可不适用于本仓。
