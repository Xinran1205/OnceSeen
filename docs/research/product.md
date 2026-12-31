# 为什么再装一个找回工具

**调研快照 · 2026-12-31 · 供设计评审**　核对论文、产品文档、商店条目和两份扩展源码。另用空配置对照 Chrome 历史页与本机普通搜索，测了安装和资源。未安装第三方全文扩展、访谈用户或读取个人浏览历史。其他工具的能力以引用的文档或代码为限。

**最强的质疑来自现成的浏览器扩展。** 用户已经能在本地搜网页正文，甚至能把历史交给自己的 Agent。只有当人需要区分相似资料、确认当时版本，且愿意事先授权，OnceSeen 才有独立安装的理由。最值得验证的承诺是“在你选过的站点中，帮你辨认当时那一页，尽量回到那一段，查不到就告诉你缺什么证据”。

## 先找谁，有多痛

首批假设是用同一台 Windows 电脑做多日资料比较、学习或写作的人。他们常在几个重复访问的站点读中英文文章，不会预先收藏每篇，过几天却需要核实原话。常见的尝试可能是搜历史、重搜互联网、再逐个打开相似页面。只想知道“长期记忆分几类”的人用通用搜索就能满意。主要找图片、跨设备聊天记录或早已归档文件的人，大概率不会受益于首版。

