# 压缩信封 / Compaction Envelope

给压缩（compaction）的摘要请求补两件事：带上当前会话实际使用的 `reasoningEffort`（思考强度）以命中提供方的 prompt cache；以及在 UI 里换了模型之后，**用新模型去压缩**，而不是继续用历史上一条请求的模型。

## 为什么需要

### 一、effort 缺失导致缓存命中率为 0

`@deepseek-ai/dsh-compaction-basic` 生成摘要时，会把当前会话的消息重放一遍再追加总结指令，但**不传 `reasoningEffort`**。而网关的 prompt cache 按 `reasoning_effort` 分命名空间：`max` 是独立的一份，`high` 与不传共用另一份。于是：

- 会话按 `effort=max` 运行时，摘要请求落到「不传」的命名空间；
- 重放的会话消息一条都命不中，只能复用静态的 system + 工具 schema 那一段。

同一网关、同样消息前缀的 A/B 对照：摘要请求带上会话的 effort 后缓存`cacheReadTokens` 实测约为输入 token 的 98%，不带则为 **0%**。

### 二、UI 选的新模型不参与压缩

`compaction-basic` 解析摘要目标模型的顺序是：

1. 最后一条 assistant 消息实际回答使用的模型（durable 投影）；
2. 会话最近一次 `request/header` 的路由；
3. Agent options。

而在 UI 里换模型走的是 `session.selectModel` → `agent.model.select()`，它只写入一条 durable 的 `model/selection` 事件（`modelSelection` 投影里的 `pending`）。**这条选择完全不在上面的顺序里**，于是你在界面上选了新模型之后，直到新模型真正回答过一次请求，压缩仍然用旧模型做摘要。上游注释也明说了：「A model selected for a later request is not used.」

对 1M 窗口的模型来说这通常不会立刻出事，但换成小窗口/不同 effort 的模型时，摘要会继续跑在旧模型上，既不符合预期，也拿不到新模型的定价与缓存。

## 做法

在 `llm.stream` 入口包一层，只处理 `purpose === "compaction"` 的调用：

1. **补 effort**：调用自己没有指定 `reasoningEffort`、且路由与会话一致时，补上该 `sessionId` 实际路由使用的 effort。
2. **跟当前选择**：`ctx.agents.get(sessionId).model.current()` 拿到会话当前选择（`pending` 优先，即「UI 里刚选、还没发过请求」的那个），与调用携带的 provider/model 不同就改写到新模型。

改写前先向 `ctx.llm.resolveModelInfo()` 问清新模型的能力，并按以下规则收敛：

- **窗口不够就不改**：新模型的 `contextWindow` 小于会话当前实测 token 数时，保留原路由的摘要（否则摘要请求本身会超出新模型窗口而失败），日志里说明原因。
- **effort 只发模型认的**：优先用选择里的 effort；该模型不支持时，退到路由的 effort（若新模型支持）；两者都不支持就不传，交给 adapter 默认。绝不发模型未声明的档位（服务会在派发前直接拒绝）。
- **摘要预算跟着新模型**：`compaction-basic` 按「摘要目标模型自己的策略」定价——该模型的 `modelPolicies` 行，没有则全局 `maxTokens`。换模型后按新模型那条策略取预算，再以新模型的 `defaultMaxTokens` 为硬上限截断。所以既不会沿用它不认识的旧模型预算，也永远不会要求超过新模型能产出的量。注意预算不是模型上限：模型上限只在页面选「不单独限制（用模型自己的输出上限）」时才成为策略值。
- 其余字段（`messages` / `tools` / `toolHistory` / `sessionId` / `signal`）原样透传。

改路由时会**同步改写调用方传入的那个 options 对象**的 `provider`/`model`：`compaction-basic` 正是用这个对象记录 durable 的 `compaction/summary` 事件，不改的话日志与会话记录会写着旧模型、实际却是新模型跑的。除这两个字段外不修改调用方对象（`maxTokens` 只改传给流的那份拷贝）。

不用框架的 `llm/stream` waterfall 拦截点，是因为它的监听器签名只有 `(options, next)`，`next(...)` 不会把修改后的参数带给下游或内置实现——监听器只能整体替换返回的流，从而跳过下游监听器和内置的失败包装。要「只改必要的字段、其余全不动」，只能在更外层入口做，waterfall 仍然照常运行在改过的 options 上。

## 配置

在 profile 的 `cordis.patch.yml` 对应行上加 `config`：

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | `false` 时完全不安装。 |
| `followSelection` | `true` | `false` 时关闭「UI 选的新模型用于压缩」，只保留 effort 注入。 |
| `requireSameRoute` | `true` | 仅当事件里的 provider/model 与会话路由一致时才补 effort。摘要模型被单独指向别的模型（`summarizationModel`）时，阻止把会话的 effort 硬套过去。 |
| `diagnose` | `true` | 记录每次压缩流的 chunk 统计（见「诊断」）。 |

## 行为与边界

