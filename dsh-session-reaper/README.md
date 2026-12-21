# 会话回收 / Session reaper 0.15.2

纯插件的会话载荷驻留治理：磁盘日志保持完整，只把已可靠落盘的内存事件换成可回读视图；新写入使用有界编码。不修改 DSH 核心安装包，不关闭别的插件创建的 Agent，不截断历史、不改变模型消息。

## 这版解决什么

- **分支和大日志排队**。创建 fork、打开大日志和直接解码大日志共用可取消的先进先出队列。每次处理一项，成功、取消或失败都会释放队列位置。分支在提交时固定历史切点，已完成的子会话可以继续并行运行。排队时间随前序任务耗时增加。
- **分批恢复大分支**。对达到 `lazyOpenMinMB`（默认 16 MiB）、带父会话标志的完整 v4 Zstd 日志，逐帧解码并校验。继承区间内可直接回读的指定类型保留轻量视图，分支独有的后续事件仍驻留。文件变更、残帧或不兼容情况交回原生恢复。`branch-open` 记录总事件数及视图数。
- **多会话列表**。在确认安装版 JSONL 接口兼容后，默认的目录查询并发数从 3 调到 12。其他并发设置不变。会话控制器可用时，空缓存可提前扫描目录和文件头。正式列表请求仍重新枚举项目和会话，合并尚未落盘的会话并复核文件版本。仅目录身份和时间戳不变时复用代际选择，最多 32,000 项，60 秒后重扫。单独打开、迁移、冲突检查走原生目录校验。卸载时还原接口和并发设置。
- **对话切换**。同一未打开会话的多个并发请求可等待首次加载完成，最长 1 秒。各自通过原生读取器重新核对版本、活动状态、投影和取消。没有缓存正文副本。`directory-warmup`、`directory-list` 和周期中的 `switchReads` 分别记录预读、正式目录查询和观察请求计数。目录计时不包含界面绘制。
- **长历史分支**。单个事件的多个惰性字段共用一次读取。按小批次将校验过的事件交给原生重放器，立即恢复临时日志中的轻量视图。自定义消息投影继续接收原始事件。`timing.reusedForReplay` 统计复用条数。
- **离线复测**。在安装版 Electron-as-Node 环境执行 `bench/session-list.mjs 6305 native plugin overlap`。基准创建临时合成目录，`overlap` 模拟客户端初始化与预读重叠 1.5 秒，计时从正式请求发出开始。
- **长历史增量记账**。首次核对完整日志。此后只计算追加和已确认替换的事件，再核对仍被引用的载荷。对无法验证的缓存保守计费，日志更换或缩短后重建。冷会话的估算只保留最近一次结果。运行 `node bench/ledger-tail.mjs` 可测 12 万条合成历史的追加和重复估算。
- **定位后台停顿**。周期统计中的 `scheduler.maxStepMs` 和 `maxStepStage` 标记最慢一次同步执行的耗时和结束阶段。一次执行可能覆盖几个操作，包含运行时暂停时间。
- **多扩展状态预热**。多个状态键共享同一批事件的调度，每批最多合并 32 倍状态计算量，每个键最多处理 16 条就检查时间预算。`bench/many-states.mjs` 使用安装版原生状态服务，校验 4 和 128 个状态键。
- **减少历史回读**。已经在内存中的 `append` 标记随事件保留。正文和替换来源列表仍按需读取。每次读盘保留来源检查，去掉同一次读取的重复 stat 和缓存状态全表统计。
- **可写恢复**。相同的预热策略也用于通过探测且至少 2,048 条事件的可写恢复。只读查询照旧。可能延长打开句柄到返回的等待，收益集中在首次构造与会话状态读取。记录 `restore-warmup` 的聚合耗时，不记录正文。
- **分片计算新分支的状态**。对至少 2,048 条、已提交且含懒事件的分支，在返回前用通过探测的原生状态函数预热。只交付完整成功的状态，失败、版本不符或卸载时由原版按需构建。遥测 `timing.warmup` 含耗时、分片和完成数。该工作计入 fork 耗时，目标是减小随后首次读取的连续停顿。