| 直接证据 | 对选择的影响与局限 |
| --- | --- |
| [FoundWright，2023，§§3、7–8](https://arxiv.org/pdf/2305.07930) 在一家科技公司的 36 人问卷中，25% 自报每天、47% 每周遇到忘记精确找回线索的情况。有人记得主题、渠道或视觉特征，先搜再翻。 | 可以验证模糊描述、时间和文字图注。这里统计的是线索遗忘，不能推导失败率、普通用户频率或安装意愿。 |
| [IRCHIVER，CHIIR 2025，§§4–6](https://jeffhuang.com/papers/Irchiver_CHIIR25.pdf) 招到 14 人，12 人完成复访，6 人在访谈提到能直接找到页面与页内位置。动态页面改变会妨碍重走旧路径。 | 分开测回到网页和找到原段。该系统保存截图，首轮参与者只有两人用 Windows，不能把其收益移植给纯文本实现。 |
| [KFTF，ASIST 2004](https://www.microsoft.com/en-us/research/publication/keeping-and-re-finding-information-on-the-web-what-do-people-do-and-what-do-they-need-to-do/) 以参与者数月前自己写的网站描述提示，重返网站成功率至少 95%。[Tyler 与 Teevan，WSDM 2010](https://www.microsoft.com/en-us/research/publication/large-scale-query-log-analysis-of-re-finding/) 也指出一部分重搜近似用搜索引擎当书签。 | 这是重要反证。年代、提示强度与目标粒度均不同。把“知道站名或标题”的简单题留作对照，不拿重搜量估算困难任务规模。 |

尚不知道目标人群最常忘记什么、多久真的找不到一次、其中有多少页恰好获得过授权。要同时记录**发生次数、值得找回的次数、获准且成功记录的次数、比原办法多找对的次数**。只在已经收录的文章上算命中，会掩盖安装后最常见的失望。

## 同一道题，谁能拿出什么

上周曾在网页 A 读到一篇 Agent 长期记忆文章，忘了标题，只记得分类图。下载目录里有内容更像的 PDF D，从未打开。今天又浏览了转载 B。加一道难题，今天重访 A 时正文已改。读过是出题者掌握的事实，工具最多能观察页面出现等事件。目标是认出上周的 A。这里的“原件”指当时那一份，哪一家最先发表要另外举证。

| 现成路径及依据 | 用它做这道题 | 代价与无法确认的部分 |
| --- | --- | --- |
| [Chrome 桌面历史](https://support.google.com/chrome/answer/95589?co=GENIE.Platform%3DDesktop&hl=en) 与[扩展历史 API](https://developer.chrome.com/docs/extensions/reference/api/history) | 历史页列近 90 天网页，可从记录重开 A 或 B。逐次访问可区分时间，Chrome 115 起可区分本机与同步来源。 | 无需另装。扩展读历史需权限，事件可能早于加载完成。仅凭该 API 取不到当时正文，不能拿今天的页面补证。 |
| [Chrome AI 历史](https://support.google.com/chrome/answer/15305774?hl=en) | 美国、英文 Chrome，开启之后加密存储浏览时内容，可按描述和时段查至多三条最佳匹配。即使页面改变，也用当时内容检索。 | 已正面覆盖核心场景，厂商提示可能影响性能。文档未保证每次重访均可单独选取版本或定位原段。本地存储也不足以证明所有计算离线。 |
| [Gemini in Chrome 搜历史](https://support.google.com/chrome/answer/16716225) 与[地区、语言表](https://support.google.com/chrome/answer/17140089?hl=en) | 可直接描述要重找的文章。需近期版本、个人 Google 账号、启用 Gemini 并同步历史。整体语言支持含中文，查阅时地区表未列中国大陆。 | 这是另一条入口，不能套用上一行的语言限制。同步本身有数据代价，历史查询能力不能推导出当时正文版本保证。 |
| [Edge 历史策略](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-policies/EdgeHistoryAISearchEnabled) 与 [Copilot Journeys](https://support.microsoft.com/en-gb/edge/copilot/copilot-journeys) | Windows、macOS 的 Edge 138+ 有历史增强搜索策略，支持同义词、自然语言和拼写误差。另可选择启用 Journeys，通过主题卡续接研究。 | 策略存在不保证每个账号已开通。Journeys 面向适用个人账号，处理摘要、标题、URL 等，旧主题及底层数据 14 天后删除。恢复主题和认准 A 要分别评测。 |
| [Windows Search](https://support.microsoft.com/en-us/windows/privacy/windows-search-and-privacy) | 已索引目录可直开 D。Copilot+ PC 的语义索引支持 PDF，不必先打开文件。 | 全盘索引可能增加 CPU 和电池负担。找 D 已经有好入口，但存在及文件时间都无法证明看过 D。 |
| [Windows Recall 预览](https://support.microsoft.com/en-us/windows/ai/ai-features/retrace-your-steps-with-recall) | 用户选择开启后，本机加密快照支持文本及视觉检索、时间线和在许多情况下重开原项。若图曾上屏，可能比文字方案更合适。 | 已优化简体中文。要求合规 Copilot+ PC、40 TOPS NPU、16 GB RAM、256 GB 存储且启用时空闲至少 50 GB、设备加密和 Hello 增强登录等。快照有过滤和间隙，不能推断用户读完。 |
| Screenpipe 的[安装说明](https://docs.screenpipe.com/getting-started)、[搜索](https://docs.screenpipe.com/search-screen-history)与[数据流](https://docs.screenpipe.com/privacy-data-flow) | Windows 可用，按时间、应用、浏览器 URL 查找记录，回时间线核对图像和上下文。若记录含 URL 可进一步回源。 | 录屏、音频等按配置增加敏感面和存储量。本地搜索与云模型、外部连接需分开审计。官方安装包与源码构建条款不同，未假定免费或验证具体资源占用。 |
| [PageMemo 官网](https://www.pagememo.me/)与 [Chrome 商店 1.2.2](https://chromewebstore.google.com/detail/jambfbajgghgpkaljgiecdcnomnmcpdh) | 已有中文界面，宣称自动保存正文，本地按全文、标题和网址找 A 与 B，可接 MCP。 | 商店标注更新于 2025-08-05。官网还提供可选同步及远端 MCP 示例，不能假设连接后仍仅本机处理。未验证服务可用性、重访版本或定位。 |

### 扩展源码提供了更便宜的对照

- **全文检索。** Fulltext Bookmark [2.0.2 清单配置](https://github.com/RauX333/fulltext-bookmark/blob/89a651367296cb3c23473370524454b0a2c82be5/package.json#L26-L43) 指定 Chrome 127+，历史权限可选，同时声明覆盖 HTTP 和 HTTPS 的主机权限。[同版说明](https://github.com/RauX333/fulltext-bookmark/blob/89a651367296cb3c23473370524454b0a2c82be5/README.zh-CN.md)列出本地全文、短语、站点筛选与保存文本预览，导出的 `saved_at` 可代表最近访问或保存时间。比较时应给它站点和短语线索。单个导出时间不能证明某次观察。
- **语义检索。** 开源浏览器扩展 [naumanAhmed3/recall 的采集脚本](https://github.com/naumanAhmed3/recall/blob/9c92f43baf6a7445283dde5550beba4ee4a21264/entrypoints/content.ts#L10-L33) 延时 7 秒检查一次页面可见性，无法据此断言连续阅读。[写入](https://github.com/naumanAhmed3/recall/blob/9c92f43baf6a7445283dde5550beba4ee4a21264/entrypoints/background.ts#L25-L40)按 URL 派生的标识刷新时间并替换改变的正文，[排序](https://github.com/naumanAhmed3/recall/blob/9c92f43baf6a7445283dde5550beba4ee4a21264/lib/search.ts#L16-L23)遍历已有向量，[结果](https://github.com/naumanAhmed3/recall/blob/9c92f43baf6a7445283dde5550beba4ee4a21264/components/RecallApp.tsx#L494)链接原 URL。组合起来就能构造一个可复查的失败例子，重访同一标识的改版 A 后，这条记录不再保留上周正文与时间。应测版本归属，不能只测语义相似度。

### 让通用 Agent 也拿到好工具

[Codex Skills](https://developers.openai.com/plugins/concepts/skills) 能封装步骤、脚本与资源。接上合适的历史库后，通用 Agent 完全可以筛选、比对、解释甚至打开来源。若只在事后拿到今天的网页，它也无法恢复无人保存的旧证据。强对照应把同一组合成访问证据和只读搜索工具给两边，分开记录准备工作、查询耗时、额外模型调用和错引次数。已有这套环境且偶尔找一次的人，继续用原方案可能更划算。

独立应用需要让普通人无需搭工具，就能看懂覆盖范围、在本机找到来源、检查为什么入选并彻底移除应用内相应记录。Windows 客户端还要证明多装一个程序值得。若扩展单独使用就能提供等价的信任与找回体验，优先减轻安装负担。

## 同一份合成访问的历史页对照

2026-12-31，[常规包试验](../development.md#校验撤权与恢复实测) `e7812598`，驱动 `6e7eb24`。在同一个离线 Chrome for Testing 161 空配置先访问甲站 C1，逐站授权后访问甲站 A1、乙站 B1，仅在 B1 第三段放入独有词。暂停采集。交替先用 Chrome 的 `chrome://history/` 搜索框或 OnceSeen 完整页的全部时间查询。在打开任何结果之前，[逐题核对](../../tests/standard.mjs)可见地址集合是否恰好等于题底。程序未获得历史权限。

| 线索 | 应返回 | Chrome 历史 | OnceSeen |
| --- | --- | --- | --- |
| 给助手一段更长的过去 | A1、B1 | 两页，61 毫秒 | 两页，154 毫秒 |
| 灰鹭五八 | B1 | 无，46 毫秒 | B1，67 毫秒 |
| 工作记忆的容量 | C1，授权前访问 | C1，48 毫秒 | 无，68 毫秒 |
| 量子传感器 | 无 | 无，47 毫秒 | 无，122 毫秒 |

三道有目标的题各对两道，无目标时都没误报。只取两边都有目标页的前两题，历史对一道，OnceSeen 对两道。一个收益来自当时的正文，一处损失来自授权起点。**保留不补录的边界，首用时说明哪些页面从未记录。** 下一步应让可用的全文扩展也参加，尤其核对同文改版后的原段。若已有扩展同样可靠，应重新评估多装本机程序的价值。

两边可利用的字段不同，前两题也不能当作相同语料下的排序对照。每格只跑一次，从自动填写到读取结果，包含界面等待，未计安装、进入搜索页、辨认和打开时间。另测的甲站原段定位不计入表中。没有测试 AI 历史、日常频率或用户选择，不能据此推算速度优势或安装收益。

## 一次搜索可以有两种深度

[Google Photos 的 Ask Photos](https://blog.google/products-and-platforms/products/photos/ask-photos-google-io-2024/)展示了解析问题、检索和分析候选的过程。[后续产品调整](https://blog.google/products-and-platforms/products/photos/updates-ask-photos-search/)提到简单问题出结果慢的反馈，改为先出传统搜索结果，再处理复杂请求。照片与网页的证据不同，这个案例只能支持“先给可用结果”的交互假设。

OnceSeen 还要考虑本地记录会不会离开电脑。设计上只在用户主动选择并确认后做深搜，先保留本机结果。用[同题对照](../evaluation.md#云端判断与受限补搜)分别测首次可见、辨认正确原件、预览确认和最终定位耗时。若用户已经找到目标，不能再为这次普通搜索发起模型请求。

## 先证伪，再扩大采集

推荐先比对 [Chrome 按站授权的公开文章](windows.md)，不回填旧历史。相比主动保存，它能覆盖没有预见到未来用途的网页。相比授权 PDF 文件夹，它能把一次前台出现与当时正文关联起来。代价是首日几乎搜不到、少见站点易漏、纯视觉线索无法核对，还可能增加两次安装和配对。若 A 不在授权范围，不能用 B 或 D 代替它。

**先做纸面盲测。** 两组等难合成题提供相同数量的卡片。一版只有标题、地址和时间，另一版加入当时摘句和版本。交换题组与出场顺序，避免记答案。题型含明确标题、模糊线索、改版、只有转载、只有图无文字。记首次选对地址、指对段落、误认转载、正确表示不确定和用时。若加证据也帮不上忙，先改呈现或定位。卡片不能验证采集、排序或安装价值。

**再问成本。** 获准研究后只询问上一周费力重找的类别和次数，不索取原文或网址。让参与者预判装前资料、浏览器关闭、清历史、应用内忘记的结果。若误解副本，先改告知。若拒绝持续记录，对照单页主动保存。实际操作和同语料比较统一按[两种分母](../evaluation.md#先定位损失再加能力)执行。

**改判原则。** 若增益只来自多收数据，不能据此增加模型轮次。若困难任务太少或原生工具同样快且可靠，就收缩独立应用投入。若主要失败来自本地文档缺失，优先重审主动选定的 PDF。若主要线索只有图，先测文字图注的上限，另评估单页自愿提供图片的成本与风险。任何扩大采集的选择都要重新评审。