- 解析不到会话、会话已删除、路由里没有 effort → effort 不补，原样调用。
- 没有当前选择、选择与调用路由一致 → 不改路由，只走 effort 逻辑（摘要因此仍是重放前缀的一部分，缓存收益不受影响）。
- 新模型窗口装不下当前会话、或能力查询失败 → 保留原路由摘要，`stats.skipped` 里记 `window-too-small` / `reroute-error`，并打一行 warn。
- 包装层内部任何异常都回退成原始调用，**不会让模型调用失败**。
- 服务不可写（被代理或冻结）→ 报告 `not-writable` 并保持不安装。
- 卸载时恢复原 `stream`。
- effort 注入值仍要过服务自己的校验（必须在该模型的 `reasoning.efforts` 里），撞上「header 里的 effort 过期」的竞态时后果也只是这一次摘要被拒（`UNSUPPORTED_REASONING_EFFORT`），不会损坏会话。
- **改模型会失去这一次的 prompt cache 前缀复用**（不同模型/提供方本来就不共享缓存）。这是「用新模型压缩」的代价，只在真的换了模型时发生。
- **阈值与保留量仍按已路由的请求定价**：`compaction-basic` 用最近一次 durable 请求的窗口、`maxTokens` 与 `ratio` 算触发点和保留尾部，本插件只改摘要调用本身。换模型那一次由上游的 model-switch 监听器按新 header 定价，所以实际触发点是对的；同一路由内的常规压缩不受影响。
- 并发安全：每次调用都在自己的 `sessionId` 上现算选择与能力，没有全局状态、队列或锁；多路会话同时压缩互不影响。

## 热重载

改完插件不必重启 Host：`@deepseek-ai/dsh-hmr` 会重新导入变化的文件。包装层自带撤销函数，新实例先撤销旧包装再安装自己的，所以重载是**替换**而不是叠一层。早于该机制的版本安装的包装没有撤销函数，此时会再套一层并在日志中说明；内层运行时 `reasoningEffort` 已存在，会直接跳过，压缩调用仍然只被改写一次。

安装成功以属性写入成功为准（服务可能用写入前的值回应一次属性读取，不能以回读判断）；写入失败时把障碍写进日志并保持不安装。

## 诊断：摘要为什么是空的

`dsh-compaction-basic` 在流结束后要求至少有一个非空 text 块，否则抛 `summarization produced no text summary content`。这条错误只出现在 `finish.kind === 'stop'` 时，而从外面分不清三种情况：

- 模型把请求当成了工具调用轮次（请求带着整个会话的 `tools` 且没有 `toolChoice`），只输出了 tool-call；
- 只输出了 reasoning 就正常结束；
- 流被网关掐断、连 finish 块都没有——装配器在没有 finish 块时默认返回 `{ kind: 'stop' }`，静默截断也会走到这条错误上。

包装层在原样透传的同时记录每条压缩流：各类 chunk 数量、text / reasoning / toolArgs 字符数、finish 原因（`none` = 没有 finish 块）、上报的 token 数、本次注入的 effort，每次压缩调用打一行日志，例如：

```
compaction-envelope: ... produced no text (text=0 reasoning=812 toolArgs=1433 finish=stop tokens=2245 effort=max chunks=block-start:2,tool-call-delta:37,finish:1)
```

同样的内容也挂在 `llm[Symbol.for('@local/dsh-compaction-envelope.stats')]` 上，便于不读日志直接核对：`lastStream`（最近一次压缩流）、`lastReroute`（最近一次换模型）、`rerouted`、`skipped`。`diagnose: false` 关闭统计（流仍原样透传）。计数不改流：chunk 按原对象、原顺序 yield；消费方提前 break、抛错或正常结束，都在 finally 里报告一次。

## 安装

在 profile 的 `package.json` 里加依赖并挂进 `dsh.profile.bundles`：

```json
"dependencies": { "@local/dsh-compaction-envelope": "link:<本插件目录的绝对路径>" }
```

```json
"dsh": { "profile": { "bundles": ["@local/dsh-compaction-envelope"] } }
```

插件自带的 `cordis.patch.yml` 会插入配置行，重启客户端后生效。插件管理页的标题、简介来自包内 `locale/en.json` / `locale/zh.json` 的 `meta`，图标来自 `icon.svg`。

## 验证

```bash
npm test    # node --test test/*.test.js，48 个用例
```

覆盖 effort 注入条件、路由不符、会话缺失、异常回退、卸载还原、重载接管、不可写服务、多路会话交错、压缩流透传与计数，以及换模型改路由（窗口不足保护、effort 收敛、摘要预算跟随新模型策略并按模型上限截断、显式摘要目标优先、诊断字段回写）。

启动后日志（`~/.dsh/logs/` 下对应 profile 的日志）应有：

```
compaction-envelope: installed; compaction calls inherit the routed reasoning effort and follow the session's current model selection
```

每次注入另有一行 `compaction call inherits reasoningEffort=...`；每次换模型压缩另有一行 `summarizing with <新模型> (current session selection) instead of routed <旧模型>`。再看会话文件里的 `compaction/summary` 事件，`provider`/`model` 应为实际使用的模型，`usage.cacheReadTokens` 应从几千跳到接近输入 token 数。

## 什么时候可以删掉这个插件

上游 `compaction-basic` 的 `summarizeWithLlm` 把 `reasoningEffort` 一并从路由配置转发、并让摘要目标跟随 `modelSelection` 之后，本插件就是多余的。

