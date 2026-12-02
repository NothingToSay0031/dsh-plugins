# dsh-model-prompt-rules（模型提示词注入）

按**模型 id** 给系统提示词追加一段文本。规则命中时注入，命中不了就完全不注入。

- 作用范围：本进程内的**所有会话与所有 Agent** —— 主 Agent、`subagent` 派生的子代理、协作会话，都走同一个全局 system prompt 服务。
- 匹配对象：模型 id（默认）、提供方 id、或 `提供方/模型` 组合。
- 匹配方式：开头是 / 结尾是 / 包含 / 完全等于 / 正则，可分别设置是否忽略大小写。
- **每条规则自带插入位置**：可以选「人格设定之后」「工具说明之后」等具名位置（页面是下拉选择，不用记数字），也可以填自定义数字。
- 配置位置：profile 的 `cordis.patch.yml` 里本插件那一行的 `config`（安装时自动插入一条示例规则，默认关闭）。
- 设置页面：左侧栏面板列表的**更多**菜单里的一行「提示词注入」，和 自主协作 / 代理调度台 / 材质 排在一起（order `-6`：在代理调度台 `-10` 之后、材质 `-5` 之前）；行本身用 Client 的 `MenuItemButton` 渲染，字体、颜色、悬停与选中态与内置行一致。打开后占满主区域。

## 安装

```bash
dsh plugin --profile <profile> add F:/AIZoo/dsh-plugins/dsh-model-prompt-rules
```

或在 Plugin Manager 里「添加插件」选择本目录。安装后本插件的 `cordis.patch.yml` 会插入：

```yaml
- id: model-prompt-rules
  name: '@local/dsh-model-prompt-rules'
  config:
    enabled: true
    rules:
      - id: gpt-direct-conclusions
        label: GPT 系列：直接结论
        enabled: false          # 装上插件本身不改动任何模型的提示词
        position: afterPersona  # 人格设定之后
        field: model
        match: contains
        pattern: gpt
        ignoreCase: true
        text: |-
          反防御性表达与直接结论规范：……
```

## 注入是怎么发生的

Host 半部为**每条规则注册一个 section**（名字 `model-prompt-rules:<slug>-<hash>`），文本是一个 provider 函数：每次组装系统提示词时，用这次组装对应的 Agent 与模型跑一遍这条规则的匹配。相关事实都来自已记录的模型选择，没有自己维护的会话状态：

| 事实 | 来源 |
| --- | --- |
| 本次组装用哪个模型 | `assemble()` 上下文里的 `modelSelection`（步骤开始时捕获，重试沿用），缺失时退回 `agent.options.model` |
| 提供方 | 同上，`provider` |
| 命中后的文本 | 那一条规则自己的 `text`（不再和其它规则拼成一段） |

因此：

- 子代理用自己的模型组装提示词，就按**它自己**的模型匹配；主 Agent 与协作会话同理。
- 规则改完，**下一次模型调用**就用新文本，不需要重启、不需要重开会话。
- 规则不命中、或该条被关掉时，它那个 section 文本是空串；空 section 在渲染前被丢弃，请求里不会多出任何字符。
- 增删规则、改插入位置会重挂对应的 section（section 的 order 在注册时固定）；只改文本不重挂。

### 插入位置

位置用**具名锚点**表示，Host 用 `ctx.systemPrompt.getSectionOrder('…')` 向 system prompt 服务要真实序号，所以第一方段落挪了位置也跟着走：

| `position` | 落在哪 | 实际 order |
| --- | --- | --- |
| `first` | 身份说明之前 | `HARNESS_IDENTITY − 0.5` = −1000.5 |
| **`afterPersona`（默认）** | 人格设定之后 | `DEPLOYMENT_PERSONA_PREFIX + 0.5` = 0.5 |
| `afterPlan` | 计划策略之后、工具说明之前 | `PLAN_POLICY + 0.5` = 500.5 |
| `afterTools` | 全部工具说明之后 | `HARNESS_SOURCE − 0.5` = 9999.5 |
| `last` | 人格结尾之后 | `DEPLOYMENT_PERSONA_SUFFIX + 0.5` = 10200.5 |
| `custom` | 用 `rules[].order` 里的整数原样 | 原样 |

- **±0.5** 让文本严格落在两个第一方段落之间，不会和它们的整数序号撞在一起。
- 同一个位置上的多条规则，按**列表顺序**依次 `+0.001`，所以列表顺序就是拼接顺序，且永远跨不到下一个锚点（最多 +0.099）。
- 万一某个版本的 `getSectionOrder` 不再认这些名字，插件退回到上表这些出厂数字，只是精度略降，不会整段不注入。

### 多条规则一起命中时的顺序

1. **不同位置之间**：按位置序号，与列表顺序无关 —— `first` −1000.5 → `afterPersona` 0.5 → `afterPlan` 500.5 → `afterTools` 9999.5 → `last` 10200.5，`custom` 就落在它给的那个数字上。夹在中间的第一方段落（团队策略 600、`PTC_ONLY` 800、文件引用 900、工具说明 1000–5000、源码说明 10000、收尾 10200）不会被挪动。
2. **同一位置内**：按列表顺序（页面上从上到下），要换就点 ↑↓。
3. **`custom` 撞号**：两条自定义数字相同，或正好等于某个第一方整数（例如填 500），由段名的 code unit 顺序决定 — 这一层不受本插件控制，所以建议用半档（`500.5`）。

### 注入之后长什么样

`renderPrompt()` 的收尾就是一句：