- **缩短大历史 fork 的连续阻塞**。在通过兼容探测的安装版上，按 `sliceBudgetMs` 和 `eventsPerSlice` 让出事件循环，覆盖校验、不可变性检查、顺序重放、编码准备与子文件重绑。仍然只发布一次完整的子文件。已核实恢复边界时，原生收尾逻辑只扫描可能影响未完成步骤的历史。每份子文件仍包含完整继承前缀。
- **限制 fork 创建期峰值**。核心原来会在子会话发布前两次深复制完整 seed。现在逐条核对父事件，只共享身份一致、已验证不可变的历史。崩溃恢复产生的未冻结收尾事件、调用方替换的普通事件和合成尾部各自独立快照并冻结，不修改父对象，也不会仅因一条普通事件而重复制整段历史。保留完整校验和单次原子持久化；返回前将懒事件绑定到子会话自己的文件。
- **减少排队内存**。等待中的分支只保留已固定的历史及必要的独立快照，重绑时直接扫描继承区间。堆余量紧张时释放插件缓存，减少每批校验的事件数。继承事件总量和堆余量均不触发拒绝。无法共享的可变或外部输入仍须能安全快照，独立复制估重上限为 32 MiB。
- **适配 DSH 0.3.0-rc.2 的 SessionData 数据所有权**。同时替换 `Session.log` 与 `SessionData.events`，失效数据层的快照缓存；异步读取、只读 view、后续追加看到相同事件。保留 State Map 和插件投影状态。
- **修复完整历史 fork 的编码 OOM**。JSONL 后端仍在原来的临时文件／fsync／原子发布与 append 回滚事务里写入，但逐块编码、压缩和写入，普通编码块最多 1 MiB；单个超大事件独立保真写入并计数。不会拼出数百 MiB 的全历史字符串，不截断 seed 或禁止 fork。
- **修复长运行会话绕过驻留窗口**。明确处于 running 的会话也会把已退出当前 surface、已落盘的旧事件转为按需读取；不再因整个 Agent 活跃而把几十万条历史全部留在内存。
- **修复跨周期回收游标**。成功分片的结束位置不再误记为失败重试点，工作配额耗尽后，下周期从已完成位置继续，而不是反复扫描同一段。
- **短会话也纳入全局软预算**。以前不到单会话 2000 条／48 MiB 的会话会被跳过；现在所有驻留会话都有增量记账和调度资格。
- **回收可重建的派生缓存**。除了日志懒化，冷会话还会通过行为验证过的实例适配器失效 `Session.derived` / `derivedNodes`；下次读取重建相同消息。
- **让出式调度**。8 ms 是每片目标，替换每批最多 128 个事件，单周期工作目标上限 500 ms，周期不重入。冷扫描、记账和回收之间让出事件循环。
- **缓存有界**。索引默认 64 项／64 MiB，载荷水合默认 256 项／64 MiB。正在同步读取的单张超大索引表允许一个明确的 MRU 例外；临时 I/O 缓冲优先释放。
- **无周期性强制 GC、无全图探针、无堆快照**。这里只治理明确拥有或经过验证的可重建驻留结构。

## 工作策略

### 正常与冷会话

闲置会话正常尾部保留 2000 条／48 MiB，并尽量保留当前 surface 范围（回溯最多 20000 条，字节预算优先）。新进入或日志数组换代的会话、近期懒载荷读取有 120 秒保护。

**运行中会话采用独立的历史归档策略**：必须同时通过事件替换、cache/surface 私有槽及 active 专项行为验证，才对 `min(日志长度 − keepLastEvents, 真实 surface 起点)` 之前的已落盘事件做 lossless lazy 替换。全部当前 surface、其系统头及最近 2000 条保持原对象；不使用 48 MiB／20000 条裁剪跨过当前上下文，也不清除 active 派生缓存。因此 2000 是默认尾部窗口，不是删除历史或强制截断当前上下文的条数上限。maintenance、未知 phase／缓存边界及近期读取仍受保护。

事件驻留估算超过 **384 MiB** 时，选择闲置至少 **5 分钟**的会话，优先闲置久的，目标降到 **307.2 MiB（80%）**。这些会话的尾部缩为 **256 条／4 MiB**，更早的允许懒化；最新单条即使超预算也保留。高低水位是 384 → 307.2；受配额限制跨周期处理时，即使先降到 384 以下，仍继续向 307.2 回落，避免在同一点来回驱逐。

每周期最多真正处理 8 个会话、扫描 64 MiB 原事件估算工作量；找不到日志／索引等待不耗“已处理会话”名额。长索引按轮转推进。配额、当前活跃上下文、尚未落盘、不可释放引用可能使目标达不到；冷尾与受保护会话还构成可能长期高于预算的下限。遥测明确记录原因，不突破当前活跃上下文保护。

读取保护是**近似策略**：可观察到懒视图读取、Agent 状态、事件追加及会话进入；纯粹读取仍常驻的原始对象无法通过现有公开 API 被完整观察。回到冷会话会按需解压，保护窗口防止马上再次驱逐，不会主动整段预热历史。

