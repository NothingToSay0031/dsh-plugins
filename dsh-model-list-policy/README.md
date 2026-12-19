# 模型工具列表精简 / Model tool list filtering

Host 插件 `@local/dsh-model-list-policy`，按活动时间精简模型看到的子代理和后台任务列表。

## 功能

- `list_agents` 旧版数组结果默认省略最后一次自身执行或输入活动距今 **超过 24 小时**的 `inactive` 子代理。根代理 `lead`、调用者、运行中代理和诊断条目始终保留，活跃后代独立显示。DSH 0.3.0-rc.3 的 `{ running, limit, agents }` 容量对象沿用原样透传行为，不额外逐个查询历史，不过滤其中的子代理。
- 1.0.1 对旧版数组查询最多缓存 512 个冷会话的活动时间和修订信息。仅在未挂载且存储服务实例和日志修订号均一致时复用，每次仍重新计算阈值。不缓存日志、会话或代理引用。已确认近期创建的会话跳过历史扫描。
- 活动时间取会话创建、自身消息、执行事件及实际插入的 inbox 输入。读取失败的条目保留显示。
- `job_list` 默认省略完成时间距今 **超过 6 小时**的 `completed` / `killed` / `failed` 任务。运行中、正在停止及缺少可信完成时间的任务始终保留，恰好达到阈值的条目保留。
- 过滤应用于工具执行结果、模型文本和新写入的工具结果日志。会话和任务仍可通过 `send_message`、`job_output`、`job_kill` 使用，前端列表保持完整。

## 安装和配置

在 DSH **Plugins → Add plugin** 安装此目录。通过 DSH 配置编辑器自定义条目 `subagent-list-policy`：

```yaml
- id: subagent-list-policy
  config:
    inactiveHours: 24
    finishedJobHours: 6
```

两个参数均为正数小时值，默认分别为 24 和 6；配置仅接受这两个字段。在 Plugin Manager 停用或移除本包后，工具显示完整列表。

## 开发验证

```powershell
pnpm install
pnpm run check
pnpm test
```

安装环境测试使用 `DSH_LIST_POLICY_TEST_ANCHOR` 指向可解析 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-tools/pipeline`、`@deepseek-ai/dsh-tool-jobs`、`@deepseek-ai/dsh-app-boot` 的 DSH 安装根。ASAR 安装使用该安装的 Electron Node 模式运行。未设置时跳过安装环境 smoke，仍执行行为单测和包资源校验。
