# 代理调度台 / Agent control center

按模型配置 Agent 预设的压缩点，并在同一页管理原生 `subagent` 工具的默认模型与推理强度。

## 使用

1. 在“压缩点”设置触发 token 数、保留的最近对话、安全余量及摘要输出上限，勾选要应用这些设置的 Agent 预设；未勾选的预设保持上游定义。
2. 在同一页的“Subagent 默认模型”区域选择默认模型和推理强度。模型写入官方 `subagent-model-selection-settings`，推理强度由本插件保存；留空推理强度时由模型自身的默认值决定。两个区域各自保存。
3. 点击顶部“保存”。预设变更供新会话使用。

压缩模型表来自当前 profile 的 `llm-pi-ai` 配置。不可用的已选模型会显示提示，保存前请修复选择或提供方配置。

本插件不替代 DSH 原生 `subagent`、`subagent_fork`、`list_subagent_models`。官方 **Plugins → Subagent** 页仍可管理默认模型与允许模型；代理调度台保存的默认模型写入同一官方设置，因此两边保持同步。推理强度是本插件补充的设置。`subagent_fork` 仍继承父会话模型与推理强度，不受该区域影响。

## 保存

- 压缩点按绝对 token 数填写，保存时换算为 DSH 比例。输出预留读取模型的 `maxTokens`，缺省时读取 provider 的 `defaultMaxTokens`；两者都缺失时请先补齐模型配置。
- 选中的预设应用同一套压缩设置，并关闭其中已声明的工具结果剪枝；未选中的预设保持上游声明。
- 压缩设置保存在插件自有的 `local_agent_control_center_compaction` 存储域，不写入 profile 或 home 的 `cordis.patch.yml`。预设变更供新会话使用。
- 预设由插件在运行时从当前安装的 DSH 上游声明派生；压缩点区域会先合并 `config.presetOverrides` 中声明的兼容覆盖，再应用压缩设置。DSH 升级带来的预设元数据、order 或插件行改名会被自动吸收，无需维护副本。
- Subagent 的默认模型保存在官方 `subagent-model-selection-settings.defaultModel`；推理强度保存在插件自有的 `local_agent_control_center_subagent` 存储域。
- 当默认模型和推理强度同时存在时，插件在派生每个受管预设时把它们合并进官方 `tool-subagent` 的 `agentOptions`。这不依赖压缩点页的预设勾选；原生工具仍由 DSH 提供并执行。
- 从旧版 `config.presetOverrides` 迁移时，如果各预设为 `tool-subagent` 配置了唯一且一致的 `reasoningEffort`，首次启动会把它种入插件存储一次；默认模型始终读取官方设置。迁移后可以删除旧的子代理 `agentOptions` 配置。若旧配置互相冲突，本插件不会擅自选择，请在“Subagent 默认模型”区域设置。

## 当前架构

| 模块 | 职责 |
| --- | --- |
| `index.js` | Host 生命周期、插件 HTTP 接口与两个设置服务 |
| `subagent-defaults.js` | 官方默认模型投影、推理强度存储、旧配置迁移与工具默认值解析 |
| `preset-runtime.js`、`preset-baseline.js` | 运行时注册与派生、上游声明读取 |
| `compaction/settings-store.js`、`compaction/legacy.js`、`compaction/runtime.js` | 插件自有存储、旧生成行迁移、压缩设置服务 |
| `compaction/domain.js`、`compaction/patch-document.js` | token 计算、请求与回读校验；预设覆盖合并与旧版 YAML 辅助 |
| `compaction/persistence.js`、`compaction-patch.js` | 旧版 YAML 文件路径保存 API（保留兼容与测试，当前 Host 不再调用） |
| `client.js` | 单文件动态 Client，包含草稿、请求控制器及保存入口 |

## 预设接管与卸载

本包的 bundle patch 只用 `disabled: true` 禁用五个随包预设行（`preset-standard`、`preset-chat`、`preset-ptc`、`preset-minimal`、`preset-cordis`），不携带它们的 `config`。Host 插件启动时通过 `agentPresets.register` 注册从当前上游声明派生的同名预设，卸载时在 `ctx.effect` 中释放注册。

- **卸载即恢复**：从 Plugin Manager 移除（或停用）整个 bundle 后，bundle patch 中的五个 `disabled` 行随之消失，运行时注册也已释放，随包预设自动恢复。
- **不要只关闭 `agent-control-center` 插件行**：bundle patch 仍会禁用随包预设，而插件已被停用，预设会全部消失。要恢复预设，请停用或移除整个 bundle。
- **从旧版本升级**：首次启动会把旧版本写在 home/profile 中、带 `# Managed by 代理调度台 (Agent Control Center), Compaction targets page.` 标记的生成行里的压缩设置迁移到插件存储。这些旧行不会被自动删除，只是旧版本留下的副本。确认设置已迁移后，备份对应 `cordis.patch.yml`，删除这些带标记的 `preset-*` 行并重新加载 profile，即可清理残留。
- 旧版本若把预设中的 `tool-subagent` / `tool-subagent-fork` 模块指向 `@local/dsh-agent-control-center/tool`，本包已不再导出 `./tool`。请把模块名改回 `@deepseek-ai/dsh-tool-subagent`，或删除对应的旧生成行后重新加载。

在 DSH **Plugins → Add plugin** 安装本目录，替换已安装包后按管理器提示重新加载/重启 DSH。

## 开发验证

```powershell
npm test
npm run check
```

页面展示在实际 GUI 中验证。
