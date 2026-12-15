# RSI

Node.js 24+，仅用内置模块。入口：[发起者](<INITIATOR.md>) / [执行者](<EXECUTOR.md>)。Schedule 默认使用 `new_once`：首次新建，之后复用同一 Session；RSI 执行者通过 Collab 与发起者讨论。需要完全隔离时才改用 `new`。

## 查询

```powershell
# 工作区（含子目录）或单个 Session
node .\extract-sessions.cjs --workspace "E:\project" --since "2026-12-09T00:00:00+08:00"
node .\extract-sessions.cjs --session "session-xxx" --since "2026-12-09T00:00:00+08:00" --until "2026-12-09T12:00:00+08:00"

# 有状态审查：自动建立/续接 pending
node .\extract-sessions.cjs --state .\rsi-state.json --worker "<RSI Session ID>"
node .\extract-sessions.cjs --state .\rsi-state.json --status

# 第二次按需查证（索引只列工具调用摘要；详情才取完整原文）
node .\extract-sessions.cjs --state .\rsi-state.json --index --run "<runId>"
node .\extract-sessions.cjs --state .\rsi-state.json --detail "session-xxx:toolCallSeq" --detail "session-xxx:toolResultSeq"
```

默认日志根为 `~/.dsh/sessions`，支持 generation 4 原始及多帧 Zstandard。输出默认落到工作区或当前目录 `.rsi/`；`--data` 指定数据目录，`--out` 指定新轮次目录（查询详情时为文件）。每轮正文是 `messages.md` 索引，并为每个 Session 单独生成 `messages/<Session ID 编码>.md` 正文；各文件只含该 Session 消息，内部按时间顺序排列并标注角色、seq、时间和迟到标记，避免把不同 Session 的对话混在同一串转录中。工具/思考不随正文输出，`--index` 是紧凑导航表：按 Session 与工具分组，列调用数、首末 call ref、结构化错误数和最多五个错误 result ref；它不复制大段参数/输出。需判断因果时用 `--detail sessionId:seq` 精确读取完整事件，常见工具用法也可直接在 `messages.md` 中搜路径或标识符。命令行只返回路径与简短统计。

只清理已知注入结构：system-reminder、采样时间、压缩 checkpoint、RSI trigger，以及 Collab 的传输信封；保留真实反馈和重复纠正、代码/引用及 Collab 内容。原始证据始终可按 seq 取回，不做模糊语义去重。

## 进度与恢复

- [配置模板](<rsi-state.json>) 中 `lastTime` 只初始化一次；SQLite 是后续进度的唯一来源。默认 `sessionId: null`，按 `workspaceRoot` 审查该工作区所有 Session（含 archived）及子目录，不限负责人；只有显式配置 `sessionId` 才收窄为单会话。单会话与工作区各用独立配置；`dataRoot` 可选，建议每个配置独立目录。
- 范围 `[since, until)`，未给 until 则固定为调用开始时刻。物理追加位置与审查进度分开：后续索引只读新增字节/帧，时间筛选走 SQL；已索引详情只读目标行/帧，不重扫历史。仍需发现源文件、检查文件元数据。
- 有状态轮次纳入初始起点之后、until 之前的所有未提交事件。因此时间早于上轮边界的迟到落盘事件也会补入，并标为 `late`；已提交成员不重复，未来时间留待后续。初始起点之前的事件需另做历史查询。
- SQLite 写锁、唯一 pending 约束、revision 检查和原子提交防止并发覆盖。新进程默认返回未完轮次；日志缺口退出 2、不推进，重试同轮修复缺口。输出失败则事务回滚。
- 执行者 ID 自动持久登记排除，通过 `parentSession` 递归排除其后代。首次导入旧 RSI 历史时用 `excludeSessionIds` 或重复 `--exclude-session` 提供根 ID；协调者任务不默认排除。
- 审查和决定保存在每轮目录；`decision-history.md` 列出本范围所有既往已提交 review/decision 对。首次建立台账时，Worker逐份阅读并盘点所有历史建议及负责人的最终取舍，再查后续自然工作里的应用和效果；无证据就标未评估。负责人每轮在 `decision.md` 的 `## RSI 累积经验台账` 中维护完整状态和来源，Worker下一轮逐项复核活动/待观察条目；已拒/退役项保留处置记录，关闭项不需反复评估。Skill/工具/规则由负责人决定并落实。没有自然机会就继续标未评估，不把写入台账当作应用或效果。

协调者提交：

```powershell
node .\extract-sessions.cjs --state .\rsi-state.json --commit "<runId>" --review "<审查文件>" --decision "<决策文件>"
node .\extract-sessions.cjs --state .\rsi-state.json --check
```

提交校验输入完整、审查/决策非空、本轮参与者收到过已落盘 Collab 消息、调用 Session 为协调者，再在同一事务中推进时间。可选 `--discussion sessionId:seq` 精确指定消息；默认自动定位。重复提交不重复推进。磁盘镜像 `progress.json` 供阅读，`--status` 从数据库恢复权威状态。

`--check` 对未初始化、pending 或已提交产物缺失返回 2，用于查看本轮是否收尾。约束集中在现有提取/提交入口，不另加 Hook 或 CI。遗忘后重新运行会续接未完轮次；判断是否值得改变、是否真正改善工作，仍由双方结合实际结果复核。

验证：`node --disable-warning=ExperimentalWarning .\verify.cjs`，覆盖时间边界、迟到事件、恢复、提交、递归排除、seed、详情、紧凑工具导航、跨 Session 时间顺序与半写尾部重试。
