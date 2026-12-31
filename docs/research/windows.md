# Windows 上怎样知道一篇文章曾经出现过

**2026-12-31 查阅。** 以下区分官方能力和拟议实现。[开发机试验](../development.md)已在临时配置加载扩展，用打包服务处理合成文章，未测日常耗电。API 引入版本仅说明能力来源，需在 Windows 11 和当期稳定版 Chrome 上记录具体版本重测。

同日已在临时目录串通常规包安装、Chrome for Testing 的真实可选权限框、Windows 配对和维护窗口。另测扩展详情页逐站撤权及浏览器冻结。当时桌面报告锁定，该次整链在临时扩展副本替换空闲状态。未覆盖干净普通账户的原包验收。见[复跑说明](../development.md#这轮实际验证了什么)。

**Windows 11 单用户、一个 Chrome 普通配置文件，按准确 HTTPS 主机授权，只记录其后在前台出现的受支持公开文章。** 用户安装 TypeScript 编写的 Manifest V3 扩展和一个本机安装包。扩展经 Chrome 启动薄桥，按需连接包内 Python 服务，用户在配对浏览器的本机页面搜索。第一项只用隔离的合成页面，不接云或平台。先验证双安装、授权覆盖、断连锁定和本机页面能否拒绝未配对调用。任一环节失守就收缩范围。

## 哪种来源回答得了“上周看过哪篇”

| 入口 | 证据与缺口 | 取舍 |
| --- | --- | --- |
| [Chrome 历史 API](https://developer.chrome.com/docs/extensions/reference/api/history) | `search` 给 URL、标题、最近访问等，`getVisits` 才有逐次访问，Chrome 115 起 `isLocal` 区分同步来源。`onVisited` 早于页面加载，没有当时正文。 | 能回查旧线索，代价是广泛的历史权限。用“当周打开、本周重访、另一台设备同步”检验时间归属。事后联网重抓会留下新请求，还会混入新版。首轮不申请 `history`，不读浏览器数据库。 |
| [用户点击后临时读取](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) | `activeTab` 加 `scripting` 可取当前页，同源导航可能保留授权。 | 适合验证抽取和主动保存，忘了点就没有记录。若定点自动记录无法安全上线，回退到此模式并重新评估使用价值。 |
| [按主机授权](https://developer.chrome.com/docs/extensions/reference/api/permissions)＋[动态脚本](https://developer.chrome.com/docs/extensions/reference/api/scripting) | 在文章显示时将正文版本和观察时间绑定。前台出现过仍不能证明认真阅读。 | 推荐。承担权限管理、页面变化和漏采成本。原文与转载各有自己的事件，缺图注就不能验证“那张图”。 |
| 用户选择 PDF 或目录 | 文件存在、可解析页与修改时间均不能证明访问。[PDFBox 3 的提取限制](https://pdfbox.apache.org/3.0/faq.html)包括扫描页与字符映射问题。[Windows 文件变化通知](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-readdirectorychangesw)也可能因缓冲区溢出丢失记录。 | 只作来源对照。未打开的文件不能冒充访问事件。首项不读文件或目录。 |

## 从授权到重新打开

1. **只开用户选中的来源。** 首批从明确支持的公开文章站点列表选择，清楚展示准确主机、允许的文章路径和独立留存规则。在点击时用 `permissions.request` 请求预声明的 `optional_host_permissions` 子集，不授通配子域。Chrome 会忽略权限请求中的路径，路径限制由扩展与本机应用各自执行。未知模板、非标准端口、带凭据或查询串、靠片段路由区分正文、内网、登录区、表单和编辑区均跳过。禁用[隐身支持](https://developer.chrome.com/docs/extensions/reference/manifest/incognito)。不能仅凭 URL 或没有密码框断言公开，个性化内容无法排除的模板禁用自动记录。
2. **先验权再取文。** 用 `scripting` 动态注册顶层[隔离环境脚本](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts)，限指定文章路径，不进入子框架。先检查文档可见、活动标签和[所属窗口确有焦点](https://developer.chrome.com/docs/extensions/reference/api/windows)，仅用“最近聚焦”会误收最小化窗口。后台核实 [MessageSender](https://developer.chrome.com/docs/extensions/reference/api/runtime) 的来源、主框架、标签、文档身份与状态（`documentId` 和 `documentLifecycle` 自 Chrome 106 可用），复核当前 URL 和授权后才请求正文。提交时重查，导航、预渲染、失焦或身份不明就丢弃。对单页应用先跳过不稳定路由。
3. **小范围抽取。** 先取已知模板的可见文章标题、小节、段落和文字图注，排除评论、隐藏节点及输入值。可见表示文章页面在前台，不能推出每段都进入过视口。通用解析器候选 [Mozilla Readability](https://github.com/mozilla/readability) 会改变 DOM，可在过滤后的克隆上对比 `textContent`，另存定位依据。按模板度量漏段、混入非正文与图注丢失。只送有长度上限的纯文本，不回放网页 HTML，不下载图片。按 [Chrome 消息安全建议](https://developer.chrome.com/docs/extensions/develop/concepts/messaging) 把脚本输出当不可信输入，禁止页面指定本机命令或目标。
4. **区分重访、更新和漏采。** 单次观察有独立事件 ID，重发同一事件去重。来源、抽取版本和内容指纹未变时复用片段，重访新增事件。内容变化新建版本，旧事件不指向新正文。按授权代次提交，事务中复核删除标记，失败只留不含 URL 的状态计数。断桥不积压正文，不回补过去，告知覆盖有缺口。连扩展也未运行时，无法给出漏采篇数。
5. **回原处。** 在配对的普通窗口里经用户点击打开本机登记的原 URL，禁用页面提供的替代跳转指令。仅在最终来源、版本和引文定位核对通过后标注已定位。跳转、改版、断网或链接失效时分别报告，保留当时的授权片段与时间。打开标签成功不能计为找回原文成功。

## 扩展与本地服务的连接决定了撤权能否生效

[Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) 由扩展发起，Chrome 启动宿主并经标准流传递带长度的 UTF-8 JSON。单次 `sendNativeMessage` 每条消息启动宿主，只接第一条答复，服务无法借此随时反查权限。建议由扩展后台用 `nativeMessaging` 权限和 `connectNative` 建立双向会话。Chrome 105 起它会[保持后台 worker 活跃](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)，要计入常驻成本。启用记录时维持连接，停采且无查询时可断开，用户从扩展重新连接。服务不依赖管理员权限、开机自启或常驻系统服务。

| 边界 | 拟议规则 | 要故意制造的失败 |
| --- | --- | --- |
| 安装与配对 | 按当前用户在 HKCU 注册稳定路径的宿主清单，`allowed_origins` 限确定的扩展 ID。核实调用来源及协议版本。扩展 ID 不能区分配置文件，首次由本机安装包的配对入口与扩展分别显示匹配码，用户确认后绑定随机实例凭据。仅可信扩展上下文可访问[本地配置](https://developer.chrome.com/docs/extensions/reference/api/storage)，禁同步凭据和持久化正文 | 同 ID 第二个配置文件、扩展重装、版本错配均不得继承旧授权。未配对仅可请求配对，不能查询 |
| 桥与服务 | 薄桥只转发许可类型，按字节限制双方帧大小并留余量，低于宿主发往 Chrome 的 1 MB 上限。按需启动或连接唯一的当前用户 Python 服务，由它独占写库。试验包使用[显式限制当前登录会话的命名管道](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights)，限制登录 SID 和远端连接。双方按管道对端 PID 校验用户与登录令牌，核对协议版本和随机挑战回显。随机数仅关联握手，不能鉴别同账户恶意软件。不监听网页端口 | 截断帧、跨用户、同名管道被占、旧答复重放、并发冷启动、桥崩溃均须安全失败。不得转入未认证 HTTP 或落明文调试文件 |
| 查询与撤权 | 写入、查询、展示、打开、提交和接收结果时向已配对扩展逐次核实 `permissions.contains`、本机许可、来源和代次。监听 `onRemoved`，确认撤权即停用、清屏、作废在途结果、清理该站副本，注销脚本并通知已注入脚本停止。[注销不会移除旧脚本](https://developer.chrome.com/docs/extensions/reference/api/scripting) | 断桥、禁用、超时、权限不明均锁定。旧标签继续发消息、撤权后再授权均不能复活旧请求。关闭整个 Chrome 后仍可通过开始菜单清理 |

[权限移除通知](https://developer.chrome.com/docs/extensions/reference/api/permissions#event-onRemoved)和当前权限查询回答两个问题。昨天撤销、今天授回与从未撤销，今天查到的权限可以完全相同。故需保留已观察到、尚未同步的撤销，见[重连规则](../privacy.md#授权不能只看一个开关)。另测 Chrome 站点设置改为“点击时”、禁用再启用和切换配置文件，不把通知可用性当成连续授权证明。

## 本机页面凭什么取得一次会话

**首选验证扩展内完整标签页。** 用 [runtime.getURL](https://developer.chrome.com/docs/extensions/reference/api/runtime#method-getURL) 定位包内资源。搜索页不列入 [web_accessible_resources](https://developer.chrome.com/docs/extensions/reference/manifest/web-accessible-resources)，不接收网页或外部扩展命令。普通网页、采集脚本、弹窗和完整页都不能凭自报角色取权。

1. 后台在用户操作后开新标签，限定待打开标签、固定路径和首次顶层文档。用[浏览器提供的发送者信息](https://developer.chrome.com/docs/extensions/reference/api/runtime#type-MessageSender)核对扩展、URL、文档与标签。弹窗另验固定扩展页和当前标签所指站点，不能假定它也携带文章标签的身份。缺依据则拒绝。连接建立时的生命周期信息可能过期，敏感操作前重查。
2. 界面经内部消息找后台，由后台复用原生桥。Chrome 允许扩展页面直接调用原生消息，集中转发是应用约束。配对秘密与后台权限不下发给网页，按[消息安全建议](https://developer.chrome.com/docs/extensions/develop/concepts/messaging#security-considerations)约束脚本。扩展包内代码属同一信任边界，不能声称能隔离已被攻陷的扩展。
3. 测实际序列化后的 UTF-8 字节数、超长引文、并发和断帧。首屏只回必要字段，分页仍验同一次查询。超限明确拒绝，不能静默截成另一句证据。复测旧页面、后台重启和锁屏，见[界面防护](../privacy.md#本机界面防护)。
4. [弹窗移焦会关闭](https://developer.chrome.com/docs/extensions/develop/ui/add-popup)。点开原件的动作需在关闭前交给后台，后续按[单次回源](../architecture.md#查询和回源)核实，不能依赖弹窗继续运行。

### 什么时候可以告诉用户重新打开文章

**2026-12-31 核查。** [Chrome 可选权限](https://developer.chrome.com/docs/extensions/reference/api/permissions)决定能否访问站点。[动态内容脚本](https://developer.chrome.com/docs/extensions/reference/api/scripting#method-registerContentScripts)要等注册完成才会兑现 Promise。若注册尚未完成就提示用户重新打开，首篇可能错过 [document_start](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts#run_time)。选用按站准备和显式重试，成本是多一个短暂状态与一次注册核对。直接重试授权可能掩盖注册失败，事后向当前文档注入脚本又会补读旧页。若频繁出现已就绪却漏采，先核实到达时间、前台资格和实际保存，再考虑改变注入方式。

**锁定信号和查询回信可能交错。** [Chrome idle](https://developer.chrome.com/docs/extensions/reference/api/idle) 的锁定通知也可能由屏保触发。仅靠事件会漏掉后台刚启动或回信先到的情形。[扩展后台](../../extension/src/background.ts)在连接、取文、发包、打开、展示等处核对 `queryState`，把异步等待绑定到原连接。在权限检查或存储写入后再查一次，仍不能排除最后一次检查后系统状态变化。无法核实或收到锁定即关闭。若真实系统复验仍能回显旧内容，须先收紧入口再扩大试用。

[常规包驱动](../../tests/run_standard.py)用 [WTSQuerySessionInformationW](https://learn.microsoft.com/en-us/windows/win32/api/wtsapi32/nf-wtsapi32-wtsquerysessioninformationw) 独立观察调用进程所在的 Windows 会话。只解析到 [SessionFlags](https://learn.microsoft.com/en-us/windows/win32/api/wtsapi32/ns-wtsapi32-wtsinfoex_level1_w) 的结构前缀。版本、长度或会话不符就记录未知。该对照只用于验收，不能替代 Chrome 授权，也不会主动锁定或解锁电脑。

## Windows 选型与分发

| 组合 | 收益 | 成本、替换点与改判 |
| --- | --- | --- |
| **扩展自带 React 页，薄桥连打包 Python 服务** | 两种查询共用连接，服务独立管理库与删除，用户无需配置运行环境 | 两次安装，受消息大小和扩展发布周期约束。测分批和版本错配 |
| 回环网页候选 | [FastAPI 可提供页面](https://fastapi.tiangolo.com/tutorial/static-files/)和独立接口 | 多一套监听、引导与会话。即便[随机端口](https://uvicorn.dev/settings/)也需防新进程接替和旧页重发。连接存续不能证明引导页来自正确服务 |
| 仅扩展 | 少装一件软件，能最快检验“上周文章” | 索引与清理受浏览器配置和存储生命周期制约。若双安装成为主要流失点，先用此方案验证独立程序的价值 |

**安装是首个实验的一部分。** 在全新普通用户环境测试按用户安装、桥注册、扩展配对、冷启动、重复启动、升级、回滚和卸载。可先比较 [PyInstaller 目录式与单文件分发](https://pyinstaller.org/en/stable/operating-mode.html)，倾向安装器内放目录式运行包，便于检查依赖，减少单文件临时解包。验证随包 SQLite 的实际 FTS5 能力、无 Python 环境的可运行性、路径含中文、依赖补丁和包体。公开发行前为程序、桥和安装包[签名、加时间戳并验证发布者](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool)，签名和商店成本另行批准。若选 MSIX，先验证[注册表虚拟化](https://learn.microsoft.com/en-us/windows/msix/desktop/desktop-to-uwp-behind-the-scenes)下外部 Chrome 能发现宿主。两端独立升级，协议不兼容则停采提示升级，保留本机清理。回滚不能恢复已删资料。卸载清除本产品的桥注册，分别检查两端残留。

面向普通用户的 Windows Chrome [分发](https://developer.chrome.com/docs/extensions/how-to/distribute)应按商店渠道规划，开发者加载仅用于实验。按[用途限制](https://developer.chrome.com/docs/webstore/program-policies/limited-use)与[隐私 FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)，在扩展界面与商店显著说明用途，即使纯本地也提供隐私政策。扩展弹窗可引导查找本站文章，配套暂停与忘记。只有隐私声明不足以证明需要浏览数据。[MV3 执行代码随包提供](https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code)。上架结果未知。

具体先后与退出条件见 [ADR 003](../decisions.md#adr-003-windows-交付方式) 和 [W01–W03](../evaluation.md#本机入口的拒绝测试)。资源按[同机对照](../evaluation.md#计分与决策)计入桥和后台的空闲成本。