```js
sections.map(s => s.interpolate === false ? s.text : interpolate(s)).filter(t => t.length > 0).join('\n\n')
```

也就是说：**纯文本段落，段与段之间只有一个空行** —— 没有 `---` 分隔线、没有段名标题、没有 XML 包裹。一条规则命中就多一个自然段；两条命中就是两段、中间一个空行。不命中或被关掉时那段是空串，渲染前被丢掉，提示词里**连空行都不多一个**。

示意（默认位置 `afterPersona`）：

```text
…
## 人格设定                    ← deployment:persona-prefix（order 0）
                               ← 空行（join 的 \n\n）
<这条规则的文本>               ← 本插件（order 0.5）
                               ← 空行
## 计划策略                    ← plan-policy（order 500）
…
```

想要看得见的分界，就在规则文本里自己写：`## 输出纪律` 这样的小标题最稳；单独一行 `---` 也有效，但它**前面必须空一行** —— Markdown 里紧贴文字下方的 `---` 是「把上一行变成二级标题」的语法，会被吃掉。

## 配置字段

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | 总开关；关掉不注入，规则保留 |
| `rules[]` | 数组 | 示例规则 | 列表顺序决定同一位置的先后 |
| `rules[].id` | string | 自动生成 | 稳定的 section 名与页面标识 |
| `rules[].label` | string | `''` | 页面显示名；为空时页面显示 id |
| `rules[].enabled` | boolean | `true` | 单条开关 |
| `rules[].position` | `first` \| `afterPersona` \| `afterPlan` \| `afterTools` \| `last` \| `custom` | `afterPersona` | 插入位置 |
| `rules[].order` | number | `100` | 仅当 `position: custom` 时生效；整数，−100000 ~ 1000000 |
| `rules[].field` | `model` \| `provider` \| `route` | `model` | 匹配对象 |
| `rules[].match` | `prefix` \| `suffix` \| `contains` \| `exact` \| `regex` | `prefix` | 匹配方式 |
| `rules[].pattern` | string | — | 匹配内容；空串表示这条规则永不命中 |
| `rules[].ignoreCase` | boolean | `true` | 忽略大小写（正则时即 `i` 标志） |
| `rules[].text` | string | — | 注入文本；空文本会被丢弃 |

限制：最多 100 条规则；单条文本 ≤ 20000 字，全部合计 ≤ 100000 字；正则写错时保存会被拒绝并指出是哪一条。

> 0.1.0 的顶层 `order` 已移除：位置下沉到每条规则。老配置里没有 `position` 的规则会按 `afterPersona` 处理，保存时该顶层键会被清掉。

## 设置页面

入口在左侧栏面板列表的**更多**菜单里（一行「提示词注入」，与 自主协作 / 代理调度台 / 材质 同组，排在材质之前），点开后占用主区域。

这一行**不用**区域给的 `onOpen(id)`：它按 `sidebar.panellist` 注册表解析 id，而本插件不在那张表里，调了就是静默无反应。改为和 材质 / 自主协作 / 代理调度台 一致，直接 `ctx.layout.selectPanel('model-prompt-rules')`。

- **全局**：启用开关。
- **规则**：每条一张卡片 —— 名称、开关、上移下移删除、**插入位置下拉**（选了「自定义数字…」才出现数字输入）、匹配对象/方式/内容/大小写、注入文本；正则写错会当场标红。
- **试算**：选一个已配置的模型（或手填模型 id + 提供方），页面把**当前草稿**发给 Host，用同一份匹配代码算命中结果，并按规则列出「命中哪条、落在这个位置、注入什么文本」—— 页面不会自己实现一遍匹配，所以显示什么就一定注入什么。列表按**真实注入顺序**（`order` 升序）排，不按卡片顺序，所以不同插入位置的规则会在这里交错显示成它们实际出现的先后。
- 保存走 Host 的配置编辑器，写回 profile 的 `cordis.patch.yml`；字段都是 `volatile`，写入会原地更新本插件的实时配置，不重挂插件。

## 已知限制

- **同一进程内生效**：另起的 Host 进程（例如独立的 headless 运行）需要各自装本插件。
- **`complete: true` 的预设会盖掉注入**：如果某个 Agent 预设用 `persona.complete` 声明「这段文本就是完整系统提示词」，`system-prompt` 会在组装水落石出后只保留那一段，本插件的 section 与工具说明一起被丢弃。设置页会列出这类预设（读 `agentPresets` 的声明得到），不静默。
  - 本机现状（`~/.dsh/cordis.patch.yml`）：`standard`、`ptc`、`cordis` 三个预设都没开 `complete`，默认预设是 `standard`；只有 `preset-minimal`（`minimal`）开了 `complete: true` 并且 `includeRuntimeContext: false`，它的系统提示词就只有一句 “You are a helpful software engineer assistant.”。
  - 安装包自带的预设声明里没有任何 `complete: true`。
- **只匹配模型路由，不看会话内容**：规则是静态的，不按话题、工作目录或会话 id 变化。
- 规则文本是纯文本 section，注册时显式 `interpolate: false`：`{{...}}` 一律当字面量保留。这一点是必须的 —— 插值默认开启，未注册的 `{{name}}` 会让整次组装抛错，连带该次模型请求失败。

## 开发

```bash
node --check index.js && node --check rules.js && node --check client.js
node --test test/rules.test.mjs test/host.test.mjs
```

`rules.js` 是匹配、校验与落位的唯一实现：Host 的注入、保存校验、页面试算都调它；浏览端从不重新实现匹配，避免「页面显示一套、实际注入另一套」。
