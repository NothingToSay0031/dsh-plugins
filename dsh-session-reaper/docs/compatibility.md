# 0.12 升级兼容与安全边界

## 运行时能力

优先原生 `Symbol.for('dsh.session.replace-event-residency')`；否则从运行 Host 安装解析 Session，在 detached 微型实例上验证后使用有限私有数据槽适配。不依赖当前目录或插件私有依赖图，不改核心文件或原型。

替换检查日志和事件身份；派生缓存额外检查精确 Session／SurfaceManager／state 原型、own writable 数据槽，并测试普通追加、替换压缩、batch、pending projection。只有通过时才提供 `dropDerived` / `cacheInfo`。drop 仅写 `derived=[]`、`derivedNodes=0`，保留 projectedMessages、surface、toolHistory、旧快照。

DSH 0.3 的运行时 `Session` 从 `@deepseek-ai/dsh-session-store` 解析，以 `Session.fromData` 构造。权威事件位于 `SessionData.events`，surface 仍有独立 `Session.log` 数组：提交前同时核对两边原对象和可写槽，双写并清 `data.eventsSnapshot`；保留已返回的冻结快照、State Map、数据绑定服务和所有权。未知数据类／自有方法覆写拒绝适配。

JSONL 后端还有 decoded-log handoff memo 与写句柄的 primed 前缀。回收前逐项核对具体实例、方法、所有权和物理 revision，只释放与已落盘当前文件完全一致、没有 torn/recovered 修复的前缀；否则返回 `persistence-retained`，不虚报回收。句柄 cursor、修复数据、锁及当前 writer 身份不变。

`cacheInfo` 只提供数字和惰性 seq 迭代器；不读 payload。分片间 cache generation／数量变化使估算回退 unknown。未知实现明确报告，不能清空类似字段冒充成功。

## 分叉与卸载

严格种子和 append 快照各会深复制完整历史，懒事件的非枚举元数据还会被 JSON 检查拒绝。具体 `PersistedSessionDataService.createData` 实例包装先核实服务和在线父数据，再逐事件决定能否共享。与父槽位身份一致的普通事件须验证深冻结 JSON，懒视图须有生成证书和重量，回读值逐条核实。`openWrite` 恢复中断轮次时生成的收尾可能只有内部消息冻结；这类事件、外来普通事件和合成尾部在排队前逐条调用原生 snapshot/freeze，不改父对象。继承标记检查、原生 checkSessionLog(shared-frozen) 与 surface 重放均保留。核实原生 pending 写句柄的 append/run/persistContiguous 路由和空状态后一次性原子写入。普通非 fork seed 和 append 不变。基类服务过期检查在 hook 前，排队后再核实生命周期。

返回前子懒事件换成独立子文件 reader，两个事件数组独立；父事件保持不变，父日志之后删除不影响子／孙分叉。父日志在写入期间被外部删除／换代则源 reader 拒绝，原事务报错；不会静默引用另一代内容。写入完成后建索引失败可留下完整 artifact，所有权仍释放，不声称已回滚已完成的发布。

残留懒事件在插件停止后仍可能被 fork，所以最小的无载荷缓存种子适配器随数据服务存活，不随回收器卸载。重装在同一实例上替换，无包装层堆叠。残留读取使用独立有界索引表，操作结束关闭 fd 与瞬时 I/O 缓冲；至多一张受字节预算约束的解码帧可保持温热，避免分叉对同一帧重复解压。测试涵盖正常 fork、停止后 fork、服务过期拒绝和旧卸载不覆盖新实现。

有界持久化只替换已验证 JSONL 实例的两个 encoder，原文件写入事务接受逐块 AsyncIterable。普通块上限 1 MiB；单条大事件独立保留并记录，绝不截断。完整 seed 仍在原子发布之前写完，不分批发布；原始格式、继承切点、句柄所有权、提前取消、失败回滚和关闭语义保持。卸载恢复原编码函数。

创建阶段串行，第一份工作集同步预约，后续准入计入活动预约、排队元数据及独立副本，出队时重新检查堆余量。普通可变对象重新称量，重复子树按 JSON 展开次数计。单次独立快照部分估重超过 32 MiB、不可称量、堆余量不足或原生回退与其他创建重叠时，以 `SESSION_REAPER_FORK_HEADROOM` 拒绝，不启动全量复制。无生成证书的旧代懒视图只能尝试受限回退。32 MiB 是复制估重限制，不是历史长度上限，也不是进程堆上限。原生构建 seed 数组、单事件编解码、重放和插件外部引用仍可能消耗内存。

## 数据与引用

磁盘 session 日志只读，未落盘事件不替换。旧冻结数组、请求消息和其他插件持有的引用不能强行释放。全局预算是事件树估算，不是所有 retained heap 的总量；投影独立内容等未完整计量的结构列在 README。

懒视图会在同步读取时解压；8ms 是可让出工作之间的调度目标，单帧解码／索引采用／存盘不是可抢占操作。遥测报告真实 maxSliceMs 和 overruns。

## 配置迁移与加载

0.10 保留用户的 types／路径／正常窗口，通过 ConfigEditor 保存一次带 `configVersion:1` 的配置，加入 384MiB 全局软预算、256条/4MiB 冷尾、500ms 周期工作目标和 64/64MiB 索引池；取消周期性强制GC、诊断快照／全图扫描和未经本版验证的观察缓存修改。

源码链接本身不等于热重载。当前 Desktop Host 配置 `hmr.root:[]`，修改文件不自动监听；正式安装／profile recomposition 后以 Plugin Manager application 状态和 loaded 日志的 version 为准。开发时不能靠停用线上回收器来保护半成品。

本版最低声明 `^0.3.0-rc.2`，实际针对 Desktop 2.0.28-next、DSH 0.3.0-rc.2、Electron 44.11.5 / Node 24.22.3 在独立进程运行测试；未来版本仍须通过行为门控。安装和生产验证结果见交付报告，不能根据工作区版本号推断已上线。
