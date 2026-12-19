# 模型控制 / Model Control

2.2.2 在菜单关闭时跳过搜索，打开后按目录和查询缓存结果。空查询保留原分组和型号顺序，不拼接搜索字符串。

两个独立的模型体验增强，不修改 DSH Core。

> **注意**：上下文窗口预算不再由本插件修改，改在模型网关代理侧配置（见下文）。

## 功能

### 1. 切换模型时自动用最高思考强度

替换 composer 中的模型选择器，继续复用 DSH 官方 ModelDirectory 的目录、选择、错误处理与会话绑定：

- 切换到**新模型**时，使用目标模型提供的最高强度（按适配器给出的由低到高顺序取最后一档），绝不沿用前一个模型的档位；
- 再次点击**同一模型**保留当前强度；
- 强度列表只显示模型真实支持的档位，没有虚构的「Default」选项；未显式选档而由提供方默认生效时，只在只读标题显示该默认档名称；
- 之后手动选择的强度始终保留。

选择器面板的布局约定：

- **搜索默认收起**：标题右侧的小放大镜按钮展开或收起搜索框；展开后只占一行 26px，收起时清空搜索词。焦点在搜索框内时，`Esc` 先清空、再收起，最后才关闭整个面板；
- **宽度随内容自适应**：面板宽度取最宽的模型行（260–440px，并受视口宽度限制），不再固定留出一整列空白；
- **每行自带强度小点**：模型名右侧按由低到高排列该模型真实支持的档位，点的颜色由浅到深表示档位高低；当前档位是加深并带光晕的实心点，当前模型名同时加粗，行尾不再有单独的勾选标记。点小点＝选中该模型并指定这一档；点模型名＝按「切换时用最高强度」设置选中最高档。没有强度档位的模型不显示小点；
- **悬停提示即显**：档位名称、搜索按钮和触发器上的说明改用面板自己的 `Tooltip`（悬浮约 0.12–0.2 秒即出现、可越过面板边缘不被裁切），不再依赖浏览器原生的 `title`（通常要等 1 秒左右）；
- **菜单保持 DSH 默认外观**：面板圆角、材质、阴影全部交给 `MenuSurface`，不覆盖任何几何；只有强度小点单独用 `corner-shape: round`，让它们是真圆而不是主题默认的 squircle；
- **颜色跟随主题**：小点的强调色取 `--lmc-effort-color`，未定义时回退到当前主题的品牌色 `--dsw-alias-brand-primary`，所以切换材质配色时小点自动换色。想固定成某个颜色，在主题或任意父级设置 `--lmc-effort-color` 即可（例如 `#d9822b`，或 `var(--dsw-alias-state-warn-primary)`）。

仅覆盖 composer 选择器；原生 `/model` 命令和其他 API 调用不被拦截。

### 2. 逐回复的模型标签

在已完成的 assistant 回复操作行追加实际使用的模型与强度，位置在「用量 + 时间」之后。数据来自该条回复之前已提交的 `request/header` 与 `assistant/message.source`，**不使用当前选择推测历史**。

## 上下文预算在哪里改

改模型网关代理的配置文件——代理上报的 `context_length` 就是 DSH 看到的窗口：

```json
{
  "context_window": 500000,
  "context_window_overrides": { "gpt-": 270000 },
  "include_prefixes": [],
  "exclude_prefixes": [],
  "exclude_patterns": []
}
```

- `context_window`：无前缀匹配时上报的窗口；`0` 表示沿用上游。
- `context_window_overrides`：按模型 ID（或裸模型名）前缀覆盖，最长前缀优先，且不超过上游容量。
- `include_prefixes`：空数组表示全部模型；`exclude_prefixes` / `exclude_patterns` 优先排除。
- 改完重启代理进程，再在网关里刷新模型列表。

## 安装

在 profile 的 `package.json` 里加依赖并挂进 `dsh.profile.bundles`：

```json
"dependencies": { "@local/dsh-model-control": "link:<本插件目录的绝对路径>" }
```

```json
"dsh": { "profile": { "bundles": ["@local/dsh-model-control"] } }
```

## 验证

```bash
npm test    # node --test test/provenance.test.js test/registration.test.js
node --check index.js && node --check contracts.js && node --check client.js
```

面板布局可以离线复查：`node dev/preview-picker.cjs` 在 jsdom 里挂载真实的 `client.js`，跑一遍「默认无搜索框 → 展开 → Esc 收起 → Esc 关闭」的交互检查，并生成 `dev/preview-picker.html`、`dev/preview-picker-search.html` 两个静态预览页。它借用 Harness 仓库里的 `react`、`react-dom`、`jsdom`，用 `NODE_PATH` 指向这些包即可运行。
