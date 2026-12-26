# 自主会话协作 / Autonomous Session Collaboration

让同一 Host/profile 下的独立会话自动协作：人只需把任务交给 Agent，无需维护通讯录、勾选工作区或手动发信。不修改 DSH Core。

## 2.6.1 回执性能

- 投影在首次写入和恢复时缓存回执键的插入顺序。接受与入模仍分别记录，原有淘汰顺序和检查点格式不变。
- 重试发送时先校验请求指纹。已确认和已拒绝的请求直接返回持久化结果。未决请求仍查证投递记录，同一批次同一冷目标只打开一次日志。查不到证据时继续返回 `unknown`，不会自动重发。
- 回放冷日志每 16 条检查一次耗时，目标每 4 ms 或 2,048 条让出事件循环。单次读取和 Host 打开日志仍可能耗时。取消或卸载会释放观察句柄，未完成的回放结果不会写入缓存。
- 在插件目录执行 `node bench/receipts.mjs` 可复测。基准使用 1,000 条合成协作消息与 10 万条内存事件，统计枚举次数、已确认重试的日志打开次数、回放和首次 `setImmediate` 等待中位数。数据不含真实磁盘读取及界面绘制。

## 使用逻辑

- 同一 Host/profile 中所有未归档的独立会话（包括已关闭会话）均可通过 `collab_discover` 列举或搜索；不包含调用者自身和原生 subagent，查询不会唤醒会话。每行返回 `status`：`running`（运行中）、`idle`（空闲）、`closed`（已关闭）、`blank`（空白，仅精确 id 可见），发送前可据此判断对端状态。创建协作者时，用 `include_workspaces: true` 获取工作区 ID。
- 创建后从未收到消息的空白会话默认不参与列举；用 `session_id` 仍可精确指定。
- `collab_discover` 默认每页 20 条，支持 `offset`（默认 0）和 `limit`（1–100）。返回 `total`、`offset`、`limit`、`nextOffset`；保持筛选条件不变，将 `nextOffset` 作为下一页的 `offset`，直到其为 `null`。先筛选后分页，按 Session ID 排序；新增或归档会话后如需完整快照，应从第一页重新遍历。
- 对单一目标使用 `collab_send` 发送任务；回复使用 `collab_reply`。
- 若同名会话无法区分，Host 会请用户选择，不会猜测或群发。
- 创建独立协作者时用 `collab_create_session`；通常先查候选模型，并仅在需要时指定工作区、推理强度或预设。
- 协作者用完即归档：`collab_archive` 只允许**创建它的那个会话**调用（谁创建，谁归档），按名称或 `session_id` 指定；不会唤醒已关闭的协作者。对端仍在运行（包括等待审批/回答）时 Host 会拒绝归档并返回 `PEER_ACTIVE`，本插件不会强制停止它；等它结束或请用户停止后再归档。重复归档幂等返回 `already-archived`。
- 创建数量**不设硬上限**：活跃（未归档）协作者超过软阈值 64 时，`collab_create_session` 结果附带 `hint`，提醒用 `collab_archive` 归档不用的、或复用现有会话；已归档的协作者不计数，归档即释放名额。

## 工具一览

| 工具 | 作用 |
| --- | --- |
| `collab_discover` | 按名称或文本查找协作者；需要时列出工作区 |
| `collab_send` | 向另一个会话发送协作消息 |
| `collab_reply` | 沿原线程回复收到的协作消息 |
| `collab_history` | 查看最近发送和收到的协作消息 |
| `collab_models` | 查询候选模型、可选强度与默认候选 |
| `collab_create_session` | 创建新协作者会话并下达初始任务 |
| `collab_archive` | 归档自己创建的协作者（仅创建者可调用） |

## 唯一设置：候选模型与可选强度

侧栏「更多」菜单里的「自主协作」打开设置页，与代理调度台设置 subagent 的方式一致，但保存的是本插件自己的候选模型：

