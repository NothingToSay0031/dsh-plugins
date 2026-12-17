# 从此处分支 / Branch here

独立的 DSH Client 插件，在输入框左下角的“+”菜单中增加“从此处分支”。也可以输入 `/fork-here`。操作会从当前客户端已观察到的最新已提交事件创建分支，并打开新会话。

## 行为

- 读取当前会话事件窗口中的最新持久事件序号作为精确 `atSeq`；不把尚未提交的实时流片段当作切点。
- 使用 DSH 的 `uiWorkspace.forkSession`，保留 Host 的 SessionData fork、标题递增、工作区挂接和权限校验流程。Host 会在 fork 时为未结束 turn 补齐边界事件。
- fork 在 Host 上经由 Session Controller 创建，因此已启用的 `session-reaper` 会执行其 fork 准入、堆余量和有界副本保护。插件不复制历史或自行构造 Session。
- 同一源会话正在 fork 时，后续点击会被忽略，不会创建并行副本。操作失败时会显示原因；部分成功的错误会发到已打开的分支，若无法打开分支，则在原会话说明分支已创建并提供其 ID，方便从侧栏打开。

## 安装

在 DSH 的 **插件 → 添加插件**中选择本目录。

## 已核对

运行时 Client Service 检查确认 `uiWorkspace.forkSession` 支持 `atSeq`；Host 源码确认 fork 在发布前解析父会话工作区并附加子会话。启用 `session-reaper` 时，fork 会执行其内存准入策略。

## English

This standalone DSH Client plugin adds **Branch here** to the composer **+** menu. You can also enter `/fork-here`. It creates a branch from the latest committed event observed by the current Client and opens the new Session.

### Behavior

- The fork cut is the greatest durable event sequence in the current Session event window. Live assistant chunks are excluded.
- The plugin calls DSH `uiWorkspace.forkSession`, preserving Host SessionData creation, title handling, workspace attachment and permission checks. The Host balances an unfinished turn at the fork boundary.
- The Host Session Controller performs the fork, so an enabled `session-reaper` applies its fork admission, heap-headroom check and bounded-copy policy. The plugin never copies history or constructs a Session.
- Repeated activation while the same source Session is being forked is ignored, so it cannot start a parallel copy. Failure notices are routed to the source or the visible child Session as appropriate.

### Install

In DSH, choose **Plugins → Add plugin** and select this directory.

### Verified APIs

Runtime Client Service inspection confirmed `uiWorkspace.forkSession` accepts `atSeq`. Host source inspection confirmed that fork resolves the source Workspace and attaches the child before publishing success. When `session-reaper` is enabled, its fork admission policy applies.
