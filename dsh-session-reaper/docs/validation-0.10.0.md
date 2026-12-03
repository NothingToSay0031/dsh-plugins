# 0.10.0 实施、验证与上线记录

日期：2026-12-03（Asia/Shanghai）。结论：纯插件方案已实现并在线启用，配置已通过 ConfigEditor 保存；没有修改 DSH 核心安装包。

## 已交付的行为

- 所有驻留 Session（包括不到 2000 条的短会话）纳入事件树增量记账；384 MiB 高水位触发，跨周期继续向 307.2 MiB 低水位回落。
- 只对闲置至少 5 分钟且未受保护的候选会话采用 256 条／4 MiB 冷尾，并释放经行为验证可重建的派生缓存。
- 保留正常 2000 条／48 MiB 窗口；surface 范围最多保护回溯 20000 条，字节预算优先。Agent running／maintenance、新进入及近期懒载荷读取受保护。
- 替换按 128 个事件一批让出；8 ms 单片目标、500 ms 周期累积工作目标；每周期最多有效处理 8 个会话、扫描约 64 MiB 原事件估算工作量。同步单次操作可超过目标。
- 索引池 64 项／64 MiB，水合缓存 256 项／64 MiB；索引超大表的单个活跃 MRU 例外被显式报告。没有周期性强制 GC、堆快照、全图探针或其他插件所有的 Agent disposal。
- 已落盘事件才替换，日志只读；旧快照保持原内容。窄实例 `prepare` 适配器修复懒种子被核心严格快照拒绝的问题，真实 fork 在回收前后及插件停止后消息一致。
- 升级通过 Plugin Manager 正常重组 linked bundle，而非源码自动监听。当前 Host `hmr.root:[]`；本次无需重启应用或启动新服务器。

完整策略、配置与边界见 [README](../README.md) 和 [兼容说明](compatibility.md)。

## 安装版回归

运行环境：Desktop 2.0.24-next；DSH 0.2.2-rc.5；Electron 44.7.0；Node v24.21.0。

最终语法检查通过。安装版完整测试：**168 / 168 通过，0 失败，0 跳过**。隔离测试进程 old-space 上限为 256 MiB。

覆盖：短会话、配额公平性、全局高低水位跨周期继续回收、unknown accessor 不调用／不冒充完整、追加／日志换代／disposal 中途竞态、active／maintenance／读取保护、派生缓存失效和投影语义、空 zstd 帧回归、索引池驱逐／复用／限额、卸载残留读取与 fd 释放、实际 SessionStore fork、失败升级回滚、HMR 调用链内配置迁移重试、原生 Config 字段图、spill-policy 原始值与失败回退。

```powershell
npm run check
node test/run-installed.mjs 'D:\DSH NEXT\DSH NEXT.exe' 'D:\DSH NEXT\resources\app.asar'
```

## 隔离负载结果

工作区原始结果：[100 周期结果](../bench/validation-0.10.0-final.json)（测试脚本／原始结果保留在源码仓库，不随运行时包分发）。合成数据使用真实安装版 Session：50 个 900 事件会话 + 10 个 320 事件新短会话，共 48200 个种子事件，周期中另追加 100 个事件；测试完成约 5.5 秒。

| 指标 | 结果 |
|---|---:|
| 事件驻留估算 | 114.7 → 46.5 MiB，尾部平台不再上涨 |
| 非活跃长会话进入懒化 | 49 / 49；另 1 个活跃会话保持保护 |
| 新短会话得到回收 | 10 / 10 |
| 历史读取 | 100 次，0 失败；p95 0.401 ms |
| 单片 p95 / p99 / 最大值 | 8.77 / 14.66 / 42.4 ms |
| 超过 8 ms / 超过 16 ms | 70 / 4 片，共 560 片 |
| 派生重建 | 902 条消息，28.8 ms，无错误 |
| heapUsed（开始 → 周期结束） | 92.86 → 62.74 MiB；无强制 GC |
| 种子日志前后哈希 | 60 / 60 相同 |
| 300000 事件分块索引 | 300 帧，21 次 advance，约 166.7 ms，完成 |

