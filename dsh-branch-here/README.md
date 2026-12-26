# 从此处分支 / Branch here

在同一个工作区里，你可以从当前进度继续探索，也可以回到一条已发消息之前，改好原文再发。

## 从当前进度创建分支

在输入框的「+」菜单中选择「从此处分支」，或输入 `/fork-here`。插件从客户端已看到的最后一条持久事件创建分支并打开。原会话保留，正在运行的任务继续由原会话管理。

## 从指定事件序号创建分支

在空白输入框的「+」菜单选中「从指定序号分支」，按 Enter 后在原生输入框里填写事件序号，再按 Enter。也可直接输入 `/fork-from-seq 1832`。新分支保留到指定事件（含该事件），原会话继续保留。序号从 0 开始，必须是已有的事件序号。客户端直接创建并打开新会话，不向模型发送消息，也不会在聊天中插入命令记录。

如果想排除一条追加消息，请用「撤回」。手动指定序号时，分支可能继承当时已排队的消息。

## 撤回一条消息

1. 把指针移到自己发出的普通消息或任务中途追加的消息上，点击「复制」旁的回转箭头「撤回」。也可以用 Tab 聚焦，按 Enter 打开确认框。
2. 点「确定」后，插件先归档原会话，请求 DSH 停止该会话的活动，包括子代理、后台命令和相关提醒。点「取消」、关闭按钮、遮罩或按 Esc 可以放弃确认。
3. 归档成功后，插件从该消息发送前的位置创建新会话，把原文放进输入框，等你编辑和发送。第一条消息之前没有事件时，使用原工作区和可用的助手预设创建空会话。

归档保留原会话的历史和原有文字草稿。新会话只继承切点以前的会话记录。已执行的文件修改和外部操作不会回滚。新旧会话共享工作目录，停止请求也不能保证外部进程已经退出。

- 只恢复文字，图片和文件需要重新添加。只有附件的消息无法撤回。请先处理正在发送、排队的消息和草稿里的未发送附件。
- 仅在有分支、归档和恢复权限的主会话中提供撤回。撤回首条消息需要创建空会话时，插件会在归档前检查新建权限。追加消息按入队前的位置分支。如果无法安全区分多条排队输入，插件会提示并保留原会话。
- 新会话已创建却未能加入原工作区时，插件会打开该会话、恢复文字并提示你检查工作区。
- 归档失败时不再新建会话。新建或回填草稿失败时，插件会尝试恢复原会话。已停止的任务可能需要手动重启。若分支已经创建，重试前先检查侧栏。

## 安装与检查

在插件目录运行 `pnpm install --ignore-scripts`，再通过 DSH「插件 → 添加插件」选择该目录。本地链接安装需保留插件目录及依赖。旧版独立 Rewind 可卸载，避免重复按钮。

运行 `pnpm run check` 和 `pnpm test` 检查语法和切点投影。在桌面版的 Node 模式下运行 `test/rewind.test.js` 还会检查安装版分支历史和客户端流程。测试不连接真实会话。

## English

**Branch here** in the composer **+** menu or `/fork-here` opens a branch at the latest committed event observed by the client. The original conversation and its work remain available.

Select **Branch at sequence** and enter a sequence number in the composer, or type `/fork-from-seq 1832`. The event is included. Queued messages at that point may also be inherited. The client opens the branch without adding a command row or sending a prompt.

**Retract** next to Copy on a sent message or mid-turn follow-up opens a confirmation dialog. Confirm to archive the conversation and ask DSH to stop its work, then open a new conversation immediately before the selected message was queued. Its text is restored as an unsent draft. Reattach files and images manually. The original text draft stays with the archived conversation. Cancel or press Escape to leave the conversation unchanged.

Both actions use DSH’s session APIs and share the original working directory. Neither rolls back file changes or external actions. The plugin rejects unsafe cuts and tries to restore the original conversation if creating or opening the new draft fails. Stopped tasks may need to be restarted.
