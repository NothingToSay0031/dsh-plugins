(() => {
function register() {
window.__ModuleLoader__.load({
  id: '@local/dsh-agent-control-center',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // Keep this browser artifact self-contained: the dynamic loader supplies only
    // registered runtime modules, not Node-style relative file resolution.

    const NS = 'agentControlCenter';
    const PANEL_ID = 'agent-control-center';
    function useSaveState(report, controller, disabled, busy, revision) {
      const ref = React.useRef(controller); ref.current = controller;
      const collect = React.useCallback(() => ref.current.collect(), []);
      const accept = React.useCallback(value => ref.current.accept(value), []);
      React.useEffect(() => { report?.({ collect, accept, disabled, busy, revision }); }, [report, collect, accept, disabled, busy, revision]);
    }
    const DICTS = {
      en: {
        tab: 'Agent control center',
        compactionTab: 'Compaction targets',
        routerTab: 'Subagent routing',
        tabsLabel: 'Compaction and subagent settings',
        saveCompaction: 'Save compaction settings',
        saveRouter: 'Save subagent settings',
        saveScope: 'Applies compaction and subagent routing together.', saveAll: 'Save all settings', allSaved: 'All settings saved.', partialSave: 'Save did not finish. Some settings may have been saved; reload to check.',
        title: 'Compaction targets',
        intro: 'Set token targets for compaction. Model windows and output reserves come from llm-pi-ai; targets are saved as DSH ratios.',
        model: 'Model',
        window: 'Window',
        windowHelp: 'Context window; read-only.',
        compactAt: 'Compact at (tokens)',
        compactHelp: 'Compaction starts when the context reaches this many tokens.',
        policy: 'Write policy',
        policyHint: 'Checked writes a model policy; unchecked keeps the fallback ratio.',
        presets: 'Apply to presets',
        presetsHint: 'Checked presets receive the compaction settings below; unchecked presets keep their upstream definition.',
        filesNote: 'Agent presets are registered at runtime from the installed DSH declarations. Compaction settings live in this plugin’s own storage; no preset rows are written to the profile or home patch. Removing the plugin restores the shipped presets.',
        legacyRows: 'Old generated preset rows are still present in the home or profile patch ({count}). Their settings were imported; back up the file, delete those rows, and reload to remove the stale copies.',
        unmanagedPreset: 'This shipped row is enabled by another patch layer; the plugin cannot take it over.',
        prunerNote: 'Saving disables tool-result-pruner (disabled: true) where declared and applies subagent routing to the selected presets.',
        prunerResult: 'tool-result-pruner: disabled in the checked presets that declare it.',
        defaultPreset: 'default',
        brokenPreset: 'broken',
        global: 'Global compaction settings',
        retain: 'Recent conversation to keep (tokens)',
        retainHelp: 'Recent conversation kept verbatim after compaction.',
        headroom: 'Headroom tokens',
        headroomHelp: 'Safety buffer subtracted from the window.',
        summarizer: 'Summarizer max tokens',
        summarizerHelp: 'Maximum output tokens for the compaction summary.',
        summarizerUnlimited: 'No separate limit (each model keeps its own output cap)',
        summarizerUnlimitedHelp: 'Each model then gets its own declared output ceiling; the number above stops applying.',
        reserveHidden: 'The normal output reserve comes from the model maxTokens, or the provider defaultMaxTokens when the model declares none.',
        reload: 'Reload',
        savedRefreshFailed: 'Settings were saved, but reloading them failed. Reload to verify.',
        save: 'Save',
        saving: 'Saving…',
        loading: 'Loading…',
        noModels: 'No models were found under any llm-pi-ai provider.',
        error: 'Error',
        changed: 'Preset settings saved.',
        unchanged: 'Settings unchanged.',
        result: 'Save result',
        target: 'Target',
        actual: 'Actual',
        appliedPresets: 'Presets',
        restart: 'Preset changes apply to new sessions.',
        loadFailed: 'Could not load the current compaction targets',
        saveFailed: 'Could not save the compaction targets',
      },
      zh: {
        tab: '代理调度台',
        compactionTab: '压缩点',
        routerTab: '子代理路由',
        tabsLabel: '压缩点与子代理设置',
        saveCompaction: '保存压缩设置',
        saveRouter: '保存子代理设置',
        saveScope: '统一保存压缩点和子代理设置。', saveAll: '保存全部设置', allSaved: '全部设置已保存。', partialSave: '保存或刷新失败。部分设置可能已保存，请重新读取确认后再重试。',
        title: '压缩点设置',
        intro: '按 token 数设置压缩点，保存时换算为 DSH 比例。模型窗口和输出预留来自 llm-pi-ai。',
        model: '模型',
        window: '窗口',
        windowHelp: '模型上下文窗口，只读。',
        compactAt: '压缩点（token）',
        compactHelp: '上下文达到这个 token 数时触发压缩。',
        policy: '单独策略',
        policyHint: '勾选后为该模型写入单独策略；不勾选沿用 fallback。',
        presets: '应用到预设',
        presetsHint: '勾选的预设应用下方压缩设置；未勾选的预设保持上游定义。',
        filesNote: '预设由插件在运行时从当前 DSH 上游声明注册；压缩设置保存在插件自有存储中，不向 profile 或 home patch 写入预设行。卸载插件后，随包预设自动恢复。',
        legacyRows: 'home 或 profile patch 中仍检测到旧版生成的预设行（{count} 个）。设置已导入；可在备份文件后删除这些旧行并重新加载，以清理残留副本。',
        unmanagedPreset: '该随包预设行被其他补丁层启用，插件无法接管。',
        prunerNote: '保存会关闭声明了该项的工具结果剪枝（tool-result-pruner: disabled: true），并为选中的预设应用子代理路由。',
        prunerResult: 'tool-result-pruner：勾选的预设中存在该项的都已关闭。',
        defaultPreset: '默认',
        brokenPreset: '不可用',
        global: '全局压缩设置',
        retain: '原样保留的最近对话（token）',
        retainHelp: '压缩后原样保留的最近对话尾部。',
        headroom: '余量 token',
        headroomHelp: '从窗口扣除的安全缓冲，避免贴近上限。',
        summarizer: '摘要输出上限',
        summarizerHelp: '压缩摘要最多输出的 token 数。',
        summarizerUnlimited: '不单独限制（用模型自己的输出上限）',
        summarizerUnlimitedHelp: '每个模型用自己声明的输出上限，上面那个数字不再生效。',
        reserveHidden: '正常输出预留读取 llm-pi-ai 模型的 maxTokens；模型未声明时读取 provider 的 defaultMaxTokens。',
        reload: '重新读取',
        savedRefreshFailed: '设置已保存，但重新读取失败；请重新加载查看。',
        save: '保存',
        saving: '保存中…',
        loading: '读取中…',
        noModels: 'llm-pi-ai 的各 provider 下都没有模型清单。',
        error: '错误',
        changed: '预设设置已保存。',
        unchanged: '设置未变更。',
        result: '保存结果',
        target: '目标',
        actual: '实际',
        appliedPresets: '已写预设',
        restart: '预设变更在新会话中生效。',
        loadFailed: '读取当前压缩点失败',
        saveFailed: '保存压缩点失败',
      },
    };

    // Locale resources and presentation tokens; no runtime effects.
    const ROUTER_ZH = {
      panel: '子代理路由',
      subtitle: '设置默认模型，并按模型能力安排候选模型与思考强度。',
      instructions: '使用说明',
      setup: '添加候选，设置默认模型和思考强度，然后点击顶部“保存全部设置”。',
      liveHelp: '预设的 modelSelection: true 启用模型选择后，子代理按这里保存的候选和默认值选择模型。',
      sourceHelp: '所选模型（含默认模型）需在 DSH 子代理模型设置中授权给 Session；调整授权后请新建会话。',
      refresh: '重新加载',
      refreshing: '正在重新加载…',
      loading: '正在读取配置和模型…',
      loadFailed: '加载失败',
      staleSnapshot: '仍显示上次成功读取的配置和模型；当前草稿未被替换。',
      invalidSnapshot: '配置响应格式无效，请重新加载。',
      invalidResponse: '服务器返回了无法识别的响应，请重新加载确认实际配置。',
      unknownError: '请求失败，未能确认结果。请重新加载确认实际配置。',
      providerFailures: '部分模型提供方读取失败',
      providerFailuresHelp: '模型列表可能不完整，已有选择已保留。请检查提供方后重新加载。',
      noModels: '模型列表为空。请在 DSH 设置中配置模型提供方，然后重新加载。',
      noAvailable: '当前没有可用模型。已保存的选择仍会显示，请检查提供方后重新加载。',
      defaultTitle: '默认模型',
      defaultHelp: '从已添加的候选中选择默认模型，使用该候选设置的默认思考强度。',
      model: '模型',
      chooseModel: '请选择模型',
      effort: '默认思考强度', allowedEfforts: '允许 AI 使用的强度', noEfforts: '无可选强度',
      chooseEffort: '请选择默认强度', requiredEffort: '请勾选允许的强度并选择默认强度。',
      defaultEffort: '模型默认强度',
      effortHelp: '“模型默认强度”使用模型自身的默认值。',
      unavailable: '警告：模型当前不可用',
      missing: '警告：模型已不在当前列表中',
      unsupportedEffort: '警告：当前列表不支持此思考强度',
      unavailableHelp: '当前选择已保留。保存前请更换不可用模型或不支持的强度。',
      tiersTitle: '候选模型',
      tiersHelp: '能力 1..N 从上到下，由低到高。每个模型只能添加一次，每档可独立选择思考强度；默认模型必须来自候选。删除默认候选前请先换默认。',
      noTiers: '未配置路由时保留原生默认。要启用路由，请从下方添加候选并选择默认模型。',
      capability: '能力',
      moveUp: '上移',
      moveDown: '下移',
      remove: '删除',
      clearRouting: '清空路由，恢复原生默认',
      clearTitle: '清空当前路由草稿？',
      clearHelp: '确认后清空草稿中的候选和默认模型；点击顶部“保存全部设置”后生效。',
      confirmClear: '确认清空草稿',
      addTitle: '添加候选档位',
      search: '搜索模型',
      searchPlaceholder: '按模型名称、提供方或 ID 搜索',
      candidate: '候选模型',
      add: '添加到末尾',
      addHelp: '添加时允许全部支持强度，默认选择最高档；可调整允许 AI 使用的强度和默认强度。',
      noMatches: '没有匹配的模型。已选模型仍保留，可以修改搜索词。',
      save: '保存配置',
      saving: '正在保存…',
      saved: '配置已保存',
      savedHelp: '之后新建的 Spawn/Fork 子代理将读取已保存配置；运行中的子代理不受影响。',
      unchanged: '配置已加载；修改后请点击顶部“保存全部设置”。',
      unsaved: '有未保存的更改',
      requiredDefault: '请选择默认模型后再保存。',
      saveFailed: '保存失败或结果未确认',
      preserved: '草稿已保留。请重新加载确认已保存的配置。',
      conflictTitle: '配置版本冲突',
      conflictHelp: '配置已被其他页面修改。请重新加载最新版本，再编辑并保存。',
      reloadTitle: '放弃未保存的更改？',
      reloadHelp: '重新加载成功后，当前草稿将被服务器最新配置替换；加载失败会保留草稿。',
      discardReload: '放弃更改并重新加载',
      cancel: '取消',
      revision: '配置版本',
    };

    const ROUTER_EN = {
      panel: 'Subagent routing',
      subtitle: 'Choose a default model and rank candidate models and reasoning efforts by model capability.',
      instructions: 'How it works',
      setup: 'Add candidates, choose the default model and effort, then click “Save all settings” at the top.',
      liveHelp: 'With model selection enabled by modelSelection: true in the preset, subagents use the candidates and defaults saved here.',
      sourceHelp: 'Authorize selected models, including the default, for the Session in DSH subagent model settings; start a new session after changing authorization.',
      refresh: 'Reload',
      refreshing: 'Reloading…',
      loading: 'Loading settings and models…',
      loadFailed: 'Loading failed',
      staleSnapshot: 'Showing the last successfully loaded settings and models. Your current draft has not been replaced.',
      invalidSnapshot: 'The settings response has an invalid format. Reload and try again.',
      invalidResponse: 'The server returned an unrecognized response. Reload to check the actual settings.',
      unknownError: 'The request failed and its outcome is unconfirmed. Reload to check the actual settings.',
      providerFailures: 'Some model providers could not be read',
      providerFailuresHelp: 'The model list may be incomplete. Existing selections are preserved. Check the providers and reload.',
      noModels: 'The model list is empty. Configure model providers in DSH settings, then reload.',
      noAvailable: 'No models are currently available. Saved selections remain visible. Check the providers and reload.',
      defaultTitle: 'Default model',
      defaultHelp: 'Choose the default from your added candidates. It uses the candidate’s default effort.',
      model: 'Model',
      chooseModel: 'Choose a model',
      effort: 'Default reasoning effort', allowedEfforts: 'Efforts available to AI', noEfforts: 'No selectable efforts',
      chooseEffort: 'Choose a default effort', requiredEffort: 'Select allowed efforts and a default effort.',
      defaultEffort: 'Model default effort',
      effortHelp: '“Model default effort” uses the model’s own default.',
      unavailable: 'Warning: model currently unavailable',
      missing: 'Warning: model missing from the current list',
      unsupportedEffort: 'Warning: effort not supported by the current list',
      unavailableHelp: 'Current selections are preserved. Replace unavailable models or unsupported efforts before saving.',
      tiersTitle: 'Candidate models',
      tiersHelp: 'Capability 1..N runs from low to high, top to bottom. Each model appears once with its own effort. The default must be a candidate; select another default before removing it.',
      noTiers: 'Unconfigured routing keeps native defaults. To enable routing, add candidates below and choose a default.',
      capability: 'Capability',
      moveUp: 'Move up',
      moveDown: 'Move down',
      remove: 'Remove',
      clearRouting: 'Clear routing and restore native defaults',
      clearTitle: 'Clear the routing draft?',
      clearHelp: 'Confirm to clear candidates and the default model from your draft. Click “Save all settings” at the top to apply.',
      confirmClear: 'Confirm clear draft',
      addTitle: 'Add a candidate tier',
      search: 'Search models',
      searchPlaceholder: 'Search model names, providers or IDs',
      candidate: 'Candidate model',
      add: 'Add to end',
      addHelp: 'New candidates allow all supported efforts and default to the highest. Adjust allowed AI efforts and the default in each row.',
      noMatches: 'No matching models. The selected model is preserved; try a different search.',
      save: 'Save settings',
      saving: 'Saving…',
      saved: 'Settings saved',
      savedHelp: 'New Spawn/Fork subagents will read the saved settings. Running subagents are unaffected.',
      unchanged: 'Settings loaded. Click “Save all settings” at the top after making changes.',
      unsaved: 'Unsaved changes',
      requiredDefault: 'Choose a default model before saving.',
      saveFailed: 'Save failed or outcome unconfirmed',
      preserved: 'Your draft is preserved. Reload to check the saved settings.',
      conflictTitle: 'Settings revision conflict',
      conflictHelp: 'Another page changed the settings. Reload the latest revision, then edit and save again.',
      reloadTitle: 'Discard unsaved changes?',
      reloadHelp: 'A successful reload will replace your draft with the latest server settings. If loading fails, your draft will be kept.',
      discardReload: 'Discard changes and reload',
      cancel: 'Cancel',
      revision: 'Settings revision',
    };

    const ROUTER_CSS = `
      .sar-page { min-height: 0; padding: 8px 0; box-sizing: border-box; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 1.6; }
      .sar-page * { box-sizing: border-box; }
      .sar-content { max-width: 1060px; min-width: 0; margin: 0 auto; }
      .sar-header, .sar-savebar { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
      .sar-header { margin-bottom: 20px; }
      .sar-page h1 { margin: 0 0 5px; font-size: 24px; font-weight: 650; line-height: 1.4; }
      .sar-page h2 { margin: 0 0 6px; font-size: 17px; line-height: 1.5; }
      .sar-page h3 { margin: 0 0 10px; font-size: 14px; }
      .sar-page p { margin: 0 0 10px; }
      .sar-page p:last-child { margin-bottom: 0; }
      .sar-muted { color: var(--dsw-alias-label-secondary); font-size: 12px; overflow-wrap: anywhere; }
      .sar-card, .sar-notice { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; padding: 18px; margin-bottom: 18px; overflow-wrap: anywhere; }
      .sar-card { background: var(--dsw-alias-bg-layer-1); }
      .sar-notice { border-left: 3px solid var(--dsw-alias-brand-primary); }
      .sar-notice strong { display: block; margin-bottom: 5px; }
      .sar-intro { margin-bottom: 14px; }
      .sar-warning { font-size: 12px; margin-top: 6px; overflow-wrap: anywhere; }
      .sar-warning::before { content: ''; display: inline-block; width: 5px; height: 5px; margin-right: 7px; border-radius: 50%; background: var(--dsw-alias-brand-primary); vertical-align: middle; }
      .sar-fields { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 16px; margin: 16px 0 10px; }
      .sar-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
      .sar-field label { font-size: 12px; font-weight: 600; }
      .sar-input, .sar-select { display: block; width: 100%; min-width: 0; max-width: 100%; border: 1px solid var(--dsw-alias-border-l1); border-radius: 7px; padding: 9px 10px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; line-height: 1.5; }
      .sar-input::placeholder { color: var(--dsw-alias-label-secondary); }
      .sar-button { flex-shrink: 0; border: 1px solid var(--dsw-alias-border-l1); border-radius: 7px; padding: 9px 13px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; line-height: 1.5; cursor: pointer; }
      .sar-button:hover:not(:disabled) { border-color: var(--dsw-alias-brand-primary); }
      .sar-primary { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); font-weight: 600; }
      .sar-small { padding: 6px 9px; font-size: 12px; }
      .sar-page :is(button, input, select):focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 3px; }
      .sar-page :is(button, input, select):disabled { opacity: .5; cursor: not-allowed; }
      .sar-tiers { list-style: none; padding: 0; margin: 16px 0; }
      .sar-tier { display: grid; grid-template-columns: 30px minmax(0, 1fr) minmax(150px, 210px) auto; align-items: center; gap: 14px; padding: 16px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .sar-position { align-self: start; margin-top: 5px; font-size: 18px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
      .sar-model { min-width: 0; overflow-wrap: anywhere; }
      .sar-model-name { font-weight: 600; }
      .sar-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
      .sar-add { padding-top: 16px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .sar-add-fields { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr) auto; gap: 12px; align-items: end; margin-bottom: 8px; }
      .sar-empty { padding: 16px 0; color: var(--dsw-alias-label-secondary); }
      .sar-savebar { align-items: center; padding: 16px 0 24px; }
      .sar-savebar[data-saved=true] .sar-status { color: var(--dsw-alias-brand-primary); }
      .sar-status { min-width: 0; flex: 1; }
      .sar-error-detail { white-space: pre-wrap; overflow-wrap: anywhere; }
      .sar-failures { margin: 8px 0 0; padding-left: 20px; }
      @media (max-width: 820px) {
        .sar-tier { grid-template-columns: 26px minmax(0, 1fr) minmax(140px, 190px); }
        .sar-tier > .sar-actions { grid-column: 2 / -1; }
        .sar-add-fields { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
        .sar-add-fields > .sar-button { grid-column: 1 / -1; justify-self: start; }
      }
      @media (max-width: 560px) {
        .sar-page { padding: 20px 14px; }
        .sar-page h1 { font-size: 21px; }
        .sar-card, .sar-notice { padding: 14px; }
        .sar-fields, .sar-add-fields { grid-template-columns: minmax(0, 1fr); }
        .sar-tier { grid-template-columns: 24px minmax(0, 1fr); gap: 10px; }
        .sar-tier > .sar-field { grid-column: 2; }
        .sar-button { min-height: 40px; }
        .sar-savebar { align-items: stretch; flex-direction: column; }
      }
    `;

    // Pure routing model: migration, validation, serialization and catalog lookup.
    function createRoutingModel() {
      const modelKey = selection => JSON.stringify([selection.provider, selection.model]);
      const routeOnly = selection => selection && ({ provider: selection.provider, model: selection.model });
      const selectionOnly = selection => selection && ({
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
        allowedEfforts: [...(selection.allowedEfforts || [])],
      });
      const isSelection = value => value && typeof value.provider === 'string' && value.provider.length > 0
        && typeof value.model === 'string' && value.model.length > 0
        && (value.reasoningEffort === undefined || typeof value.reasoningEffort === 'string');

      function parseSnapshot(value) {
        if (value?.settings?.version === 1 && Array.isArray(value.models) && Array.isArray(value.settings.tiers)) {
          const seen = new Set();
          const tiers = value.settings.tiers.filter(tier => isSelection(tier) && !seen.has(modelKey(tier)) && seen.add(modelKey(tier))).map(tier => {
            const info = modelInfo(tier, value.models);
            const ids = Array.isArray(info?.efforts) ? info.efforts.map(effort => effort.id) : [];
            const defaultEffort = value.settings.default && modelKey(value.settings.default) === modelKey(tier) ? value.settings.default.reasoningEffort : undefined;
            const preferred = ids.includes(tier.reasoningEffort) ? tier.reasoningEffort : ids.includes(defaultEffort) ? defaultEffort : newCandidate({ ...tier, efforts: ids.map(id => ({ id })) }).reasoningEffort;
            const legacy = value.settings.tiers.filter(item => isSelection(item) && modelKey(item) === modelKey(tier));
            if (value.settings.default && modelKey(value.settings.default) === modelKey(tier)) legacy.push(value.settings.default);
            const explicit = new Set(legacy.map(item => item.reasoningEffort).filter(id => ids.includes(id)));
            if (preferred) explicit.add(preferred);
            return { ...routeOnly(tier), allowedEfforts: ids.filter(id => explicit.has(id)), ...(preferred ? { reasoningEffort: preferred } : {}) };
          });
          value = { ...value, settings: { ...value.settings, version: 2, default: routeOnly(value.settings.default), tiers } };
        }
        const settings = value && value.settings;
        if (!settings || settings.version !== 2 || !Number.isSafeInteger(settings.revision) || settings.revision < 0
          || !(settings.default === null || isSelection(settings.default))
          || !Array.isArray(settings.tiers) || !settings.tiers.every(tier => isSelection(tier) && Array.isArray(tier.allowedEfforts) && tier.allowedEfforts.every(id => typeof id === 'string' && id.length > 0) && new Set(tier.allowedEfforts).size === tier.allowedEfforts.length && (tier.allowedEfforts.length ? tier.allowedEfforts.includes(tier.reasoningEffort) : tier.reasoningEffort === undefined))
           || new Set(settings.tiers.map(modelKey)).size !== settings.tiers.length
           || (settings.default && (settings.default.reasoningEffort !== undefined || !settings.tiers.some(tier => modelKey(tier) === modelKey(settings.default))))
          || !Array.isArray(value.models) || !value.models.every(model => isSelection(model)
            && typeof model.name === 'string' && typeof model.providerName === 'string'
            && typeof model.available === 'boolean' && Array.isArray(model.efforts)
            && model.efforts.every(effort => effort && typeof effort.id === 'string' && effort.id.length > 0
              && (effort.name === undefined || typeof effort.name === 'string')))
          || !Array.isArray(value.failures) || !value.failures.every(failure => failure
            && typeof failure.provider === 'string' && Object.hasOwn(failure, 'error'))) {
          return null;
        }
        return {
          settings: {
            version: 2, revision: settings.revision,
            default: routeOnly(settings.default), tiers: settings.tiers.map(selectionOnly),
          },
          models: value.models, failures: value.failures,
        };
      }

      const payloadOf = draft => ({ default: routeOnly(draft.default), tiers: draft.tiers.map(row => selectionOnly(row.selection)) });
      const modelInfo = (selection, models) => selection && models.find(model => modelKey(model) === modelKey(selection));
      const displayModel = model => `${model.name || model.model} · ${model.providerName || model.provider}`;
      const modelLabel = (selection, models) => displayModel(modelInfo(selection, models) || selection);
      const normalizeSearch = value => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
      const matchesModel = (model, query) => {
        const haystack = normalizeSearch([model.name, model.providerName, model.provider, model.model].join(' '));
        return normalizeSearch(query).trim().split(/\s+/u).every(term => haystack.includes(term));
      };
      const errorText = (error, t) => {
        if (typeof error === 'string') return error;
        if (error && typeof error.message === 'string' && error.message) return error.message;
        return t('unknownError');
      };
      const isConflict = error => /conflict|revision.*mismatch|stale.*revision/i.test(String(error && error.code || ''));

      function newCandidate(model) {
        const ids = model.efforts.map(effort => effort.id);
        const highest = ['max', 'xhigh', 'high', 'medium', 'low', 'minimal', 'off', 'none'].find(id => ids.includes(id)) || ids.at(-1);
        return { provider: model.provider, model: model.model, allowedEfforts: ids, ...(highest ? { reasoningEffort: highest } : {}) };
      }

      return { modelKey, routeOnly, selectionOnly, parseSnapshot, payloadOf, modelInfo,
        displayModel, modelLabel, matchesModel, errorText, isConflict, newCandidate };
    }
    const routing = createRoutingModel();

    // Routing editor: controller owns requests/drafts; views only render controls.
    function createRoutingEditor() {
      const { useState, useEffect, useRef, useCallback, useId } = React;
      const { modelKey, routeOnly, selectionOnly, parseSnapshot, payloadOf, modelInfo,
        displayModel, modelLabel, matchesModel, errorText, isConflict, newCandidate } = routing;

      function ModelSelect({ id, label, selection, models, query = '', disabled, onChange, t }) {
        const value = selection ? modelKey(selection) : '';
        const options = models.filter(model => matchesModel(model, query) || modelKey(model) === value);
        const missing = selection && !modelInfo(selection, models);
        return h('div', { className: 'sar-field' },
          h('label', { htmlFor: id }, label),
          h('select', {
            id, className: 'sar-select', value, disabled,
            onChange: event => {
              const chosen = models.find(model => modelKey(model) === event.target.value);
              if (chosen && chosen.available) onChange({ provider: chosen.provider, model: chosen.model });
            },
          },
          h('option', { value: '', disabled: true }, t('chooseModel')),
          missing && h('option', { value, disabled: true }, `${modelLabel(selection, models)} — ${t('missing')}`),
          ...options.map(model => h('option', {
            key: modelKey(model), value: modelKey(model), disabled: !model.available,
          }, `${displayModel(model)}${model.available ? '' : ` — ${t('unavailable')}`}`))));
      }

      const unsupportedEfforts = (selection, info) => [...new Set([
        ...(selection.allowedEfforts || []), ...(selection.reasoningEffort ? [selection.reasoningEffort] : []),
      ])].filter(id => !info?.efforts.some(effort => effort.id === id));
      const invalidEffortSelection = (selection, info) => Array.isArray(selection.allowedEfforts) && (
        unsupportedEfforts(selection, info).length > 0 || new Set(selection.allowedEfforts).size !== selection.allowedEfforts.length
        || (info?.efforts.length ? !selection.allowedEfforts.length || !selection.allowedEfforts.includes(selection.reasoningEffort)
          : selection.allowedEfforts.length > 0 || !!selection.reasoningEffort));
      function EffortSelect({ id, label, selection, models, disabled, onChange, t }) {
        const efforts = modelInfo(selection, models)?.efforts || [];
        const allowed = selection.allowedEfforts || [];
        const value = selection.reasoningEffort || '';
        const supported = effortId => efforts.some(effort => effort.id === effortId);
        const obsolete = unsupportedEfforts(selection, { efforts });
        const choices = [...efforts, ...obsolete.map(id => ({ id, name: `${id} — ${t('unsupportedEffort')}` }))];
        return h('div', { className: 'sar-field' },
          h('label', { htmlFor: id }, label || t('effort')),
          h('select', { id, className: 'sar-select', value, disabled: disabled || !efforts.length && !value,
            onChange: event => {
              if (disabled) return;
              const next = event.target.value;
              if (!efforts.length && next === '') {
                const { reasoningEffort, ...rest } = selection;
                onChange(rest);
              } else if (supported(next) && allowed.includes(next)) onChange({ ...selection, reasoningEffort: next });
            } },
            !value && efforts.length > 0 && h('option', { value: '', disabled: true }, t('chooseEffort')),
            !efforts.length && h('option', { value: '' }, t('noEfforts')),
            value && (!supported(value) || !allowed.includes(value)) && h('option', { value, disabled: true }, `${value} — ${t('unsupportedEffort')}`),
            ...efforts.filter(effort => allowed.includes(effort.id)).map(effort => h('option', { key: effort.id, value: effort.id }, effort.name || effort.id))),
          h('span', { className: 'sar-muted' }, t(efforts.length ? 'allowedEfforts' : 'noEfforts')),
          ...choices.map(effort => h('label', { key: effort.id }, h('input', {
            type: 'checkbox', checked: allowed.includes(effort.id), disabled: disabled || effort.id === value && supported(effort.id),
            onChange: event => {
              if (disabled || effort.id === value && supported(effort.id)) return;
              const chosen = new Set(allowed);
              if (event.target.checked) { if (!supported(effort.id)) return; chosen.add(effort.id); } else chosen.delete(effort.id);
              const next = { ...selection, allowedEfforts: choices.filter(item => chosen.has(item.id)).map(item => item.id) };
              if (!event.target.checked && effort.id === value) delete next.reasoningEffort;
              onChange(next);
            },
          }), ' ', effort.name || effort.id)));
      }
      function SelectionWarning({ selection, models, t }) {
        if (!selection) return null;
        const info = modelInfo(selection, models);
        const unsupported = unsupportedEfforts(selection, info);
        return h(React.Fragment, null,
          (!info || !info.available) && h('div', { className: 'sar-warning' }, t(info ? 'unavailable' : 'missing')),
          unsupported.length > 0 && h('div', { className: 'sar-warning' }, `${t('unsupportedEffort')}: ${unsupported.join(', ')}`),
          info && unsupported.length === 0 && invalidEffortSelection(selection, info) && h('div', { className: 'sar-warning' }, t('requiredEffort')));
      }

      function useRouterController({ api, t, onSaveState, saving, onDraftChange }) {
        const id = useId();
        const nextId = useRef(0);
        const pending = useRef(null);
        const [state, setState] = useState({
          snapshot: null, draft: null, busy: 'snapshot', error: null,
          conflict: false, saved: false, confirmReload: false, confirmClear: false,
        });
        const [query, setQuery] = useState('');
        const [candidate, setCandidate] = useState(null);

        const request = useCallback(async (method, args = {}) => {
          if (pending.current) return;
          const operation = { controller: new AbortController() };
          pending.current = operation;
          setState(previous => ({ ...previous, busy: method, error: null, saved: false, confirmReload: false, confirmClear: false }));
          try {
            const value = await api(method, args, operation.controller.signal);
            if (pending.current !== operation || operation.controller.signal.aborted) return;
            const snapshot = parseSnapshot(value);
            if (!snapshot) throw Object.assign(new Error(), { localeKey: 'invalidSnapshot' });
            const draft = {
              default: routeOnly(snapshot.settings.default),
              tiers: snapshot.settings.tiers.map(selection => ({ id: ++nextId.current, selection: selectionOnly(selection) })),
            };
            setState({ snapshot, draft, busy: null, error: null, conflict: false, saved: method === 'save', confirmReload: false, confirmClear: false });
          } catch (error) {
            if (pending.current !== operation || operation.controller.signal.aborted) return;
            setState(previous => ({
              ...previous, busy: null, error: { method, detail: error },
              conflict: previous.conflict || (method === 'save' && isConflict(error)),
            }));
          } finally {
            if (pending.current === operation) pending.current = null;
          }
        }, [api]);

        useEffect(() => {
          void request('snapshot', {});
          return () => {
            const operation = pending.current;
            pending.current = null;
            if (operation) operation.controller.abort();
          };
        }, [request]);

        const { snapshot, draft, busy, error, conflict, saved, confirmReload, confirmClear } = state;
        const dirty = !!(draft && snapshot && JSON.stringify(payloadOf(draft)) !== JSON.stringify({
          default: snapshot.settings.default, tiers: snapshot.settings.tiers,
        }));
        const locked = !!saving || !!busy || confirmReload || confirmClear;
        const edit = change => {
          if (pending.current || locked) return;
          onDraftChange?.();
          setState(previous => previous.draft ? { ...previous, draft: change(previous.draft), saved: false } : previous);
        };
        const reload = () => {
          if (pending.current) return;
          if (dirty) setState(previous => ({ ...previous, confirmReload: true }));
          else void request('snapshot', {});
        };
        const move = (rowId, direction) => edit(previous => {
          const tiers = previous.tiers.slice();
          const from = tiers.findIndex(row => row.id === rowId);
          const to = from + direction;
          if (from < 0 || to < 0 || to >= tiers.length) return previous;
          [tiers[from], tiers[to]] = [tiers[to], tiers[from]];
          return { ...previous, tiers };
        });
        const models = snapshot ? snapshot.models : [];
        const selectedCandidate = modelInfo(candidate, models);
        const candidateKeys = new Set(draft ? draft.tiers.map(row => modelKey(row.selection)) : []);
        const defaultModels = models.filter(model => candidateKeys.has(modelKey(model)));
        const defaultIsCandidate = !!(draft?.default && candidateKeys.has(modelKey(draft.default)));
        const duplicateCandidate = !!(candidate && candidateKeys.has(modelKey(candidate)));
        const unconfigured = !!draft && draft.default === null && draft.tiers.length === 0;
        const valid = unconfigured || defaultIsCandidate && candidateKeys.size === draft.tiers.length && draft.tiers.every(({ selection }) => {
          const info = modelInfo(selection, models);
          return info?.available && Array.isArray(selection.allowedEfforts) && !invalidEffortSelection(selection, info);
        });
        const accept = value => {
          const next = parseSnapshot(value);
          if (!next) throw new Error(t('invalidSnapshot'));
          setState({ snapshot: next, draft: { default: routeOnly(next.settings.default), tiers: next.settings.tiers.map(selection => ({ id: ++nextId.current, selection: selectionOnly(selection) })) }, busy: null, error: null, conflict: false, saved: true, confirmReload: false, confirmClear: false });
        };
        useSaveState(onSaveState, { collect: () => ({ revision: snapshot.settings.revision, ...payloadOf(draft) }), accept }, locked || !valid || conflict, !!busy, snapshot?.settings.revision);
        const selections = draft ? [draft.default, ...draft.tiers.map(row => row.selection)].filter(Boolean) : [];
        const hasWarning = selections.some(selection => {
          const info = modelInfo(selection, models);
          return !info || !info.available || invalidEffortSelection(selection, info);
        });
        const status = busy === 'save' ? 'saving' : busy ? 'loading' : saved ? 'saved'
          : conflict ? 'conflictTitle' : draft && !unconfigured && !defaultIsCandidate ? 'requiredDefault' : dirty ? 'unsaved' : 'unchanged';
        const updateTier = (rowId, selection) => edit(previous => ({
          ...previous, tiers: previous.tiers.map(row => row.id === rowId ? { ...row, selection } : row),
        }));
        const removeTier = rowId => edit(previous => ({ ...previous, tiers: previous.tiers.filter(row => row.id !== rowId) }));
        const changeDefault = selection => edit(previous => ({ ...previous, default: selection }));
        const addCandidate = () => {
          if (!selectedCandidate?.available || duplicateCandidate) return;
          const row = { id: ++nextId.current, selection: newCandidate(selectedCandidate) };
          edit(previous => ({ ...previous, tiers: [...previous.tiers, row] }));
        };
        return { id, snapshot, draft, busy, error, conflict, saved, confirmReload, confirmClear,
          query, candidate, models, locked, selectedCandidate, defaultModels,
          duplicateCandidate, hasWarning, status, reload, move, updateTier, removeTier,
          changeDefault, addCandidate, setQuery, setCandidate,
          requestClear: () => { if (!locked && !pending.current) setState(previous => ({ ...previous, confirmClear: true })); },
          cancelClear: () => setState(previous => ({ ...previous, confirmClear: false })),
          clearDraft: () => {
            if (saving || busy || pending.current) return;
            if (confirmClear) onDraftChange?.();
            setState(previous => previous.confirmClear ? { ...previous, draft: { default: null, tiers: [] }, saved: false, confirmClear: false } : previous);
          },
          cancelReload: () => setState(previous => ({ ...previous, confirmReload: false, confirmClear: false })),
          discardReload: () => { void request('snapshot', {}); } };
      }

      function RouterPage(props) {
        const { t } = props;
        const { id, snapshot, draft, busy, error, conflict, saved, confirmReload, confirmClear,
          query, candidate, models, locked, selectedCandidate, defaultModels,
          duplicateCandidate, hasWarning, status, reload, move, updateTier, removeTier,
          changeDefault, addCandidate, setQuery, setCandidate, requestClear, cancelClear, clearDraft, cancelReload, discardReload } = useRouterController(props);
        const button = (label, onClick, disabled, className = '') => h('button', {
          type: 'button', className: `sar-button ${className}`, disabled, onClick,
        }, t(label));
        return h('div', { className: 'sar-page', 'aria-busy': !!busy }, h('style', null, ROUTER_CSS),
          h('div', { className: 'sar-content' },
            h('header', { className: 'sar-header' },
              h('div', null, h('h1', null, t('panel')), h('p', { className: 'sar-muted' }, t('subtitle'))),
              button(busy === 'snapshot' ? 'refreshing' : 'refresh', reload, locked)),
            h('section', { className: 'sar-card', 'aria-label': t('instructions') },
              h('div', { className: 'sar-intro' },
                h('p', null, t('setup')), h('p', null, t('liveHelp')), h('p', { className: 'sar-muted' }, t('sourceHelp')))),
            error && h('div', { className: 'sar-notice', role: 'alert' },
              h('strong', null, t(error.method === 'snapshot' ? 'loadFailed' : conflict ? 'conflictTitle' : 'saveFailed')),
              h('p', { className: 'sar-error-detail' },
                error.detail && error.detail.code ? `${error.detail.code}: ` : '',
                error.detail && error.detail.localeKey ? t(error.detail.localeKey) : errorText(error.detail, t)),
              h('p', { className: 'sar-muted' }, t(error.method === 'save' ? 'preserved' : snapshot ? 'staleSnapshot' : 'loadFailed'))),
            conflict && h('p', { className: 'sar-notice', role: 'alert' }, t('conflictHelp')),
            confirmReload && h('section', {
              className: 'sar-notice', role: 'alert', 'aria-labelledby': `${id}-reload-title`, 'aria-describedby': `${id}-reload-help`,
            },
            h('strong', { id: `${id}-reload-title` }, t('reloadTitle')),
            h('p', { id: `${id}-reload-help` }, t('reloadHelp')),
            h('div', { className: 'sar-actions' },
              button('cancel', cancelReload, false),
              button('discardReload', discardReload, false, 'sar-primary'))),
            confirmClear && h('section', {
              className: 'sar-notice', role: 'alert', 'aria-labelledby': `${id}-clear-title`, 'aria-describedby': `${id}-clear-help`,
            },
            h('strong', { id: `${id}-clear-title` }, t('clearTitle')),
            h('p', { id: `${id}-clear-help` }, t('clearHelp')),
            h('div', { className: 'sar-actions' },
              button('cancel', cancelClear, !!props.saving || !!busy),
              button('confirmClear', clearDraft, !!props.saving || !!busy, 'sar-primary'))),
            !snapshot && h('div', { className: 'sar-empty', role: 'status' }, t(busy ? 'loading' : 'loadFailed')),
            snapshot && draft && h(React.Fragment, null,
              snapshot.failures.length > 0 && h('section', { className: 'sar-notice', role: 'alert' },
                h('strong', null, t('providerFailures')), h('p', { className: 'sar-muted' }, t('providerFailuresHelp')),
                h('ul', { className: 'sar-failures' }, ...snapshot.failures.map((failure, index) => h('li', { key: `${failure.provider}-${index}` },
                  h('code', null, failure.provider), ': ', h('span', { className: 'sar-error-detail' }, errorText(failure.error, t)))))),
              !models.length ? h('p', { className: 'sar-notice', role: 'status' }, t('noModels'))
                : !models.some(model => model.available) && h('p', { className: 'sar-notice', role: 'status' }, t('noAvailable')),
              h('section', { className: 'sar-card', 'aria-labelledby': `${id}-tiers-title` },
                h('h2', { id: `${id}-tiers-title` }, t('tiersTitle'), ' ', h('span', { className: 'sar-badge' }, draft.tiers.length)),
                h('p', { className: 'sar-muted', id: `${id}-tiers-help` }, t('tiersHelp')),
                (draft.default || draft.tiers.length > 0) && button('clearRouting', requestClear, locked),
                h('ol', { className: 'sar-tiers', 'aria-label': t('tiersTitle'), 'aria-describedby': `${id}-tiers-help` },
                  ...draft.tiers.map((row, index) => h('li', { key: row.id, className: 'sar-tier' },
                    h('span', { className: 'sar-position', 'aria-label': `${t('capability')} ${index + 1}` }, index + 1),
                    h('div', { className: 'sar-model' },
                      h('div', { className: 'sar-model-name' }, modelLabel(row.selection, models)),

                      h(SelectionWarning, { selection: row.selection, models, t })),
                    h(EffortSelect, {
                      id: `${id}-tier-${row.id}-effort`, label: `${t('capability')} ${index + 1} · ${t('effort')}`,
                      selection: row.selection, models, disabled: locked, t,
                      onChange: selection => updateTier(row.id, selection),
                    }),
                    h('div', { className: 'sar-actions' },
                      ...[
                        ['moveUp', () => move(row.id, -1), index === 0],
                        ['moveDown', () => move(row.id, 1), index === draft.tiers.length - 1],
                        ['remove', () => removeTier(row.id), !!draft.default && modelKey(draft.default) === modelKey(row.selection)],
                      ].map(([action, onClick, disabled]) => h('button', {
                        key: action, type: 'button', className: 'sar-button sar-small', onClick, disabled: locked || disabled,
                        'aria-label': `${t(action)} · ${t('capability')} ${index + 1} · ${modelLabel(row.selection, models)}`,
                      }, t(action))))))),
                !draft.tiers.length && h('p', { className: 'sar-empty' }, t('noTiers')),
                h('div', { className: 'sar-add' },
                  h('h3', null, t('addTitle')),
                  h('div', { className: 'sar-add-fields' },
                    h('div', { className: 'sar-field' },
                      h('label', { htmlFor: `${id}-search` }, t('search')),
                      h('input', {
                        id: `${id}-search`, type: 'search', className: 'sar-input', value: query, disabled: locked,
                        placeholder: t('searchPlaceholder'), onChange: event => setQuery(event.target.value),
                      })),
                    h(ModelSelect, {
                      id: `${id}-candidate`, label: t('candidate'), selection: candidate, models, query, disabled: locked, t, onChange: setCandidate,
                    }),
                    button('add', addCandidate, locked || !selectedCandidate || !selectedCandidate.available || duplicateCandidate)),
                  query.trim() && !models.some(model => matchesModel(model, query)) && h('p', { className: 'sar-muted', role: 'status' }, t('noMatches')),
                  h(SelectionWarning, { selection: candidate, models, t }),
                  h('p', { className: 'sar-muted' }, t('addHelp')))),
              h('section', { className: 'sar-card', 'aria-labelledby': `${id}-default-title` },
                h('h2', { id: `${id}-default-title` }, t('defaultTitle')),
                h('p', { className: 'sar-muted' }, t('defaultHelp')),
                h('div', { className: 'sar-fields' },
                  h(ModelSelect, {
                    id: `${id}-default-model`, label: t('model'), selection: draft.default, models: defaultModels, disabled: locked || !draft.tiers.length, t,
                    onChange: changeDefault,
                  }),
                  null),

                h(SelectionWarning, { selection: draft.default, models, t }),
                null),
              hasWarning && h('p', { className: 'sar-notice' }, t('unavailableHelp')),
              h('footer', { className: 'sar-savebar', 'data-saved': saved },
                h('div', { className: 'sar-status', role: 'status', 'aria-live': 'polite', 'aria-atomic': true },
                  h('div', null, t(status)),
                  saved && h('div', { className: 'sar-muted' }, t('savedHelp')),
                  h('div', { className: 'sar-muted' }, `${t('revision')}: ${snapshot.settings.revision}`))))));
      }

      return { Page: RouterPage };
    }
    const routerUI = createRoutingEditor();

    for (const language of ['zh', 'en']) {
      DICTS[language].router = language === 'zh' ? ROUTER_ZH : ROUTER_EN;
      for (const [key, value] of Object.entries(DICTS[language].router)) DICTS[language]['router.' + key] = value;
    }

    function fallbackTranslate(key, vars) {
      const language = (typeof navigator !== 'undefined' && navigator.language || 'en').toLowerCase();
      const dict = language.startsWith('zh') ? DICTS.zh : DICTS.en;
      let text = dict[key] ?? DICTS.en[key] ?? key;
      if (vars) {
        text = String(text).replace(/\{(\w+)\}/g, (match, name) => (
          vars[name] === undefined ? match : String(vars[name])
        ));
      }
      return text;
    }

    function number(value) {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : 0;
    }

    // Transport: HTTP error details and native RPC envelopes stay outside UI state.
    function createTransport() {
      async function request(method, body, endpoint = 'api/agent-control-center/compaction') {
        const url = new URL(endpoint, document.baseURI || window.location.href);
        const response = await fetch(url, {
          method,
          credentials: 'same-origin',
          headers: body === undefined ? {} : { 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        let data = null;
        try {
          data = await response.json();
        } catch {
          data = null;
        }
        if (!response.ok || data?.ok === false) {
          const message = data?.error?.message || `${method} ${url.pathname} returned ${response.status}`;
          const error = new Error(message);
          error.details = data?.error?.details;
          error.code = data?.error?.code;
          error.partial = data?.partial;
          throw error;
        }
        return data;
      }

      let rpcSequence = 0;
      async function routerApi(method, args = {}, signal) {
        const rpcId = 'agent-control-center-routing-' + Date.now() + '-' + (++rpcSequence);
        const url = new URL('api/agent-control-center/routing', document.baseURI || window.location.href);
        const response = await fetch(url, {
          method: 'POST', credentials: 'same-origin', signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'client-request', rpcId, method: 'agent-control-center/routing', payload: { method, args } }),
        });
        let envelope;
        try { envelope = await response.json(); } catch { throw new Error('Invalid subagent router response'); }
        const result = envelope?.result;
        if (!response.ok || envelope?.type !== 'server-response' || envelope.rpcId !== rpcId || !result) {
          throw new Error('Subagent router request failed (' + response.status + ')');
        }
        if (result.ok === true && Object.hasOwn(result, 'value')) return result.value;
        const error = new Error(result.error?.message || 'Subagent router request failed');
        if (typeof result.error?.code === 'string') error.code = result.error.code;
        throw error;
      }

      return { request, routerApi };
    }
    const { request, routerApi } = createTransport();

    function field(label, input, hint) {
      return h('label', { style: styles.field },
        h('span', { style: styles.label }, label),
        input,
        hint ? h('span', { style: styles.hint }, hint) : null);
    }

    // Compaction editor controller owns snapshots, payloads and draft-safe reloads.
    function useCompactionController(props) {
      const t = props.t || fallbackTranslate;
      const [snapshot, setSnapshot] = React.useState(null);
      const [rows, setRows] = React.useState([]);
      const [global, setGlobal] = React.useState({
        retainTokens: '30000',
        headroomTokens: '8192',
        summarizerMaxTokens: '20000',
        summarizerUnlimited: false,
      });
      const [loading, setLoading] = React.useState(true);
      const [loadError, setLoadError] = React.useState(null);
      const [result, setResult] = React.useState(null);
      const [presets, setPresets] = React.useState([]);
      const [selectedPresets, setSelectedPresets] = React.useState([]);

      async function load(propagate = false) {
        setLoading(true);
        setLoadError(null);
        try {
          const data = await request('GET');
          baseline.current = null;
          setSnapshot(data);
          const availablePresets = (data.presets || []).filter(preset => preset && preset.id);
          setPresets(availablePresets);
          // A broken runtime preset that still has an upstream declaration is
          // repaired by syncing it from the current declaration, so keep it
          // usable. The server's saved selection wins; a fresh store proposes
          // every managed preset.
          const usable = availablePresets
            .filter(preset => !preset.broken || preset.upstream)
            .map(preset => preset.id);
          const saved = Array.isArray(data.selectedPresets)
            ? data.selectedPresets.filter(id => usable.includes(id))
            : [];
          setSelectedPresets(saved.length > 0 ? saved : usable);
          setRows((data.models || []).map(model => ({
            provider: model.provider,
            providerName: model.providerName,
            model: model.model,
            name: model.name || model.model,
            window: model.window,
            compactAtTokens: String(model.compactAtTokens),
            enabled: model.enabled === true,
          })));
          setGlobal({
            retainTokens: String(data.global.retainTokens),
            headroomTokens: String(data.global.headroomTokens),
            summarizerMaxTokens: String(data.global.summarizerMaxTokens),
            summarizerUnlimited: data.global.summarizerUnlimited === true,
          });
        } catch (error) {
          setLoadError(error);
          if (propagate) throw error;
        } finally {
          setLoading(false);
        }
      }

      React.useEffect(() => {
        void load();
      }, []);

      function updateRow(index, patch) {
        props.onDraftChange?.();
        setRows(current => current.map((row, position) => (
          position === index ? { ...row, ...patch } : row
        )));
      }

      function togglePreset(id) {
        props.onDraftChange?.();
        setSelectedPresets(current => (
          current.includes(id) ? current.filter(item => item !== id) : [...current, id]
        ));
      }

      const body = () => ({
        models: rows.map(row => ({ provider: row.provider, model: row.model, enabled: row.enabled === true, compactAtTokens: number(row.compactAtTokens) })),
        presets: selectedPresets,
        retainTokens: number(global.retainTokens), headroomTokens: number(global.headroomTokens),
        summarizerMaxTokens: global.summarizerUnlimited === true ? 'model' : number(global.summarizerMaxTokens),
      });
      const baseline = React.useRef(null);
      const [confirmReload, setConfirmReload] = React.useState(false);
      const serialized = JSON.stringify(body());
      React.useEffect(() => { if (snapshot && !loading && baseline.current === null) baseline.current = serialized; }, [snapshot, loading, serialized]);
      const reload = () => {
        if (props.saving || loading) return;
        if (baseline.current !== null && baseline.current !== serialized) setConfirmReload(true);
        else void load();
      };
      useSaveState(props.onSaveState, { collect: body, accept: async data => {
        setResult(data);
        try { await load(true); }
        catch (error) { throw Object.assign(new Error(t('savedRefreshFailed') + ': ' + error.message), { code: 'REFRESH_FAILED', partial: { compactionSaved: true, routingSaved: true, compaction: data } }); }
      } }, !!props.saving || loading || !snapshot || !!loadError || confirmReload, loading);

      return { snapshot, rows, global, loading, loadError, result, presets,
        selectedPresets, confirmReload, reload, updateRow, togglePreset,
        updateGlobal: patch => { props.onDraftChange?.(); setGlobal(current => ({ ...current, ...patch })); },
        cancelReload: () => setConfirmReload(false),
        discardReload: async () => { setConfirmReload(false); await load(); } };
    }

    function CompactionPage(props) {
      const t = props.t || fallbackTranslate;
      const { snapshot, rows, global, loading, loadError, result, presets,
        selectedPresets, confirmReload, reload, updateRow, togglePreset,
        updateGlobal, cancelReload, discardReload } = useCompactionController(props);
      if (loading && !snapshot) {
        return h('div', { style: styles.page }, h('p', null, t('loading')));
      }
      if (loadError && !snapshot) {
        return h('div', { style: styles.page },
          h('h2', { style: styles.title }, t('title')),
          h('p', { style: styles.error }, `${t('loadFailed')}: ${loadError.message}`),
          h('button', { type: 'button', style: styles.button, disabled: props.saving || loading, onClick: reload }, t('reload')),
        );
      }

      return h('div', { style: { ...styles.page, height: 'auto', overflow: 'visible', padding: 0 } },
        h('fieldset', { disabled: !!props.saving || loading || confirmReload, style: { border: 0, padding: 0, margin: 0, minWidth: 0 } },
        h('div', { style: styles.content },
        loadError && h('div', { role: 'alert', style: styles.errorBox },
          h('p', null, `${t('loadFailed')}: ${loadError.message}`),
          h('p', { style: styles.hint }, t('router.staleSnapshot'))),
        h('div', null,
          h('h2', { style: styles.title }, t('title')),
          h('p', { style: styles.intro }, t('intro')),
        ),
        h('section', { style: styles.section },
          h('h3', { style: styles.subtitle }, t('presets')),
          presets.length === 0
            ? h('p', { style: styles.hint }, 'standard')
            : h('div', { style: styles.grid },
              presets.map(preset => h('label', {
                key: preset.id,
                style: styles.field,
              },
              h('span', { style: styles.label },
                h('input', {
                  type: 'checkbox',
                  disabled: preset.managed === false || (Boolean(preset.broken) && !preset.upstream),
                  checked: selectedPresets.includes(preset.id),
                  onChange: () => togglePreset(preset.id),
                }),
                ' ',
                preset.name ? `${preset.name} (${preset.id})` : preset.id,
                preset.isDefault ? ` · ${t('defaultPreset')}` : '',
                preset.broken ? ` · ${t('brokenPreset')}` : '',
              ),
              preset.managed === false
                ? h('span', { style: styles.error }, t('unmanagedPreset'))
                : preset.error
                  ? h('span', { style: styles.error }, preset.error)
                  : null,
              )),
            ),
          h('p', { style: styles.hint }, t('presetsHint')),
          h('p', { style: styles.note }, t('filesNote')),
          Array.isArray(snapshot?.legacyPresetRows) && snapshot.legacyPresetRows.length > 0
            ? h('p', { style: styles.warning }, t('legacyRows', { count: snapshot.legacyPresetRows.length }))
            : null,
          h('p', { style: styles.note }, t('prunerNote')),
        ),
        rows.length === 0
          ? h('p', null, t('noModels'))
          : h('div', { style: styles.tableWrap },
            h('table', { style: styles.table },
              h('thead', null,
                h('tr', null,
                  [t('model'), t('window'), t('compactAt'), t('policy')]
                    .map((label, index) => h('th', { key: `h-${index}`, style: styles.th }, label)),
                ),
              ),
              h('tbody', null,
                rows.map((row, index) => h('tr', { key: `${row.provider}/${row.model}` },
                  h('td', { style: styles.td },
                    h('div', { style: styles.modelName }, `${row.name || row.model} · ${row.providerName || row.provider}`),
                  ),
                  h('td', { style: styles.td },
                    h('div', null, row.window.toLocaleString()),
                    h('div', { style: styles.hint }, t('windowHelp')),
                  ),
                  h('td', { style: styles.td },
                    h('input', {
                      type: 'number',
                      min: 1,
                      step: 1,
                      value: row.compactAtTokens,
                      style: styles.input,
                      onChange: event => updateRow(index, {
                        compactAtTokens: event.target.value,
                        enabled: true,
                      }),
                    }),
                    h('div', { style: styles.hint }, t('compactHelp')),
                  ),
                  h('td', { style: styles.td },
                    h('input', {
                      type: 'checkbox',
                      checked: row.enabled === true,
                      onChange: event => updateRow(index, { enabled: event.target.checked }),
                    }),
                    h('div', { style: styles.hint }, t('policyHint')),
                  ),
                )),
              ),
            ),
          ),
        h('section', { style: styles.section },
          h('h3', { style: styles.subtitle }, t('global')),
          h('div', { style: styles.grid },
            field(t('retain'), h('input', {
              type: 'number',
              min: 1,
              step: 1,
              value: global.retainTokens,
              style: styles.input,
              onChange: event => updateGlobal({ retainTokens: event.target.value }),
            }), t('retainHelp')),
            field(t('headroom'), h('input', {
              type: 'number',
              min: 0,
              step: 1,
              value: global.headroomTokens,
              style: styles.input,
              onChange: event => updateGlobal({ headroomTokens: event.target.value }),
            }), t('headroomHelp')),
            field(t('summarizer'), h('input', {
              type: 'number',
              min: 1,
              step: 1,
              value: global.summarizerMaxTokens,
              disabled: global.summarizerUnlimited === true,
              style: styles.input,
              onChange: event => updateGlobal({ summarizerMaxTokens: event.target.value }),
            }), t('summarizerHelp')),
            field(t('summarizerUnlimited'), h('input', {
              type: 'checkbox',
              checked: global.summarizerUnlimited === true,
              onChange: event => updateGlobal({ summarizerUnlimited: event.target.checked }),
            }), t('summarizerUnlimitedHelp')),
          ),
          h('p', { style: styles.hint }, t('reserveHidden')),
        ),
        h('div', { style: styles.actions },
          h('button', {
            type: 'button',
            style: styles.secondary,
            disabled: props.saving || loading,
            onClick: reload,
          }, t('reload')),
        ),
        result
          ? h('section', { style: styles.resultBox },
            h('h3', { style: styles.subtitle }, t('result')),
            h('p', { style: result.changed ? styles.success : styles.muted },
              result.changed ? t('changed') : t('unchanged')),
            Array.isArray(result.presets) && result.presets.length > 0
              ? h('p', { style: styles.hint }, `${t('appliedPresets')}: ${result.presets.join(', ')}`)
              : null,
            result.changed ? h('p', { style: styles.hint }, t('prunerResult')) : null,
            h('table', { style: styles.table },
              h('thead', null,
                h('tr', null,
                  [t('model'), t('target'), t('actual')]
                    .map((label, index) => h('th', { key: `r-${index}`, style: styles.th }, label)),
                ),
              ),
              h('tbody', null,
                (result.models || []).map(row => h('tr', { key: `${row.provider}/${row.model}` },
                  h('td', { style: styles.td }, `${snapshot?.models?.find(model => model.provider === row.provider && model.model === row.model)?.name || row.model} · ${row.providerName || row.provider}`),
                  h('td', { style: styles.td }, row.targetTokens.toLocaleString()),
                  h('td', { style: styles.td }, row.actualTokens.toLocaleString()),
                )),
              ),
            ),
            (result.reserveNotes || []).map((note, index) => h('p', { key: `n-${index}`, style: styles.warning }, note)),
            h('p', { style: styles.restart }, t('restart')),
          )
          : null,
        )),
        confirmReload && h('div', { role: 'alert', style: styles.note },
          h('p', null, t('router.reloadHelp')),
          h('button', { type: 'button', disabled: !!props.saving, onClick: cancelReload }, t('router.cancel')),
          h('button', { type: 'button', disabled: !!props.saving, onClick: discardReload }, t('router.discardReload'))),
      );
    }

    // Combined save coordinator: one write, revision blocking and partial outcomes.
    function useCombinedSave(props) {
      const t = props.t || fallbackTranslate;
      const [saveStates, setSaveStates] = React.useState({});
      const [saving, setSaving] = React.useState(false);
      const [outcome, setOutcome] = React.useState(null);
      const [blockedRevision, setBlockedRevision] = React.useState(null);
      const pending = React.useRef(false);
      const onDraftChange = React.useCallback(() => setOutcome(current => current?.ok ? null : current), []);
      const reportCompaction = React.useCallback(value => setSaveStates(current => ({ ...current, compaction: value })), []);
      const reportRouter = React.useCallback(value => setSaveStates(current => ({ ...current, router: value })), []);
      const disabled = saving || (blockedRevision !== null && blockedRevision === saveStates.router?.revision) || !saveStates.compaction || !saveStates.router || saveStates.compaction.disabled || saveStates.router.disabled;
      const save = async () => {
        if (disabled || pending.current) return;
        pending.current = true; setSaving(true); setOutcome(null);
        try {
          const value = await request('POST', { compaction: saveStates.compaction.collect(), routing: saveStates.router.collect() }, 'api/agent-control-center');
          if (value?.ok !== true || !value.compaction || !routing.parseSnapshot(value.routing)) throw new Error(t('router.invalidResponse'));
          // Accept routing only after the compaction reread succeeds, so refresh
          // failure preserves the routing draft and its revision block.
          await saveStates.compaction.accept(value.compaction);
          saveStates.router.accept(value.routing);
          setOutcome({ ok: true });
        } catch (error) {
          setOutcome({ ok: false, error });
          if (error.partial?.routingSaved || /conflict/i.test(error.code || '')) setBlockedRevision(saveStates.router?.revision);
        }
        finally { pending.current = false; setSaving(false); }
      };
      return { saving, outcome, disabled, save, reportCompaction, reportRouter, onDraftChange };
    }

    function Page(props) {
      const t = props.t || fallbackTranslate;
      const { saving, outcome, disabled, save, reportCompaction, reportRouter, onDraftChange } = useCombinedSave(props);
      return h('div', { style: { ...styles.page, height: '100%' }, 'aria-busy': saving },
        h('div', { style: styles.content },
          h('header', { style: styles.actions },
            h('h1', { style: styles.title }, t('tab')),
            h('button', { type: 'button', style: { ...styles.button, marginLeft: 'auto' }, disabled, onClick: save }, t(saving ? 'saving' : 'saveAll')),
            h('span', { style: styles.hint }, t('saveScope'))),
          outcome && h('div', { role: outcome.ok ? 'status' : 'alert', style: outcome.ok ? styles.success : styles.errorBox },
            outcome.ok ? t('allSaved') : h(React.Fragment, null,
              h('p', null, t('partialSave')),
              h('p', null, outcome.error.code ? outcome.error.code + ': ' : '', outcome.error.message),
              outcome.error.partial && h('pre', { style: styles.pre }, JSON.stringify(outcome.error.partial, null, 2)))),
          h(CompactionPage, { ...props, saving, onSaveState: reportCompaction, onDraftChange }),
          h(routerUI.Page, { api: routerApi, t: key => t('router.' + key), saving, onSaveState: reportRouter, onDraftChange })));
    }

    // Match the host menu row while keeping this Client module self-contained.
    const SIDEBAR_MENU_CSS = `
      .acc-sidebar-menu-item {
        appearance: none; box-sizing: border-box; display: flex; align-items: center;
        gap: 6px; width: 100%; min-height: 34px; padding: 6px 8px;
        border: none; border-radius: 8px; background: transparent;
        color: var(--dsw-alias-label-primary); cursor: pointer;
        font-family: inherit; font-size: 13px; font-weight: 400; line-height: 20px; text-align: left;
      }
      @media (hover: hover) {
        .acc-sidebar-menu-item:hover { background: var(--dsw-alias-interactive-bg-hover); }
      }
      .acc-sidebar-menu-item:focus-visible {
        background: var(--dsw-alias-interactive-bg-hover); outline: none;
      }
      .acc-sidebar-menu-icon { display: inline-flex; flex: none; width: 14px; height: 14px; }
      .acc-sidebar-menu-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    `;
    function SidebarButton({ t, current, onSelect }) {
      return h('div', null,
        h('style', null, SIDEBAR_MENU_CSS),
        h('button', { type: 'button', role: 'menuitem', className: 'acc-sidebar-menu-item',
          onClick: onSelect, 'aria-current': current ? 'page' : undefined },
          h('svg', { className: 'acc-sidebar-menu-icon', viewBox: '0 0 16 16', fill: 'none',
            stroke: 'currentColor', strokeWidth: 1, strokeLinecap: 'round', strokeLinejoin: 'round',
            'aria-hidden': true, focusable: 'false' },
            h('path', { d: 'M2 4h2.5M7.5 4H14M2 8h6.5M11.5 8H14M2 12h2.5M7.5 12H14' }),
            h('circle', { cx: 6, cy: 4, r: 1.5 }),
            h('circle', { cx: 10, cy: 8, r: 1.5 }),
            h('circle', { cx: 6, cy: 12, r: 1.5 })),
          h('span', { className: 'acc-sidebar-menu-label' }, t('tab'))));
    }

    // Host integration: effect-owned locales and exactly two slot registrations.

    return {
      inject: ['slots', 'locale', 'layout'],
      apply(ctx) {
        const locale = ctx.get('locale');
        let translate = fallbackTranslate;
        let disposeLocale = null;
        if (locale && typeof locale.register === 'function') {
          try {
            disposeLocale = locale.register(NS, DICTS);
            if (typeof locale.bind === 'function') translate = locale.bind(NS);
            ctx.effect(() => () => {
              if (typeof disposeLocale === 'function') disposeLocale();
            }, 'agent-control-center: locale dictionary');
          } catch (error) {
            console.error('[agent-control-center] locale registration failed', error);
          }
        }
        const t = (key, vars) => {
          let text;
          try {
            text = translate(key);
          } catch {
            text = fallbackTranslate(key);
          }
          if (vars) {
            text = String(text).replace(/\{(\w+)\}/g, (match, name) => (
              vars[name] === undefined ? match : String(vars[name])
            ));
          }
          return text;
        };
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, props => h(Page, { ...props, t })));
        ctx.slots.inject('sidebar.panellist.actions', () => ctx.slots.register({
          name: 'sidebar.panellist.actions',
          id: PANEL_ID,
          order: -10,
          locale: NS,
        }, ({ onDismiss }) => h(SidebarButton, { t,
          current: ctx.layout.panelInfo.getSnapshot().activePanelId === PANEL_ID,
          onSelect: () => {
            onDismiss?.();
            ctx.layout.selectPanel(PANEL_ID);
          },
        })));

      },
    };
  },
});
}

