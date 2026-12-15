# 代理调度台 / Agent control center

在一个页面设置按模型压缩点、子代理候选、能力排序和默认思考强度。

## 使用

1. 在“压缩点”设置触发 token 数、保留的最近对话、安全余量及摘要输出上限，勾选要应用这些设置的 Agent 预设；未勾选的预设保持上游定义。
2. 在“子代理路由”添加候选模型，按能力从低到高排序，设置允许的思考强度、默认强度和默认模型。
3. 点击顶部“保存全部设置”。清空路由并保存后，子代理使用 DSH 默认选择；路由为空时也可保存压缩设置。

压缩模型表来自当前 profile 的 `llm-pi-ai` 配置，子代理模型目录来自运行中的 LLM 服务。不可用的已选模型会显示提示，保存前请修复选择或提供方配置。

## 子代理调用

预设使用本包 `/tool` 扩展 DSH Subagent，沿用 `subagent`、`subagent_fork`、`list_subagent_models` 及预设中的自定义工具名。调用经过候选与强度解析后交给 DSH Subagent 执行。

- `modelSelection` 和 `modelDiscovery` 是预设中的插件配置：前者启用模型选择，后者在同一 scope 的一个实例上启用模型发现，Spawn 和 Fork 分别遵循各自的配置。
- `list_subagent_models` 无参数列提供方，指定 `provider` 列候选模型、允许强度和默认值，指定 `provider` + `model` 查询该候选的完整信息；结果按 Session 授权筛选。
- `capability` 为候选的 **1-based 编号**，从低到高排列，与 `provider` / `model` 二选一。
- 配置路由后，显式模型须属于候选，`reasoning_effort` 须属于该候选允许的强度；省略模型选择时使用保存的默认候选，省略强度时使用该候选的默认强度。
- 所选模型（含默认模型）需在 DSH 子代理模型设置中授权给 Session；调整授权后请新建会话。

## 保存

- 压缩点按绝对 token 数填写，保存时换算为 DSH 比例。输出预留读取模型的 `maxTokens`，缺省时读取 provider 的 `defaultMaxTokens`；两者都缺失时请先补齐模型配置。
- 选中的预设应用同一套压缩设置，并关闭其中已声明的工具结果剪枝；未选中的预设保持上游声明。
- 压缩设置保存在插件自有的 `local_agent_control_center_compaction` 存储域，不写入 profile 或 home 的 `cordis.patch.yml`。预设变更供新会话使用。
- 预设由插件在运行时从当前安装的 DSH 上游声明派生，并应用 `config.presetOverrides`。DSH 升级带来的预设元数据、order 或插件行改名会被自动吸收，无需维护副本。
- 统一保存依次写入压缩配置和路由设置。部分成功时页面保留草稿并提示重新读取；路由变更用于之后创建的子代理。

## 当前架构

| 模块 | 职责 |
| --- | --- |
| `index.js`、`router-host.js`、`combined-save.js` | Host 生命周期、HTTP 接口与统一保存 |
| `tool.js`、`subagent/` | 工具参数、候选解析、发现结果与 DSH Subagent 调用 |
| `router-core.js`、`router-contracts.js` | 候选、强度、默认模型及存储契约 |
| `preset-runtime.js`、`preset-baseline.js`、`preset-routing.js` | 运行时注册与派生、上游声明读取、预设结构转换 |
| `compaction/settings-store.js`、`compaction/legacy.js`、`compaction/runtime.js` | 插件自有存储、旧生成行迁移、压缩设置服务 |
| `compaction/domain.js` | token 计算、请求及回读校验 |
| `compaction/patch-document.js`、`compaction/persistence.js`、`compaction-patch.js` | 旧版 YAML 文件路径实现（保留兼容与测试，当前 Host 不再调用） |
| `client.js` | 单文件动态 Client，包含草稿、请求控制器及统一保存入口 |

## 预设接管与卸载

本包的 bundle patch 只用 `disabled: true` 禁用五个随包预设行（`preset-standard`、`preset-chat`、`preset-ptc`、`preset-minimal`、`preset-cordis`），不携带它们的 `config`。Host 插件启动时通过 `agentPresets.register` 注册从当前上游声明派生的同名预设，卸载时在 `ctx.effect` 中释放注册。

- **卸载即恢复**：从 Plugin Manager 移除（或停用）整个 bundle 后，bundle patch 中的五个 `disabled` 行随之消失，运行时注册也已释放，随包预设自动恢复。旧版本要求在卸载前把 `/tool` 改回原生模块，这一步已不再需要。
- **不要只关闭 `agent-control-center` 插件行**：bundle patch 仍会禁用随包预设，而插件已被停用，预设会全部消失。要恢复预设，请停用或移除整个 bundle。
- **从旧版本升级**：首次启动会把旧版本写在 home/profile 中、带 `# Managed by 代理调度台 (Agent Control Center), Compaction targets page.` 标记的生成行迁移到插件存储。这些旧行不会被自动删除，只是旧版本留下的副本。确认设置已迁移后，备份对应 `cordis.patch.yml`，删除这些带标记的 `preset-*` 行并重新加载 profile，即可清理残留。

在 DSH **Plugins → Add plugin** 安装本目录，替换已安装包后按管理器提示重新加载/重启 DSH。

## 开发验证

```powershell
npm test
npm run check
```

安装环境测试使用 `DSH_TOOL_SCHEMA_TEST_ANCHOR` 指向当前 DSH 安装根，并使用该安装的 Node/Electron 运行；ASAR 安装需设置 `ELECTRON_RUN_AS_NODE=1`。测试通过真实工具管线检查参数与调用流程。页面展示在实际 GUI 中验证。