### 估算的口径

全局数字是事件树的保守软估算，不是整进程 heap 硬上限：

1. 普通事件按对象、键、UTF-16 文本等称量一次，后续仅称量新增事件；不做整段 JSON.stringify。
2. 已懒化且没有已知核心缓存引用的事件按轻量视图估算计入。
3. 若 `derived` 或 `projectedMessages` 仍引用某 seq，保守保留该事件原权重，**不把同一 log/derived 消息再加一遍**；projected map 不删除。
4. 缓存身份在分片间发生变化、未知 accessor、适配不兼容时报告 `unknown`，不能以 0 或推测值宣布成功。
5. 水合载荷和索引缓存另报字节，不直接与事件估算相加归因。外部持有的旧快照／请求数组、独立 projection 载荷、非事件核心／插件状态、序列化和解压峰值没有被这一个预算完整计量。

因此 `estimatedReductionMB` 是估算下降，不等于本次 V8 实际释放字节；查看 heapUsed 时还要考虑自然 GC 和其他工作负载。

## 安全与兼容

回收阶段只读磁盘日志；只替换帧索引确认已经可回读的事件。不动未落盘的尾部。每次提交都核对会话、日志身份及序号。闲置回收仍在活动修订或日志长度变化时中止；active 归档允许经过核对的尾部追加，每片重新验证真实 surface/cache 边界与固定切点，换代、截短、maintenance、待处理 replacement/projection 等变化立即停止。旧的冻结快照保持原内容。

优先使用识别出的原生 residency 能力；否则在当前安装的微型 detached Session 上验证替换、快照、派生、追加和投影行为，再核对真实实例的精确原型和可写数据槽。派生缓存能力单独验证，失败则不用。不会改 Session 原型或清理未知字段。

当前 fork 经 `SessionData` 的绑定服务创建子数据。插件包装已验证 provider 实例的 `createData`，并在恢复语义与路由通过探测时，临时包装在线持久化数据实例的 `fork`。已有第三方覆盖、无可识别 turn 边界或非原生实例沿用原路径。会话释放和插件卸载时清除自身包装。共享要求父会话在线、原生父数据及服务绑定可验证，且该事件与父槽位身份相同。普通共享事件必须是无 getter 的深冻结 JSON，懒视图必须有本插件生成证书和重量，其回读值逐条检查 JSON 和深冻结。其他普通事件在第一次异步等待前用核心函数独立快照并冻结。未知来源及无证书的旧懒视图不能直接共享。保留 `checkSessionLog`、继承标记检查和 surface 重放。分片验证使用绝对序号和独立的原生增量校验器。探测失败时保留整批验证。

编码适配只包装已识别 JSONL 后端实例的两个编码函数，使用运行时原生 `FileHandle.writeFile(AsyncIterable)`。认证的 fork 使用原生 `create` 取得尚未落盘的 pending 句柄，经精确路由和空状态检查后，调用原生 `run('append', ...)` / `persistContiguous`，避免 `append` 对完整 seed 的第二次深复制。**不拆成多次 append，不替换句柄或原型方法**；所有事件在一次原子 materialize 中写完，原生锁、序号、临时文件、fsync、发布及错误释放保持。发布后为子文件建索引并重绑懒视图；这一后置步骤若失败可能留下完整独立 artifact，绝不留下半份 seed。插件卸载恢复原编码函数并停用新共享分叉。

适配新版 Zstd 拼接帧解码行为：按标准帧／block 长度和 checksum 边界逐帧解码，不再依赖 `bytesWritten` 停在第一帧；读取头部不会把下一帧的残片一起解压。空帧处理保留，DSRI v3 索引格式不变；无效／损坏缓存重建，不放宽 seq 连续性与日志重写检查。

## 安装、升级与配置

通过 Plugin Manager 安装本目录或打包产物；不要直接编辑安装包或 profile 文件。

0.10 首次遇到没有 `configVersion: 1` 的旧配置，会通过正式 `configEditor.edit()` 保存一次升级：保留用户已有窗口、types 和日志路径，加入本版预算／分片配置，设索引 64 项／64 MiB、`lazyOpen:false`，移除旧的 `gcEvery`、probe/snapshot、观察缓存私有清理开关。若从 HMR 事务中激活，迁移等到下一次普通会话事件的新调用链再保存，避免嵌套重载；保存被上层覆盖或失败会告警，不能当作已保存。

配置行是**整体替换**。随包 patch 显式设 `dryRun:false`；代码默认 `dryRun:true`。未知／退休字段记录 `ignoredConfigKeys` 并限频提示，不会悄悄生效。数值范围和类型错误会拒绝配置。

