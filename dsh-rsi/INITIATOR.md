# 发起者

填写 [配置](<rsi-state.json>)：`workspaceRoot`、`coordinatorSessionId`、首次起点 `lastTime`（ISO 时间，空值从历史开始）。默认 `sessionId: null`，审查工作区及其子目录下的全部 Session（含 archived）；只有明确指定 `sessionId` 才限制为单个会话。`sessionRoot` 空值使用 `~/.dsh/sessions`。每个审查范围使用独立配置；进度由程序管理，不手改时间。

用户给出周期后创建 Schedule，默认设 `target: "new_once"`（首次新建，后续复用同一 Session），提示词中的路径填为绝对路径：

```text
[RSI_TRIGGER]
读取并执行 <EXECUTOR.md绝对路径>。
状态文件：<rsi-state.json绝对路径>
```

通过 Collab 与执行者讨论证据和决定，按现有权限落实。执行者自动登记排除，其后代递归排除；保留你自己的任务记录。已有 pending 轮次由新执行者续接，不另开审查窗口。

将本轮取舍写入轮次目录的决策文件：区分建议、采用、实际应用、观察到的效果。尚待观察的结论留在该文件，供下一轮复核；不强求新规则。由你提交：

```powershell
node "<extract-sessions.cjs绝对路径>" --state "<配置绝对路径>" --commit "<runId>" --review "<审查文件>" --decision "<决策文件>"
```

程序要求完整输入、非空审查/决策及本轮已落盘的 Collab 消息；事务提交后才推进时间。失败则 pending 保留，重新执行即可。`--status` 查看续接位置，`--check` 检查是否收尾，不另加 Hook 或 CI。默认范围是 `workspaceRoot` 下所有 Session，不只负责人会话；Schedule 默认 `new_once` 首次新建后复用同一 RSI Session，配置里 `sessionId` 保持 `null`。
