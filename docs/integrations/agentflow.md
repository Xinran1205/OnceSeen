# AgentFlow Cloud 接入契约

**本页记录已完成的首轮同机合成联调。** [验收清单](../../openspec/changes/verify-recall-delivery/tasks.md)与[实测报告](delivery.md)保留当时版本和证据边界。试验不进入安装包。[原步骤 5 的后台对照](../roadmap.md#怎样比较执行路径)未启动。下方命令仅供追溯，双路复跑会提交新请求，不能代替只读核对。

## 哪一段值得接入

**首轮只交付一段可独立核对的工作。** 同批 1～3 条合成候选，两个独立请求，分别走 Direct 和真实平台，执行相同的同步规则核对。检验错引能否拒收、丢回执能否恢复，以及平台增加的成本。无需模型，不使用真实个人数据或外部服务。

| 谁负责 | 本轮边界 |
| --- | --- |
| Windows 本机程序 | Chrome 扩展内的搜索页经 Native Messaging 访问本机能力。打包的 Python 本地服务持有索引与来源映射，不监听 HTTP。设备裁定权限、出站、展示与回源。无平台凭据，停用试验服务和平台仍能搜索。 |
| OnceSeen 试验服务 | 同机独立 Python 进程，承担本轮应用侧交付。每个新请求只选一条路径。Direct 直接调用业务函数，不导入平台包。平台适配器用 `keplith.Client` 提交和查收据。两路共用输入验证、核对函数、业务结果格式与验收器。 |
| AgentFlow Cloud（亦称 Keplith） | 控制服务独占运行库写入，负责受理、执行权、到期和发布。Worker 父进程按授权执行，子进程运行 OnceSeen 提供的函数和转换器。平台无权决定文章是否正确、是否允许回显或扩大搜索。 |

普通查询与[主动深搜](../architecture.md#主动深搜的逐轮协议)都不经过试验服务。Worker 不等待用户或回调设备，`suggest_search` 仅供核对，不能触发工具。

平台适配器中的 SDK 通过 HTTP 连接 `127.0.0.1` 上的平台控制服务，默认端口 8080。SDK、Worker 与控制服务同处一台可信机器，用户安装包无需携带。跨主机身份、传输与租户隔离未验证。平台图示例不能证明安装版函数支持流式交互或图内恢复。

## 版本与可复现边界

**2026-12-31 复核。** 以下路径相对于 [AgentFlow-Cloud 固定源码](https://github.com/Xinran1205/AgentFlow-Cloud/tree/218afc0f16771df8e7f23bd815920b58ebeaed5f)。初查的 `b9ecce8` 是该提交的祖先，两者间仅有文档与协作材料变化。

| 核对对象 | 客户端 | 安装版 Worker |
| --- | --- | --- |
| 本地 HEAD、远端 `main` 与 `codex/project-review`，`218afc0f16771df8e7f23bd815920b58ebeaed5f` | `keplith-client` 0.19.0 | `keplith-worker` 0.2.0 |

**再核对**　在平台仓用 `git ls-remote --heads origin main codex/project-review` 查远端头，与 `git rev-parse HEAD` 对照。用 `git ls-tree -r 218afc0 -- pyproject.toml worker/pyproject.toml` 和 `git show` 核对两包，均需 Python ≥3.10。远端可见仅证明当时的源码位置，未核实公开发行包。缺匹配版本时记录阻塞，继续 Direct，禁止混装。

## 复跑一次同机试验

先按[本机开发](../development.md)准备 Windows 目录测试包、Chrome for Testing、Node 24 和项目虚拟环境。关闭演示，使用专用临时配置。Direct 入口只需 OnceSeen。命令会重放五个场景、跑一遍独立应用并在退出后重跑普通 Q01。单元测试不启动平台。

```powershell
& .\.venv\Scripts\python.exe -B -W error -m unittest discover -s trials
& .\.venv\Scripts\python.exe -B trials\run.py
```

**邻仓已前进时如何复跑。** [构建脚本](../../trials/build.py)要求同级目录 `AgentFlow-Cloud` 的 HEAD 正好是 `218afc0` 对应的完整提交且工作区干净，只有文档变化也会拒绝。在仓外新建隔离父目录，放入本次试验的 OnceSeen 副本和按上表完整提交检出的独立平台副本。在副本中核对两仓版本与平台工作区，按上文准备环境。保留日常工作区和固定版本校验。改用新平台版本需单列对照，不能覆盖首轮记录。

平台组另需 JDK 21、可离线完成控制服务打包的 Maven 缓存和临时 PostgreSQL。仅在缺依赖时准备缓存。构建脚本用 pip 为临时构建环境安装工具，按确切提交导出源码后构建，删除导出副本，再分别离线安装两个 wheel。只使用自己构建的全新仓外目录。缺少匹配制品就保留未测。

```powershell
npm.cmd cache add 'https://registry.npmjs.org/@embedded-postgres/windows-x64/-/windows-x64-17.12.0-beta.19.tgz' --ignore-scripts
$build = Join-Path $env:TEMP ("OnceSeenBuild-" + [guid]::NewGuid().ToString('N'))
& .\.venv\Scripts\python.exe -B trials\build.py $build
& .\.venv\Scripts\python.exe -B trials\run.py --build $build
```

需要故障组时，以下命令含完整双路对照。最后一个开关仅同意本次故障演练中符合条件的各步骤**原键原文再提交一次，可能首次执行**。不带开关不会做这些重发。运行时不要并发启动另一份浏览器测试。

```powershell
& .\.venv\Scripts\python.exe -B trials\run.py --build $build --faults --allow-one-resend
```

[驱动](../../trials/run.py)先跑 Direct，再从新的浏览器配置取得第二批观测，关闭 Chrome 后才起平台。使用临时库和一次性凭据，不接受外部地址、任意请求或已有库。每轮结束销毁运行副本，构建目录含可复用的包、工具清单和摘要，复核后可单独移除。升级前排空旧实例，核对在途和读旧收据能力。

## 一次核验如何交付

1. **提交前**　本轮使用 `onceseen-evidence/1`。在控制服务配置 A 身份、安装版 `serve` 和客户端同时绑定同一名称与字符串版本，语义改变换版本。依 `Access.java` 给控制服务配置四把不同的必需密钥（调用方、Worker A、Worker B、交接）。给 A 父进程的 `AF_WORKER_KEY` 取服务侧 `AF_WORKER_A_KEY` 对应值。所有业务调用方共享 `local` 身份，不能隔离用户。适配器只取调用方凭据，Worker 父进程只取所配身份的执行凭据。安装版以完整 `--poll --track-instance` 登记轮询。登记错配或响应不明就退出，禁止改普通轮询。当前只有 A、B 两种可配置绑定，进程会顺序领取匹配任务，试验使用独立实例和空库。
2. **派发前校验**　只放行合成夹具。空候选直接给出“在本次范围内没有候选”，非法输入拒绝，已撤权或过期直接失效，均不调用核验函数、不提交 Run。正常输入在两路应用同一白名单。子进程复验，对绕过预检的非法输入返回业务拒绝，转换为 `REJECTED`。空候选误入 Worker 也拒绝。
3. **输入**　`Client.start(path, *, agent, version, input)` 的 JSON 正文只有 `agent`、`version` 和 `input`。SDK 另以 `Idempotency-Key` 请求头传递提交键。`input` 是一个 JSON 字符串，内层含一次性请求标识、合成查询线索、时间约束的强弱、1～3 条候选。每条仅含本次唯一证据键、相对时间关系、必要的证据类型和短摘录。禁止密钥、账号、完整网页、URL、路径和可执行指令。临时键在本机映射到来源、版本、片段与事件，不能凭键联网取文。
4. **执行与返回**　公开入口 `keplith_worker.serve(agent, version, function, convert, *, timeout_seconds=60)` 接收两个同步单参数回调。函数只收到字符串，转换器只收到函数结果。由函数保留请求标识和逐条判定，转换器把可举证的结果编码为 `Report(body, sources)`。正文是含请求标识、结论、逐项证据键和理由、是否建议补搜的 JSON 字符串。来源是按正文首次引用顺序去重的键列表。不得让模型选择文件、链接或触发工具。
5. **验收**　核对原请求、绑定、尝试、发布编号、当前查询代次和授权，再由应用校验内层结构、键序、真实证据、版本与理由。对未识别字段、重复键和越界值拒收。终态详情不回显原始输入，不能靠收据重建键映射。失去映射就不展示。打开前由本机重新确认权限和位置。

平台外层字段按 UTF-16 代码单元计数，名称和版本各 ≤128，输入、报告正文、未确认原文各 ≤65,536，来源 1～32 条、每条 ≤1,024，失败说明 ≤2,048。字符串不可全空白、带 NUL 或孤立代理码元。应用在序列化后校验，不能截断 JSON 或用占位来源凑数。平台不会替业务验证字符串内的 JSON。

| 业务判定 | 平台路径 | 两路共同的用户语义 |
| --- | --- | --- |
| 有支持证据 | `Report` → `succeeded` | 业务验收通过才显示“可能是这篇”，指出线索与未知项。 |
| 有可核实的排除证据 | `Report` → `succeeded`，每条被排除项都要有指向实际冲突的来源 | 仅能说“这组候选均不符合指定条件”。若条件只是模糊印象或有任何项无法排除，降为证据不足。 |
| 证据不足且无法形成有据报告 | 固定非空信号 `INSUFFICIENT` → `unconfirmed`、`rawReturn` | 提示线索不足，可追问。未交付报告，不计为已确认的零命中。其他原文保持待核对，不直接回显。 |
| 拒绝或执行异常 | `REJECTED`、函数或转换异常、无效返回、进程失败或本地超时 → 可发布 `failed` | 有失败收据才确认失败。保留本地检索能力，不能声称没有资料。 |

## 失联、撤权与迟到

**仅限合成联调。** 派发前试验服务持久关联试验号、步骤、核对请求 `request` 与路径。本机另存该请求的授权代次和证据映射。重复收到同一步骤只查进度。仅平台路径关联专属 SDK 记录、提交键与收据。深搜任务使用独立短期状态，不写入联调记录。

SDK 独占创建文件并刷新到磁盘，内有端口、提交键、完整请求与损坏校验值，随后才 POST。原库按调用方与提交键去重，名称、版本和输入字符串必须完全相同，重排内层 JSON 的字段也可能冲突。收到 202 后试验服务另存 Run ID（SDK 不回写原文件），按编号查 `attempt`、`worker`、`state` 和终态 `publicationId`，把平台事实和应用验收结论分开保存。同一请求只采纳一次。**未决时不另起 Direct，不换键，不把客户端超时写成平台失败。**

| 发生什么 | 责任与显示 |
| --- | --- |
| 受理回信丢失、普通 5xx、应用在记下编号前崩溃 | 显示“受理待核对”。有编号仅 `get`。无编号时 `resume(path)` 会再次 POST，可能首次受理。只有原记录完整、同调用方和原服务、原库历史连续且操作期间不切换、权限仍有效，维护者又明确接受可能首次执行，才允许原键原文重发。 |
| 409 冲突、容量不足、登记错版 | 提交冲突先查原键与输入。仅可信的 503 `RUN_CAPACITY_FULL` 表示本次未新建，不能排除此前已受理。满足上述条件后再限次重试。登记 409、旧服务不支持或登记回信丢失时不领任务，用 `waiting(run_id)` 复查。显示“核验尚未开始”须有零尝试证据。 |
| 等待超时、领取后发布前失联 | `wait` 只轮询 GET，停止等待后提示“结果待核对”。默认租期和总期限均为零，可能长期 `running`。仅正租期也不会自动重派。试验建议同时设正 `AF_ATTEMPT_LEASE_SECONDS` 和 `AF_RUN_DEADLINE_SECONDS`，该普通绑定只有一次授权。查到期扫描产生的 `RETRY_NOT_ALLOWED` 或 `DEADLINE_EXCEEDED`，不凭本机时钟推断终态。 |
| 发布成功后丢回执、旧结果迟到 | Worker 停止领取，维护者按原 Run 查同一发布编号和尝试，同库重启后再比对。未知状态或异常收据一律待核对。应用对重复结果去重，对已结束、被替换或失权的查询拒绝回显、缓存和补搜。 |
| 用户取消或等待中撤权 | 本机立即失效并清除相关映射。仅未到期的 `waiting/0` 可首次 `cancel`，竞争或响应不明查原编号。仅 `cancelled` 可显示平台已取消。`failed` 且 `recoveryFailure=DEADLINE_EXCEEDED`、`attempt=0` 也证明未获权，表示等待到期。该安装版绑定不支持运行中协作停止，排空也只阻止后续领取。界面区分“已停止显示”和“平台已取消”。不再重发原输入。 |

**同端口换成昨晚的备份怎么办？** 冻结新提交，保留受控原件，核对部署记录、备份窗口、应用关联、原收据和实际执行。`list_runs` 不能按提交键精确查找，禁止凭同名或最新任务认领。原库连续性不明就保留未知，禁止 `resume`。

## 一对可用于审查的合成消息

以下是 `onceseen-evidence/1` 的**内层**格式。下例把一次性标识缩写为便于阅读的标签。实际请求和各证据键均为 32 位小写十六进制串，互不相同，缩写不能直接提交。`input` 与 `Report.body` 各自承载一个序列化字符串。取[评测](../evaluation.md) Q01 的部分线索和 Q08 的错引反例。[合成夹具](../evaluation/fixture.yaml)中，`e1` 对应上周 `A1/v1/p2`，`e2` 对应本周 `B1/v4/p2`。映射和隐藏标签留在本机，不向 Worker 透露目标或转载关系。

```json
{
  "request": "q01-demo",
  "clues": ["长期记忆"],
  "time": {"range": "previous_week", "mode": "prefer"},
  "evidence": [
    {"key": "e1", "event": "foreground", "within": true, "quote": "图二把长期记忆分为三类。"},
    {"key": "e2", "event": "foreground", "within": false, "quote": "图二把长期记忆分为三类。"}
  ]
}
```

```json
{
  "request": "q01-demo",
  "decision": "possible_match",
  "checks": [
    {"key": "e1", "reason": "text_and_time"},
    {"key": "e2", "reason": "text_only"}
  ],
  "suggest_search": false
}
```

对应 `Report.sources` 为 `["e1", "e2"]`。Direct 也要核对业务结果和引用顺序。先交换来源，验正文与来源是否一致。再保留键序，互换两条理由。即使格式全对且两路一致，本机仍须拒绝把本周事件当上周证据。改稿 `A2` 不能继承旧段落，只有下载记录的 PDF `D` 不进候选。[字段校验](../../trials/evidence.py)与[独立判据](../../trials/oracle.py)分别检验协议与业务正确性。

## 副本与退出

- **试验服务**　SDK 请求文件是明文，损坏校验不提供保密或防篡改。把文件和关联记录放入仓外、仅试验账户可访问的目录，隔离不同批次。撤权立即禁用内容，最小对账编号与内容分开。结束或中止试验由维护者核对在途、关闭进程并清理，未决只保留受控的必要对账证据，禁止仓内留存。
- **执行侧**　父子进程通过临时文件传递 UTF-8 输入和结构化输出，可选计时另有临时目录。子进程与父进程同一系统用户，无恶意代码隔离。强杀后检查临时目录、孤儿进程、转储、测试代理与日志残留。禁止记录正文、密钥和原文。
- **平台侧**　PostgreSQL 的 `af_run` 保存输入、键和结果或原文，另有尝试和观测记录。取消不会删输入。未核实逐项擦除、备份与日志清理保证。首轮关闭非必要查阅、备份和追踪，核对后销毁隔离库及其临时卷，检查副本。真实数据在保留、撤销和删除闭环获批并通过前不得进入此路径。
- **禁止回取原文。** 安装版 `serve` 没有通用配置注入，子进程不继承平台凭据，缺少独立执行身份。不得把能直接换取内容的令牌放入输入。

## 首次联调的判定

1. **可安装**　验证构建、隔离导入与 Direct 独立运行。锁定合成任务、预期出处、相同依赖、时间预算和验收人。真实平台必须走已安装 SDK、独立控制服务、库、已登记 Worker 与收据查询，模拟响应只算适配器测试。
2. **可交付**　同批样本两路逐项比较。覆盖上表全部判定、空候选零提交、非法输入、软时间与硬时间、正文正确却错引、篡改两处引用、版本变化和撤权。即使两路一致也要独立对照标签与打开位置。拒收错引、零越权、零意外重发是必要条件。
3. **可恢复**　分别丢提交回信、登记回信和发布回执，切错版、断 Worker、模拟回退库、重放迟到结果。核查请求数、Run 数、尝试数、发布编号、函数实际调用次数、恢复人工步骤与残留。已发布丢回执应找回同一收据，错配登记应零尝试，不确定时保留未知。
4. **采用证据是否充分**　分别记录成功与故障的端到端延迟、额外进程和调用、内存、存储、按预算完成且业务合格的任务数、排障时间、接入和维护工时。超时与缺报保留在分母。缺失人时或频率就标未测，注入比例不能当真实频率。首轮只能提示代价，缺少[持续收益证据](../roadmap.md#何时继续用平台)。

原[两仓交接](../workflow.md#两仓怎样交接)约定保留问题复现依据。退出试验须先停新增、排空和逐笔对账，未决项不得改走 Direct。

### 复核索引

| 待核实行为 | 平台一手依据，按上方提交定位 |
| --- | --- |
| 责任与试用范围 | `docs/architecture.md`、`docs/roadmap.md`、`docs/decisions/0002-adoption-before-tuning.md` |
| 请求记录、重发、只读等待与响应校验 | `docs/run-tracking.md`、`docs/python-client.md`、`keplith/client.py` 的 `_record`、`start`、`resume`、`wait`，`keplith/protocol.py` 的 `validate_receipt`，`tests/test_client.py` |
| 安装入口与子进程 | `docs/python-functions.md`、`examples/installed-package/run_worker.py`、`worker/__init__.py`、`worker/function_runner.py` 的 `run_child`、`delivery`，`worker/worker_runtime.py` 的 `WorkerBinding`、`matches_receipt`，`worker/test_packaged_worker.py`、`tools/external-worker-test.mjs` |
| 原键去重、取消、授权与恢复 | `docs/run-recovery.md`、`docs/run-cancellation.md`、`docs/run-stop.md`，在 `control/src/main/java/cloud/agentflow/` 查 `RunAdmission.create`、`Runs.View`、`RunStore.complete`、`RunDefaults.maxAttempts` 和 `RecoveryStore.Status.decide`。测试见 `RecoveryPolicyTest.java` |
| 旧库与在途反例 | `docs/experiments/2026-12-30-control-restore.md`、`docs/experiments/2026-12-30-inflight-restore.md` |
