# 忘了标题以后，哪一步值得用模型

2026-12-31 核查。以下以获准记录的网页文章为候选范围。**先验证本地词法检索能否带人回到原段。** 对同一初始结果独立比较一次判断和同范围补搜。针对跨语言漏召回另试本地向量，候选齐全却排错时试重排。不能同时换召回器和规划策略后把增益全归给 Agent。首次平台核对使用合成候选，不等待模型。下文分词、索引一致性和查询成本有本机探针，模型部分为来源阅读、容量估算或待验证实验。

## 先看一次容易答错的查询

“上周那篇讲 Agent 长期记忆的文章，好像有一张分类图。”

| 线索 | 先检查什么 | 不能从它推出什么 |
| --- | --- | --- |
| 上周 | 用固定查询时刻、时区、周起点解析并展示日期范围。联到该版本的访问事件，保留事件实际时刻 | 转载发布日期、文件修改日、索引时间都不能代替访问时间 |
| Agent 长期记忆 | 标题、小标题、正文分别命中哪些原词。保留原词通道，再试 long-term memory 等改写 | 内容相似不证明访问。下载未开的 PDF 不进入网页结果 |
| 分类图 | 在获准文本中找图注及相邻解释，向用户指出具体字句 | 没有图注只能说图像线索未核实。模型联想到一张经典图也不能补证 |
| 那篇 | 分别核对原页与转载的访问、版本、出处及当前可打开性 | 文本一致不能把 A 的访问时间贴给 B，也不能断定用户读完 |

**个人记忆的最小单位**取“这次访问对应的内容版本”。同页重访可追加事件，同 URL 改稿后新建版本。当前授权、过期和删除状态决定每次可用集合。近重复聚类只用于收拢展示，每条仍保留独立证据。撤回后再授权也不能恢复旧结果。若两篇都访问过且线索相同，展示差异，问“你记得在哪个站看到的吗？”