const styles = {
  page: {
    boxSizing: 'border-box',
    height: '100%',
    minHeight: 0,
    overflow: 'auto',
    padding: 'calc(var(--dsh-frame-top-clearance, 24px) + 10px) 28px 36px',
    paddingLeft: 'max(28px, var(--dsh-frame-leading-clearance, 0px))',
    color: 'inherit',
    fontSize: '13px',
    lineHeight: 1.45,
  },
  content: {
    display: 'grid',
    gap: '16px',
    maxWidth: '1120px',
    margin: '0 auto',
  },
  title: { margin: 0, fontSize: '18px', fontWeight: 600 },
  subtitle: { margin: 0, fontSize: '14px', fontWeight: 600 },
  intro: { margin: '6px 0 0', opacity: 0.75, maxWidth: '820px' },
  tableWrap: { overflowX: 'auto', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '8px' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: '12px' },
  th: {
    textAlign: 'left',
    padding: '9px 10px',
    borderBottom: '1px solid var(--dsw-alias-border-l1)',
    whiteSpace: 'nowrap',
    fontWeight: 600,
    opacity: 0.8,
  },
  td: {
    verticalAlign: 'top',
    padding: '10px',
    borderBottom: '1px solid var(--dsw-alias-border-l1)',
  },
  modelName: { fontWeight: 600, marginBottom: '2px' },
  mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', opacity: 0.65, wordBreak: 'break-all' },
  code: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '11px', opacity: 0.6, wordBreak: 'break-all' },
  hint: { margin: '4px 0 0', fontSize: '11px', opacity: 0.65 },
  input: {
    width: '100%',
    boxSizing: 'border-box',
    padding: '6px 8px',
    border: '1px solid var(--dsw-alias-border-l1)',
    borderRadius: '6px',
    background: 'var(--dsw-alias-bg-base)',
    color: 'inherit',
    font: 'inherit',
  },
  section: { display: 'grid', gap: '10px', paddingTop: '4px' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' },
  field: { display: 'grid', gap: '4px' },
  label: { fontSize: '11px', opacity: 0.75 },
  actions: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  button: {
    padding: '7px 14px',
    border: '1px solid var(--dsw-alias-border-l1)',
    borderRadius: '7px',
    background: 'var(--dsw-alias-bg-layer-1)',
    color: 'var(--dsw-alias-brand-primary)',
    cursor: 'pointer',
    font: 'inherit',
  },
  secondary: {
    padding: '7px 14px',
    border: '1px solid var(--dsw-alias-border-l1)',
    borderRadius: '7px',
    background: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
    font: 'inherit',
  },
  error: { color: 'var(--dsw-alias-label-primary)' },
  errorBox: {
    padding: '10px 12px',
    border: '1px solid var(--dsw-alias-border-l1)',
    borderRadius: '8px',
    background: 'var(--dsw-alias-bg-layer-1)',
    color: 'inherit',
  },
  pre: { whiteSpace: 'pre-wrap', fontSize: '11px', margin: '8px 0 0' },
  resultBox: {
    display: 'grid',
    gap: '8px',
    padding: '12px',
    border: '1px solid var(--dsw-alias-border-l1)',
    borderRadius: '8px',
  },
  success: { margin: 0, color: 'var(--dsw-alias-brand-primary)', fontWeight: 600 },
  muted: { margin: 0, opacity: 0.75 },
  warning: { margin: '4px 0', color: 'var(--dsw-alias-label-primary)', fontSize: '12px' },
  note: {
    margin: '4px 0 0',
    padding: '8px 10px',
    border: '1px solid var(--dsw-alias-border-l1)',
    borderLeft: '3px solid var(--dsw-alias-brand-primary)',
    borderRadius: '6px',
    background: 'var(--dsw-alias-bg-layer-1)',
    fontSize: '12px',
  },
  restart: { margin: 0, fontWeight: 600 },
};

register();
})();
