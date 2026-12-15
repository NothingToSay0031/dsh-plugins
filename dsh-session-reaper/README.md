# 会话回收 / Session reaper 0.11.0

纯插件的会话载荷驻留治理：磁盘日志保持完整，只把已可靠落盘的内存事件换成可回读视图；新写入使用有界编码。不修改 DSH 核心安装包，不关闭别的插件创建的 Agent，不截断历史、不改变模型消息。

## 这版解决什么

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

当前 fork 经 `SessionData` 的绑定服务创建子数据，不再经过已删除的 `SessionStore.fork/create`。本版仅在经过验证的具体 `sessionData` provider 实例上包装 `createData`：为已识别的懒事件提供去除读取元数据的临时信封，由核心原有严格校验逐事件复制、冻结；不提前物化整份 seed。服务生命周期检查仍在此 hook 之前。最小种子适配器在回收器停止后保留，使已生成的懒事件仍能分叉；升级替换而不叠加。其余创建参数、继承切点、父会话信息及事件顺序不变。

编码适配只包装已识别 JSONL 后端实例的两个编码函数，使用运行时原生 `FileHandle.writeFile(AsyncIterable)`；不替换 `create`、句柄、锁或事务。原子发布前必须写完全部 seed，取消／错误清理与 append 回滚沿用核心实现。插件卸载时恢复原编码函数。fork 仍按核心规则保留完整事件树，插件消除的是全历史字符串和整批压缩拼接的额外峰值。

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
| types | 大载荷类型列表 | 允许懒化的类型；支持 `'*'`，默认保留小型 bookkeeping |
| logFile / indexCacheDir | 空 | 默认 `$DSH_HOME/logs/session-reaper.jsonl` / `$DSH_HOME/cache/session-reaper-index` |
| lazyLogFile | 空 | 专门指定回读日志，仅适合定向测试 |
| lazyOpen | false | 保留旧 opt-in 功能；默认 eager 让出式打开，避免把解压搬进同步 Session 构造 |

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

常见 mode：`active` / `hot`（受保护）、`active-archive`（运行中旧历史归档）、`resident`（无需处理）、`lazy`、`dry-run`、`indexing`、`index-deferred`、`cycle-deferred`、`work-deferred`、`lazy-unavailable`、`residency-api-required`、`persistence-api-required`、`persistence-retained`（尚有不可安全释放的写句柄前缀）、`changed`、`error`。

首次预算未达／未知、兼容失败或同步操作超时会限频写 Host warning，具体原因看 byReason。不要把“扫描条数”当作“实际已释放”。

## 验证

```powershell
npm run check
npm test
node test/run-installed.mjs 'D:\DSH NEXT\DSH NEXT.exe' 'D:\DSH NEXT\resources\app.asar'
```

普通 Node 无法读取 ASAR，安装专用测试会明确 skip；`test:installed` 必须使用当前 Desktop Electron，要求全量零失败、零跳过。覆盖增量预算／unknown、全局高低水位、短会话／活跃上下文保护、运行中 2000 条尾部与历史归档、持续追加及跨周期游标、未落盘重试、日志换代、缓存失效／投影、真实分叉、生命周期以及 spill 策略。离线负载测试与实际部署运行数字见 [0.10.0 验证与上线记录](docs/validation-0.10.0.md)，不把短时测试说成长时间稳定性证明。

0.11 的真实历史隔离测试：对发生 OOM 的会话按原 fork 规则继承 168,516 条事件，逐事件与源日志比较全部相同，子日志另有 1 条继承结束标记；505 个编码块，最大 1,048,573 字节，无超限事件。4 GiB old-space 下采样 heapUsed 峰值约 1,761 MiB、RSS 约 2,171 MiB，完整创建与流式比对约 13.1 秒。源会话只读，测试子日志位于独占临时目录并已清理。另有 452,722,855 字节 Unicode 历史在 256 MiB old-space 下完整写入、逐行校验通过；这些数字分别度量真实事件树和编码工作集，不混为同一负载。
