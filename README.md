# DSH Plugins

DeepSeek Harness（DSH）的独立插件集合。每个插件自包含，不修改 DSH Core；安装与配置细节见各插件目录的 README。

| 插件 | 简介 |
| --- | --- |
| [dsh-compaction-envelope](dsh-compaction-envelope/) | 为压缩摘要请求补充会话路由的思考强度 |
| [dsh-agent-control-center](dsh-agent-control-center/) | 代理调度台：按模型设置压缩触发点，统一设置子代理候选模型与思考强度，并精简模型工具列表 |
| [dsh-material](dsh-material/) | 客户端材质层：渐变、半透明、毛玻璃，十四套配色与三条调节滑杆 |
| [dsh-model-control](dsh-model-control/) | 切换模型自动用最高思考强度；逐回复显示实际模型标签 |
| [dsh-model-history](dsh-model-history/) | 记录会话最近 200 次模型配置变化 |
| [dsh-model-prompt-rules](dsh-model-prompt-rules/) | 按模型或提供方匹配规则，在指定位置插入系统提示词 |
| [dsh-session-collab](dsh-session-collab/) | 独立会话间的自主协作，可查询候选并按模型和强度调度 |
| [dsh-session-reaper](dsh-session-reaper/) | 按软预算回收冷会话载荷与插件可重建缓存 |
| [dsh-branch-here](dsh-branch-here/) | 从最新进度创建分支，或撤回已发消息，归档原会话后在新会话中编辑原文 |

## 通用安装方式

插件以 `link:` 依赖挂进 profile（`~/.dsh/profiles/<profile>/package.json`）：

```json
"dependencies": { "@local/dsh-<name>": "link:<插件目录的绝对路径>" }
```

并加入 `dsh.profile.bundles` 数组才会激活：

```json
"dsh": { "profile": { "bundles": ["@local/dsh-<name>"] } }
```

也可以用 `dsh plugin --profile <profile> add <插件目录>` 或 Plugin Manager 的 `install_bundle`。各插件自带的 `cordis.patch.yml` 会插入默认配置行，可在 profile 的 `cordis.patch.yml` 里覆盖。

## 许可

MIT。