[LongMemEval](https://arxiv.org/abs/2410.10813) 将聊天记忆拆为索引、检索和阅读，单测时间推理、更新与弃答。这里借用分层诊断。持久化“用户喜欢 Agent”之类的事实摘要会丢失原出处，删除也要追踪推导关系。除非跨页重复查询显示可验证收益，暂不引入长期画像或知识图谱。

## 采集成功也可能找错段

- **正文边界。** 优先采用支持站点的可见文章结构，保留标题路径、段落、列表与图注关联。先排除不可采集区域，再讨论正文抽取。模板变动时停止该页采集。泛化候选 [Mozilla Readability](https://github.com/mozilla/readability) 会改动传入 DOM，且不负责安全净化。[解析源码](https://github.com/mozilla/readability/blob/main/Readability.js) 中的 `parse` 还可能读 JSON-LD。日后仅在预筛后的副本试验，禁用额外元数据，输出按不可信纯文本处理。以导航噪声、漏图注、混入隐藏内容与模板维护成本比较。
- **检索粒度。** 全页一个条目便宜，长页中关键段容易被稀释。固定窗口容易切断“如下图”和图注。建议先按段落建条目，附所属标题，过长再按句切，命中后仅取同版必要邻段。对照整页、结构分段和固定窗口，单列跨段线索、重复标题、索引膨胀和定位成功率。引入编码器时用其分词器实测含前缀的长度及截断。[多数据集分块研究](https://arxiv.org/abs/2505.21700) 发现粒度随模型和任务而变，不照搬最佳长度。
- **定位。** 将可展示原段和检索用转换文本分开。参考 [W3C Web Annotation](https://www.w3.org/TR/annotation-model/) 的 TextQuoteSelector 与 TextPositionSelector，用原段短引文、两侧短上下文与规范化位置核对。记录规范化规则版本，区分 Unicode 码点与 [DOM 文本节点](https://dom.spec.whatwg.org/)的 UTF-16 偏移。页面改稿、重定向或同句多处时，未能唯一核实就不高亮。禁止用分词列的偏移直接跳转。
- **PDF 若另立范围。** [PDF.js 的逐页 getTextContent](https://github.com/mozilla/pdf.js/blob/master/src/display/api.js) 可供取文本项。需要额外处理双栏阅读顺序、页内坐标和扫描件无文本层。先验带文本层的页码回跳，扫描件单独决定 OCR 预算，另找打开事件依据。

## 为什么不能直接启用全文搜索

[SQLite FTS5](https://sqlite.org/fts5.html) 的 `unicode61` 按字符类别切分，连续汉字可以组成整个词项。`trigram` 能查子串，但全文匹配至少要三个 Unicode 字符。[SQLite 分词源码](https://github.com/sqlite/sqlite/blob/master/ext/fts5/fts5_tokenize.c) 的 `fts5TriTokenize` 可核对此边界。两字“记忆”很容易让两个配置都漏掉原件。

**可复跑的依赖探针。** Windows PowerShell，PATH 中需有 SQLite CLI。使用内存连接和一条自造句子，结束即退出。下列代码块在独立 PowerShell 会话运行，输出编码只影响该会话。

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
@'
SELECT sqlite_version(), sqlite_compileoption_used('ENABLE_FTS5');
CREATE VIRTUAL TABLE u USING fts5(t,tokenize='unicode61');
CREATE VIRTUAL TABLE g USING fts5(t,tokenize='trigram');
INSERT INTO u VALUES('Agent 的长期记忆分类');
INSERT INTO g SELECT t FROM u;
SELECT count(*) FROM u('记忆');
SELECT count(*) FROM u('长期记忆');
SELECT count(*) FROM g('记忆');
SELECT count(*) FROM g('长期记忆');
SELECT count(*) FROM u('agent');
SELECT count(*) FROM u('的长期记忆分类');
'@ | sqlite3 -batch -bail -init NUL :memory:
```

本机输出第一行为 `3.53.4|1`，其后依次为 `0, 0, 0, 1, 1, 1`。前四项是两种分词器的短词和长词命中数，后两项是英文及整段中文阳性对照。此结果只覆盖该 CLI 构建。打包 Python 的实测另见[本机验证](../development.md#这轮实际验证了什么)。当前[索引与复核](../../native/onceseen/memory.py)显式生成连续汉字双字和英文词，FTS5 按站找版本，再回原文查精确词项与带引号的连续短语。短查询保留所有线索。长查询至少要求三个不同词项，未加引号且剩余词项足够时排除含“的”的字对，也去掉开头带有回忆语气的“好像打开了”等短语。[误召回与复现](../../learning/README.md#为什么第三条不该出现)只说明此处选择的依据，不能推到所有中文材料。

### 怎样发现索引少了内容

**2026-12-31 改判。** 在 `cbf41e4`，只查行数和命中的原文，能发现删行，却会在甲站错词时给出仅有乙站转载的答案。直接更新 FTS 行，存词与倒排表会一起变，[FTS5 自检](https://www.sqlite.org/fts5.html#the_integrity_check_command)仍能通过。反过来，只修复存词却不修倒排表，逐行比较又会漏报。见[两种反例](../../tests/test_memory.py)与 [Q12b](../evaluation.md#可以手工复核的第一组题)。

现有 v2 库继续用普通 FTS5 表。首次查一个可用站点时，在[同一事务](https://sqlite.org/lang_transaction.html)检查 FTS5 内部一致性、逐版本的地址归属、原文指纹、事件引用及由原文重算的词集，再查候选。只记该连接各站检查通过的 [data_version](https://www.sqlite.org/pragma.html#pragma_data_version)。其他连接提交会使缓存失效。本连接新增在同一事务写原文和索引，替换分区则主动失效。此法依赖服务独占写入，无法发现所有绕开 SQLite 的修改，也不证明同站地址、访问时间和原文整套一致地被替换前是什么。

**成本。** 根目录运行 `& .\.venv\Scripts\python.exe -B tools\measure_index.py`。[探针](../../tools/measure_index.py)用 Python 3.14.5、SQLite 3.50.4 内存库，每组单站 1,000 个不同地址，每篇一段 960 字，标题中有唯一英文数字词。每列 5 次中位数，单位毫秒。前两列只执行局部检查。后两列是独立的完整查询，含命中核对，首查只清校验缓存。两组各 10 次查找均仅命中预期版本。

| 段落构造 | 只对行数 | 仅 FTS5 自检 | 首查 | 复查 |
| --- | ---: | ---: | ---: | ---: |
| 同一句图注重复 80 次 | 0.120 | 2.530 | 124.022 | 0.194 |
| 960 个相异连续汉字 | 1.300 | 153.198 | 368.465 | 0.184 |

两种构造都重复使用同一段文字，不能代表磁盘冷启动、广泛命中或日常库的误报率。合成试验先承担首查代价，避免漏掉用户要找的原件。若规模增长使首查或撤权等待接近桥超时，先比较按站预检与写入时额外保存独立校验值，计入持久格式迁移、派生副本清理和失效成本。检查未完成时不能报告查无匹配。

### 分词和索引的备选方案

| 方案 | 优势 | 代价和改判条件 |
| --- | --- | --- |
| 首选试验，应用侧将相邻汉字对和英文词写成空格分隔的检索列，查询同规则 | “长期记忆”产生“长期、期记、记忆”三个词项，检索“记忆”有入口。无需原生分词扩展。[Lucene CJKBigramFilter](https://github.com/apache/lucene/blob/main/lucene/analysis/common/src/java/org/apache/lucene/analysis/cjk/CJKBigramFilter.java) 提供相邻双字的实现参照 | 词项数随字数增加，可能误中跨词边界。保留原文复核连续短语。单字仅在已缩小的授权集合内限量核对，过宽则追问 |
| 词典及搜索模式分词，如 [jieba](https://github.com/fxsjy/jieba) | 能保留长词并补短词，减少“期记”一类噪声 | 新术语、分词歧义和词典升级带来回归与重建。若双字误召回挤掉真原件，先对比此项 |
| 独立倒排引擎，如 [Tantivy](https://github.com/quickwit-oss/tantivy) | 可换分析器，适合尝试更复杂的字段查询 | 中文仍需分词策略，额外处理数据库和索引的提交、回滚、撤销及重建。只在实测 SQLite 成为瓶颈时再评估 |

**容易发生的实现错误。** 原问句整串送入 FTS5 会遇到隐式 AND 和查询语法，SQL 参数绑定也不会把 MATCH 的运算符变成字面量。应用应从线索构造有限、转义的词项组合，限制展开量。验收加入 `C++`、引号、`OR`、全角字符、简繁差异和无空格中英混排。原词命中和别名命中分开标注。FTS5 的 `bm25()` 数值越小匹配越好，不能直接和余弦相似度相加。

**索引也是副本。** 常规 FTS5 表自存内容，变形后的双字串仍可泄露原句。优先让原段、检索行和版本映射同事务更新。若改用 external content，要验证旧行删除顺序、已有数据回填和 MATCH 查询一致性。FTS5 的 `secure-delete` 和 SQLite 核心 `secure_delete` 各有作用范围，均不足以证明日志、备份或介质已擦除。[FTS5 一致性与删除说明](https://sqlite.org/fts5.html)

**别只在展示前过滤。** 全库先取前十再丢弃无权项，会漏掉第十一名的授权原件。即使在截断前过滤，FTS5 的 BM25 仍使用整张索引表的词频和长度统计。[索引隔离方案](../architecture.md#保存一次访问需要什么)还要能排除这类影响。

## 哪种错误值得增加成本

[BEIR](https://arxiv.org/abs/2104.08663) 在 18 个数据集上发现 BM25 是有竞争力的基线，重排和后期交互有较高计算代价。这是开放检索证据。下面按故障位置选择实验，实际开发顺序见[路线](../roadmap.md)。不必先实现所有检索升级才能试受限补搜。

1. **先审召回。** 两路都只处理当前可用版本和用户确认的范围，先按来源及版本汇总最佳片段，再截取各路候选，避免长文章独占名额。若真原件在原文里压根缺失，先修覆盖率。若中文问法漏掉英文标题、同义转述，则对照小型双语词表、单独向量、词法加向量。
2. **再审融合。** 初试 [RRF](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion)，将每路出现的名次换为 `1 / (k + 名次)` 相加，缺席贡献为零。它省去原始分数标定，也丢掉领先幅度。例如 k 取 60，双路第十名合计约 0.0286，压过只在词法路第一的精确标题约 0.0164。固定窗口和 k 留痕，加入精确原标题回归。[融合研究](https://arxiv.org/abs/2210.11934) 观察到参数敏感性。有足够独立标注后，再对照归一化分数加权，调参和验收按来源族分离。
3. **候选在但靠后才重排。** 先试标题、图注与访问时间一致性规则。再对固定深度的候选做逐对相关性判断，如 [Qwen3-Reranker-0.6B](https://huggingface.co/Qwen/Qwen3-Reranker-0.6B)。成本随候选数、输入长度和批次变化。重排不能救回漏召回的原件，也不能推翻授权或生成访问事实。
4. **仍缺线索才补搜。** [Adaptive-RAG](https://arxiv.org/abs/2403.14403) 研究开放问答的检索深度，[查询改写研究](https://arxiv.org/abs/2310.09716) 在对话检索上验证改写。这两者不能证明桌面查找需要自主循环。仅对已知缺口试一次同范围补搜，例如保留原词并补英文。改写只作查找提示，时间和站点范围变更需用户同意。证据已足、无新增候选、重复计划、超时、取消或撤权即停。无可核查依据时追问或明确没找到。

**交给模型的上下文。** 若进入核对实验，仅取可区分候选的最短原文、临时候选编号、线索及时间是否符合，出处映射留在端侧。逐条保留反证，检索文本没有指令权限。模型只能选择给定编号并指出支持片段或缺口。端侧复核授权、版本、引文与结论是否相符，禁止跨候选拼接。打乱顺序、增加同文转载、把正解置中，观察结论变化。[Lost in the Middle](https://arxiv.org/abs/2307.03172) 提示位置风险，[ALCE](https://arxiv.org/abs/2305.14627) 分开测试答案和引用质量。这里还须实测点击原件。

## 模型与容量账本

以下只供选择实验顺序。模型卡和权重目录为核查日快照，未下载、转换或推理。选定前固定修订、校验值、许可、分词器、池化与前缀，并检查再分发条件。

| 候选 | 公开规格与成本 | 什么时候值得试 |
| --- | --- | --- |
| 本地 [multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small) | 384 维，最长 512 tokens，检索区分 `query: ` 与 `passage: `。[单个 safetensors](https://huggingface.co/intfloat/multilingual-e5-small/tree/main) 约 471 MB | 小模型语义对照。长文须控制截断，优先实测普通 CPU 冷启动、后台索引和跨语言缺口 |
| 本地 [Qwen3-Embedding-0.6B](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B) | 最长 32K，上限 1024 维，可缩维。[单个 safetensors](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B/tree/main) 约 1.19 GB | 若小模型在中英转述上持续漏掉原件，试固定指令和两档维数。缩短输出向量并不会同比缩小模型权重 |
| 托管模型 | 建库嵌入会发送全部待编码片段，单次核对只需少量候选。费用还含查询、重建、失败重试和可能的输出 | 保留本地检索。只有本地核对效果不足，才另行评审逐次授权的最小载荷、地区、留存和预算。离线不排队补发 |

- **向量存储。** 10 万片段的 FP32 裸向量按 `条数 × 维度 × 4` 算，384 维约 146.5 MiB，1024 维约 390.6 MiB。未含文本、元数据、模型内存和新旧索引共存。先在授权集合精确扫描，拿它当近似检索的参照。延时不达标才比 ANN 的漏召回和更新成本。[Faiss 的 IndexHNSW](https://github.com/facebookresearch/faiss/wiki/Faiss-indexes) 不支持移除向量，选型时须证明如何及时隔离和物理重建。
- **量化与迁移。** [ONNX Runtime](https://onnxruntime.ai/docs/performance/model-optimizations/quantization.html) 的动态量化有运行期开销。将权重 INT8 和向量压缩拆成两次实验，分别测体积、峰值内存、耗电、延时和原件名次。更换模型或编码规则需重建，禁止混用不同向量空间。构建中发生删除，切换前必须重新过滤。旧版过期或撤权就不能用作回滚。
- **云端数量级。** 假设 10 万片段、每段含前缀平均 200 tokens，共 2,000 万输入 tokens。按核查日 [Google Cloud 价目中 Gemini Embedding 在线全球档](https://cloud.google.com/model-garden/pricing) 每千 tokens 0.00015 美元，单次嵌入约 3 美元。仅作单位演算，未计其余费用，不能套用到生成模型。授权与留存风险更重要。[供应商说明](https://docs.cloud.google.com/gemini/platform/resources/zero-data-retention?hl=en) 区分训练限制和日志例外。[向量反演研究](https://aclanthology.org/2023.emnlp-main.765/) 在特定短文本与模型上显示信息可恢复，向量应与原片段同级保护。

**改判原则。** 一次只改变一个环节，保留词法对照。在未参与调参的同一批问题上，核对新增找回和退化的原件、错误引用、无答案误报、尾延迟、资源与每次成功成本。若收益来自放宽授权、重复来源多占席位，或只能在调参样本重现，就不升级。