| 配置 | 默认 | 说明 |
|---|---:|---|
| enabled / dryRun | true / true | 开关；dryRun 不替换事件、不失效派生缓存 |
| configVersion | 0 | 旧配置迁移标记；设 1 后保留你的自定义值 |
| intervalMs | 30000 | 周期间隔，至少 2000 ms |
| keepLastEvents / keepLastMB | 2000 / 48 | 正常驻留尾部；MB=0 关闭字节裁剪 |
| floorMaxEvents | 20000 | 闲置会话 surface 热范围最多回溯事件数；active 归档不使用此裁剪 |
| globalResidentMB / globalTargetRatio | 384 / 0.8 | 全局事件估算高水位和回落比例；MB=0 关闭全局软预算 |
| coldAfterMs | 300000 | 无记录活动达到此时长后可选为冷会话 |
| coldKeepLastEvents / coldKeepLastMB | 256 / 4 | 超全局预算时的冷尾；MB=0 关闭字节裁剪 |
| hotWindowMs | 120000 | 新进入／换代及懒载荷读取保护期 |
| dropDerived | true | 仅选中的冷会话失效经验证可重建的派生缓存 |
| sliceBudgetMs / eventsPerSlice | 8 / 128 | 单片目标和每批事件数 |
| indexBudgetMs / indexSlicesPerSession | 8 / 24 | 单次 advance 目标和每会话每周期次数 |
| indexBuildsPerTick | 2 | 无磁盘索引的冷扫描配额 |
| maxCycleWorkMs | 500 | 单周期累积工作目标，超过后留给下一周期；不可抢占单帧操作 |
| maxReapSessionsPerCycle / maxReapMBPerCycle | 8 / 64 | 有效回收会话数／原事件扫描工作量限制 |
| indexCacheSize / indexCacheMB | 64 / 64 | 索引池条目数／估算字节预算 |
| hydrationCacheSize / hydrationCacheMB | 256 / 64 | 回读载荷条目／保守字节预算 |
| pressureMB | 3200 | 高压下优先冷会话并释放插件 I/O／水合缓存，不强制 GC、不突破 active 当前上下文保护 |
| forkHeadroomMB | 512 | 预计剩余堆空间低于此值时，清理缓存并缩小校验批次 |
| types | 大载荷类型列表 | 允许懒化的类型；支持 `'*'`，默认保留小型 bookkeeping |
| logFile / indexCacheDir | 空 | 默认 `$DSH_HOME/logs/session-reaper.jsonl` / `$DSH_HOME/cache/session-reaper-index` |
| lazyLogFile | 空 | 专门指定回读日志，仅适合定向测试 |
| lazyOpen | false | 普通会话的按需打开开关。大分支的继承区间独立采用分批恢复 |
| lazyOpenMinMB | 16 | 进入大日志队列、尝试分批恢复的压缩文件大小阈值 |

`triggerMB` 为旧配置兼容值，全局记账不会因 heap 尚未达到旧触发值而跳过。

## 复用 spill-policy

当前 Desktop 基础 bundle 已配置 `maxInlineTokens:12500`，本版保持现值，不注册第二个结果截断器。现有策略把适用的大结果全文存入 spill 存储，内联保留首尾和恢复地址，canonical 程序结果不改；`read` 等例外和 PTC 路径保持原规则。存储失败保留原文并告警。这控制未来留存，工具执行期间的分配峰值不在其范围。

## 运行反馈

每周期一条轮转 JSONL（8 MiB + 一代备份），包含：