1. 从模型目录添加候选，列表从上到下即能力由低到高；同一 provider/model 只能出现一次，不在候选里的模型不能被创建使用。
2. 每个候选勾选允许 Agent 使用的推理强度，并从勾选项里选该候选的默认强度；不支持推理强度的模型不显示虚构选项。
3. 从候选中选一个全局默认候选：创建协作者时省略 `capability`/`model` 就用它，该候选的默认强度同样生效。也可以只传 `capability`、只传 `model`，或两者同时传；同时传时两者必须指向同一个候选模型（`model` 可用 `collab_models` 返回的 `provider/model`、模型 ID 或显示名），否则拒绝创建并返回 `INVALID_INPUT`，不会擅自选用其中一个。
4. 配置自动保存。Host 会校验强度是否受提供方支持并已勾选、默认模型是否属于候选，以及保存修订是否最新。
5. `collab_models` 默认返回候选及 `capability`（1..N）、每个候选取值为 `default` 的默认标记、可用 `efforts` 与该候选的 `defaultEffort`，Agent 不需要猜强度；`include_presets: true` 时附带预设列表。
6. 存量设置会自动迁移：旧的模型排序按原顺序变成候选，并把当时支持的强度全部勾选、最高档作为默认。移除或失效的模型保留在候选里显示为不可用，需用户自行删除。
7. 页面右上角的「归档空白会话」会归档所有从未收到消息、且当前没有打开的空白会话（官方侧栏不显示它们，因此只能在这里清理）；正在打开的空白会话会被跳过。

## Read-only Host API

Other plugins can call `await ctx.get('sessionCollaboration')?.listCandidateModels(signal)`.
The method returns `{ models }`, using the exact same row builder as `collab_models`:
`model` (the full provider/model identifier), `name`, 1-based `capability`, optional
`default: true`, allowed `efforts` and `defaultEffort`. Candidates that cannot resolve
are omitted from this Agent-facing roster; the settings snapshot still retains them so
the user can remove stale entries. Order, membership and defaults come from the current
saved Collab candidate settings on every call, not the broader LLM catalog. No live Agent,
new Agent tool, preset lookup, settings write or Session creation is required. The
optional AbortSignal cancels reads; calls during plugin shutdown reject with `STOPPED`.
Consumers should resolve the optional Service on each refresh and handle it being
absent when Collab is disabled or has not yet been updated.

## 状态与边界

- Peer 消息是协作者提供的任务内容，不会改变你的权限。
- 创建记录（`kind: 'create'`）是 `collab_archive` 的持久归属凭证，不参与发送记录的定期裁剪；裁剪只清理 `send` 记录。
- 工具输入和模型返回仅使用 `capability`；存储契约只为读取既有请求记录保留旧 `difficulty` 字段，避免严格校验使历史请求无法加载。新请求不写入旧字段，工具不接受旧参数别名。
- `collab_history` 默认每页 5 条、`limit` 范围 1–50，正文仅返回最多 240 字符的短 preview（继续使用兼容字段 `text`，截断时带 `truncated`）。按时间倒序分页；`before` 保持兼容，`cursor` 是别名，两者同时提供时必须一致。可用 `thread_id` 或 `peer_session_id` 缩小到单一线程/协作者后继续分页；`after: id` 增量读取该记录之后的新消息，按时间正序返回，继续将 `nextCursor` 作为 `after`，`hasMore` 表示是否尚有新记录。`after` 不能与 `before`/`cursor` 混用；cursor 必须属于同一筛选结果，否则返回 `INVALID_CURSOR`。
- 需要完整正文时调用 `collab_history({ message_id: id })`，只允许读取自己发送/收到的记录，返回 `full: true`；`collab_reply.message_id` 使用 history 返回的记录 `id`（也是 relay 文本内的 Collaboration id），不是内部 relay message id。
- `collab_send` 保持单条调用兼容，也可传 `batch`，一次向多个指定会话发送消息；每条有自己的目标、`text` 和 `request_id`，结果按输入顺序返回并保持逐条幂等。批量模式不能混用顶层单条字段；失败不会影响其他条目，也不绕过归档、子代理和同名目标确认。重复请求不会重复投递，部分重试只投递新条目。
- 可选 `digest` 是调用者提供的共享 untrusted context，会随批量消息发送；不会代替正文、合并 request_id 或提升权限。历史中每条保留自己的正文和摘要，仍可单独回复。重复发送必须保持摘要和正文一致。
- `collab_create_session` 成功返回 `sessionId`，可用于后续精确发送/归档；结果为 `unknown` 时也返回已分配 id，便于检查创建结果，不盲目重复创建；`rejected` 不返回新会话 id。
- 投递成功不代表任务已完成，结果以协作者的回复为准。

## 开发与测试

```bash
npm test    # node --test test/*.test.js
npm run check
```

入口是 `index.js`（注册 Host 能力与仅供候选模型设置的认证 API），领域逻辑在 `core.js`，`contracts.js` 是存储/工具/投影契约，`client.js` 只提供候选模型设置页，不导入私有 UI 包。
