# OnceSeen · 曾见

> “上周有篇文章讲 Agent 长期记忆，里面有张分类图。叫什么来着？”

今天看到的转载和上周那一页可能逐字相同。**OnceSeen 想帮你凭几个细节找回当时打开的文章，尽量回到记得的那一段。** 先看当时的站点、日期和原句。今天原页改了，就把旧记录和现在能核实的内容分开。

**Windows 本机原型已能用两个合成站点演示。** [准备与复跑](docs/development.md)后双击 [tools/demo.cmd](tools/demo.cmd)，选择乙站 `beta.test`，切换同一网址下的两条时间，看原句怎样从“三类”变成“四类”。点开旧版，检查曾见会不会把今天的段落认成旧原文。关闭完整搜索页即结束。没有接入日常浏览历史、真实站点或模型。安装试验包尚未签名、未发布。

## 日常使用的目标

1. 在 Windows 安装本机程序和 Chrome 扩展，配对后逐站选择。只记以后新打开、在前台显示的受支持公开文章。安装前的历史无法补找。
2. 在扩展弹窗查本站，或打开完整搜索页查所有有效来源。普通搜索留在电脑上。权限与连接有效时断外网仍能搜。点击才访问原站，原段能唯一核实时才定位。
3. 可暂停、忘记本站、按日期清除或全部清空。暂停时仍可打开原文核对位置，记录不会续期。清浏览器历史不会清掉独立副本。扩展断开时不能查，仍能从 Windows 清除。

只输入“图”或“上周”时，请再补一个词，如“图二”。若提示索引异常，可以在完整搜索页重建当前可查站点的索引，再主动查一次。若提示无法核实原文或地址，请保留原文件。重建不能找回损坏的原文。合成库沿用 v2，旧库没有自动迁移。详见[恢复边界](docs/privacy.md#删除怎样验收)。

实测范围见[本机验证记录](docs/development.md#这轮实际验证了什么)。另有[同机交付试验](docs/integrations/delivery.md)，演练报告错引、断线和撤权。普通搜索与规划中的 [AI 深度找回](docs/product.md#找不到时再用-ai-深度找回)都不依赖平台。深搜时由用户逐轮预览和确认，云端提出补搜建议，本机控制资料与工具。

## 从哪里开始

- **评估产品**　[谁值得装](docs/product.md) · [三种工具同题实测](docs/research/product.md#三种工具同题实测) · [怎样算找对](docs/evaluation.md)
- **接手开发**　[当前停点](HANDOFF.md) · [协作约定](AGENTS.md) · [文档地图](docs/README.md)
- **动手学习**　[一条错链如何查](learning/README.md) · [独立教材与离线网站](docs/README.md#学习入口)

## 本地检查

在仓库根目录用 Windows PowerShell、Git 和 Node.js 24。首次或锁文件变化时才需安装依赖。检查无需邻仓或模型。

```powershell
$env:OPENSPEC_TELEMETRY = '0'
npm.cmd ci --prefix tools/quality --ignore-scripts --no-audit --no-fund
npm.cmd run status --prefix tools/quality
npm.cmd run check --prefix tools/quality
```

详见[检查覆盖](docs/workflow.md#检查覆盖)。反馈请附合成复现、环境、预期和实际，避免上传私人记录。项目以开源为目标，许可证尚待选定。