这里刻意设 `globalResidentMB:32`，小于保留冷尾与活跃会话构成的下限，所以结果正确为 `unmet`，并未声称降到 32 MiB。短会话保留 30 个周期以测试其获得调度机会。300000 事件只做分块生成和索引扫描，不是该长日志上的完整 governor 回收周期。

```powershell
node bench/run-governor-soak.mjs 'D:\DSH NEXT\DSH NEXT.exe' 'D:\DSH NEXT\resources\app.asar' 'bench/result.json' --cycles=100 --shortHold=30
```

这是一轮短时合成负载测试，不是 30–60 分钟真实模型／工具的稳定性验证。计时包含机器竞争与自然 GC；8 ms 是协作目标，42.4 ms 最大值如实保留，不将测试结果表述为硬实时保证。

## 在线验证

- linked bundle 原本已经安装；重复 `install_bundle` 返回 already-installed，没有修改配置。改用 `set_bundle enabled:true` 正常重组，不通过卸载／先停用来升级。
- 初次激活暴露 timer 未声明依赖，已补入 hard inject 后重新激活成功。首次配置迁移继承 HMR AsyncLocalStorage，嵌套事务被拒绝；改为等普通 session/event 的新调用链重试，随后保存成功，并增加回归测试。
- 最终 Plugin Manager 结果：`application:applied`、`warnings:[]`。最新 loaded：版本 **0.10.0**，`configVersion:1`、`dryRun:false`、`forcedGc:false`；residency／derivedCache／forkCompatible／liveProtection 全部通过。
- 原生 Config 已由 live Inspect 确认：`status:schema`、`acceptsMissing:true`、`limitations:[]`，字段、类型、范围、默认值可发现。不是只根据工作区代码推断已生效。
- ConfigEditor 保存的配置保留用户日志路径、正常窗口、types、回读缓存；加入新预算／调度／索引参数，移除旧 gcEvery、snapshotMinMB、evictObservationCache。其他插件配置未改。
- 被动观察结果：[生产短时回收记录](../bench/deployment-0.10.0.json)。12:07:54 一轮有 180 个 Session，其中 24 个受保护；替换 **8444** 个事件，释放 **5** 个派生缓存，实际回收 **2** 个不足 2000 条的短会话，事件估算单周期下降 **33.2 MiB**，0 替换失败／0 Session 错误；索引池约 19.8 MiB。
- 12:09:04 最终原生 Config 代际重新组成功；12:10:04 连续周期已执行，兼容通过、无处理错误。该时刻估算仍约 **1317.6 MiB**，高于 384 MiB；活跃保护、冷却时间、处理配额与冷尾下限如实约束回收，不能写成“已压到预算”。短观察不足以归因整个 Host heap 或证明 OOM 从此消失。
- 确认现有 GUI 的 Client Inspect 能正常响应；未开启替代服务器。没有浏览器控制，未做实际图标／设置页面渲染检查。

## spill-policy 与用户体验

现有 Desktop 基础层 `maxInlineTokens:12500` 已生效，保持现值，不增加第二个截断器。安装版测试验证完整文本保存、首尾预览和恢复地址、canonical 程序值保持、read 例外、PTC 日志副本路径，以及存储缺失／失败时保留原文。会话查询缓存和独立 fatal-only crash capture 保持原配置。

Host-only 插件自动运行，无独立面板。中英文 inventory 描述已说明能力与反馈路径，原有 64×64 自绘 SVG 图标继续使用；README 为 detail fallback。反馈是 Host warning 和有界轮转 JSONL，告警全插件共用 5 分钟限频；完整计数仍在每周期遥测中。独立 UX 审阅无剩余 critical；英文 detail 当前回退中文 README，视觉渲染未验证。

## 边界

预算覆盖事件树估算及已知缓存引用关系，不覆盖全部 retained heap：外部持有的快照／请求数组、独立投影载荷、非事件状态、分叉和序列化／解压峰值仍可占内存。索引与回读缓存独立报告，不将估算下降说成等量的 V8 实际释放。保留尾部和活跃保护可形成长期高于预算的下限，插件不突破这些语义去追数字。