- `globalBudget`: estimateMB、beforeMB、budgetMB、targetMB、estimatedReductionMB、status（within-estimate/unmet/unknown）、complete、unknownEvents/unknownCaches、byReason、selectedIds、plannedOverageMB。
- `scheduler`: workMs（累积 CPU 工作时间近似）、wallMs、slices、maxSliceMs、overruns。单次同步解压／缓存采用／存盘可能超过 8 ms；超过目标如实报告，不承诺硬实时。
- `perSession`: events、residentMB、pinnedMB、keepFrom、floorTrimmed、coldBudget、touched、pending、failures、droppedDerived、mode。
- `hydration` / `indexPool`: 独立缓存容量、估算字节和命中统计；gc 始终 false。
- `compatibility`（loaded 行）：`dataBacked`、`forkCompatible`、`boundedPersistence`、`derivedCache`；不再把“store 没有 fork 方法”误判为 fork 已兼容。
- `persistenceEncoding`：编码块数、最大块字节数、超过块上限的单事件数。
- `forkResidency.sliced` 指示分片兼容探测，`tailScans` 计数已缩短的前置恢复扫描。`fork-residency` 完成行的 `timing` 分列 `captureMs`、`checkAndFreezeMs`、`surfaceMs`、`persistMs`、`indexAndRebindMs`、`validationSlices` 和 `maxValidationSliceMs`。`elapsedMs` 从出队开始，不含前置恢复、同步采集及排队。`maxValidationSliceMs` 只覆盖验证和重放。同步采集、单个大对象、超大未结束步骤、压缩帧处理、磁盘与 GC 仍可能超过预算。
- `forkResidency` 中 `sharedForks` 统计完成的共享分支，`reboundEvents` 统计已重绑的事件，`pressureYields` 统计高压下的让出次数。`snapshot-fallback` 表示原生快照回退，`detach-budget` 标明无法安全独立复制的输入。
- `historyQueue` 中 `active` 标识正在处理的任务，`queued` 与 `peakQueued` 是当前和峰值排队数，`waitMs` 为累计等待毫秒数，`completed` 和 `cancelled` 分别统计成功及排队中取消的任务。

常见 mode：`active` / `hot`（受保护）、`active-archive`（运行中旧历史归档）、`resident`（无需处理）、`lazy`、`dry-run`、`indexing`、`index-deferred`、`cycle-deferred`、`work-deferred`、`lazy-unavailable`、`residency-api-required`、`persistence-api-required`、`persistence-retained`（尚有不可安全释放的写句柄前缀）、`changed`、`error`。

首次预算未达／未知、兼容失败或同步操作超时会限频写 Host warning，具体原因看 byReason。不要把“扫描条数”当作“实际已释放”。

## 验证

0.13.0 在 Desktop 0.3.0-rc.3 上的[隔离回放记录](docs/validation-0.13.0.md)列出定时器迟到与端到端耗时。升级 DSH 后应重新执行安装版测试。

```powershell
npm run check
npm test
node test/run-installed.mjs 'D:\DSH NEXT\DSH NEXT.exe' 'D:\DSH NEXT\resources\app.asar'
```

普通 Node 无法读取 ASAR，安装专用测试会明确 skip；`test:installed` 必须使用当前 Desktop Electron，要求全量零失败、零跳过。覆盖增量预算／unknown、全局高低水位、短会话／活跃上下文保护、运行中 2000 条尾部与历史归档、持续追加及跨周期游标、未落盘重试、日志换代、缓存失效／投影、真实分叉、生命周期以及 spill 策略。离线负载测试与实际部署运行数字见 [0.10.0 验证与上线记录](docs/validation-0.10.0.md)，不把短时测试说成长时间稳定性证明。

0.11 的真实历史隔离测试继承 168,516 条事件，4 GiB old-space 下单 fork 采样 heapUsed 峰值约 1,761 MiB。它只把首条事件换为 lazy，未覆盖完整懒父历史、已有 Host 基线和并发 fork；本次事故暴露了这个盲区。另有 452,722,855 字节 Unicode 历史在 256 MiB old-space 下完整写入的测试，只验证编码工作集。

0.12.1 安装版回归 213 项通过、零跳过。覆盖恢复收尾、混合 seed 分离、父文件移除后的子与孙分叉、同一轮并发准入、取消、写盘失败同 ID 重试、复制上限及继承标记校验。`bench/fork-lazy-history.mjs` 在独立临时目录用真实故障日志构建全懒父会话，附加可配置基线并发 fork，逐事件流式比较每份子文件并检查事件总数；源日志只读。

2026-12-15 18:11（北京时间）线上小会话实测：boot `7529ed20`，一次真实继承式子代理 fork 在 89 ms 完成。1,397 条继承事件中共享 1,390 条，独立复制 7 条恢复收尾；`sharedForks=1`、`fallbackForks=0`，下一次采样队列和预约归零。该次 `rebound=0`，大规模懒历史另在独立进程测试。

0.12.1 大历史隔离实测：old-space 1 GiB，附加 256 MiB 常驻基线，水合预算 16 MiB、堆余量 128 MiB。两个并发请求各继承 169,809 条懒事件（单份估重 1,136 MiB），创建阶段最大并发 1，分别耗时 60.5 和 56.2 秒。共享成功 2 次，回退 0 次，子文件共重绑 339,618 条；逐条内容和文件事件总数校验均通过。全程 178.6 秒，采样 heapUsed 峰值约 549 MiB，RSS 峰值约 975 MiB，均含基线。与 0.11 的负载及参数不同，不能直接换算降幅或视为线上内存上限。
