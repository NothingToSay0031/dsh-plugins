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
    const SUBAGENT_ENDPOINT = 'api/agent-control-center/subagent-defaults';
    function useSaveState(report, controller, disabled, busy) {
      const ref = React.useRef(controller); ref.current = controller;
      const collect = React.useCallback(() => ref.current.collect(), []);
      const accept = React.useCallback(value => ref.current.accept(value), []);
      React.useEffect(() => { report?.({ collect, accept, disabled, busy }); }, [report, collect, accept, disabled, busy]);
    }
    const DICTS = {
      en: {
        tab: 'Agent control center',
        pageIntro: 'Compaction and the Subagent default are managed on this page. Each section saves separately.',
        saveScope: 'Applies compaction settings to the checked presets.',
        save: 'Save',
        saving: 'Saving…',
        savedAll: 'Compaction settings saved.',
        partialSave: 'Save did not finish. Reload to check the result.',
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
        prunerNote: 'Saving disables tool-result-pruner (disabled: true) where declared and applies the compaction settings to the selected presets.',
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
        loading: 'Loading…',
        noModels: 'No models were found under any llm-pi-ai provider.',
        changed: 'Compaction settings saved.',
        unchanged: 'Settings unchanged.',
        result: 'Save result',
        target: 'Target',
        actual: 'Actual',
        appliedPresets: 'Presets',
        restart: 'Preset changes apply to new sessions.',
        loadFailed: 'Could not load the current compaction targets',
        staleSnapshot: 'Showing the last successfully loaded settings. Your current draft has not been replaced.',
        reloadTitle: 'Discard unsaved changes?',
        reloadHelp: 'A successful reload will replace your draft with the latest server settings. If loading fails, your draft will be kept.',
        cancel: 'Cancel',
        discardReload: 'Discard changes and reload',
        subagentTitle: 'Subagent default model',
        subagentSaveScope: 'The official subagent tool uses this default for children started without a model override.',
        subagentIntro: 'The default model is saved in the official DSH Subagent setting. The official setting has no reasoning-effort field, so this plugin adds the effort to the official tool-subagent configuration. The official tool still starts every child.',
        subagentModel: 'Default model',
        subagentModelHint: 'Choosing a model updates the official Subagent default model. Choosing “Same as parent agent” clears that default.',
        subagentModelInherit: 'Same as parent agent',
        subagentModelUnavailable: 'Saved route, not in the current model catalog',
        subagentEffort: 'Reasoning effort',
        subagentEffortHint: 'This plugin saves the effort and gives it to the official subagent tool. Leave it at the model default when you do not need a specific value.',
        subagentEffortDefault: 'Use model default',
        subagentEffortUnavailable: 'The saved effort is not supported by the current model; saving will clear it.',
        subagentEffortDisabled: 'Select a default model before choosing a reasoning effort.',
        subagentNoEfforts: 'This model does not advertise any reasoning efforts.',
        subagentNoModels: 'No models were found in the DSH model catalog.',
        subagentCatalogPartial: 'Some model providers could not be loaded; the list may be incomplete.',
        subagentForkNote: 'Only the standard subagent tool receives this default. subagent_fork still inherits the parent model.',
        subagentSaved: 'Subagent default saved.',
        subagentUnchanged: 'Subagent default unchanged.',
        subagentLoadFailed: 'Could not load the Subagent default',
      },
      zh: {
        tab: '代理调度台',
        pageIntro: '压缩点和 Subagent 默认模型都在本页管理，两个区域分别保存。',
        saveScope: '将压缩设置应用到勾选的预设。',
        save: '保存',
        saving: '保存中…',
        savedAll: '压缩设置已保存。',
        partialSave: '保存或刷新未完成，请重新读取确认结果。',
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
        prunerNote: '保存会关闭声明了该项的工具结果剪枝（tool-result-pruner: disabled: true），并将压缩设置应用到选中的预设。',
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
        loading: '读取中…',
        noModels: 'llm-pi-ai 的各 provider 下都没有模型清单。',
        changed: '压缩设置已保存。',
        unchanged: '设置未变更。',
        result: '保存结果',
        target: '目标',
        actual: '实际',
        appliedPresets: '已写预设',
        restart: '预设变更在新会话中生效。',
        loadFailed: '读取当前压缩点失败',
        staleSnapshot: '仍显示上次成功读取的配置；当前草稿未被替换。',
        reloadTitle: '放弃未保存的更改？',
        reloadHelp: '重新加载成功后，当前草稿将被服务器最新配置替换；加载失败会保留草稿。',
        cancel: '取消',
        discardReload: '放弃更改并重新加载',
        subagentTitle: 'Subagent 默认模型',
        subagentSaveScope: '官方 subagent 工具为未指定模型的子代理使用这个默认值。',
        subagentIntro: '默认模型保存在 DSH 官方的 Subagent 设置中。官方设置没有推理强度字段，因此本插件把强度补进官方 tool-subagent 配置。子代理仍由官方工具启动。',
        subagentModel: '默认模型',
        subagentModelHint: '选择模型会同步更新官方的 Subagent 默认模型；选择“与父 Agent 相同”会清除这个默认值。',
        subagentModelInherit: '与父 Agent 相同',
        subagentModelUnavailable: '已保存的路由，当前模型目录中没有',
        subagentEffort: '推理强度',
        subagentEffortHint: '强度由本插件保存并交给官方 subagent 工具；不需要指定时使用模型默认值。',
        subagentEffortDefault: '使用模型默认',
        subagentEffortUnavailable: '已保存的强度不被当前模型支持；保存会清除它。',
        subagentEffortDisabled: '先选择默认模型，再设置推理强度。',
        subagentNoEfforts: '该模型没有声明任何推理强度。',
        subagentNoModels: 'DSH 模型目录中没有可用模型。',
        subagentCatalogPartial: '部分模型提供方加载失败，列表可能不完整。',
        subagentForkNote: '这个默认值只应用于普通 subagent 工具；subagent_fork 仍继承父 Agent 的模型。',
        subagentSaved: 'Subagent 默认设置已保存。',
        subagentUnchanged: 'Subagent 默认设置未变更。',
        subagentLoadFailed: '读取 Subagent 默认设置失败',
      },
    };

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

    function subagentRouteKey(provider, model) {
      return JSON.stringify([provider, model]);
    }

    function subagentRoute(key) {
      if (!key) return null;
      try {
        const value = JSON.parse(key);
        if (!Array.isArray(value) || value.length !== 2
          || typeof value[0] !== 'string' || typeof value[1] !== 'string') return null;
        return { provider: value[0], model: value[1] };
      } catch {
        return null;
      }
    }

    function sameSubagentRoute(route, model) {
      return route !== null && model && route.provider === model.provider && route.model === model.model;
    }

    function subagentModel(groups, route) {
      if (!route) return undefined;
      const group = groups.find(item => item.id === route.provider);
      const model = group?.models.find(item => item.id === route.model);
      return group && model ? { group, model } : undefined;
    }

    // Transport: HTTP error details stay outside UI state.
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

      return { request };
    }
    const { request } = createTransport();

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
      const baseline = React.useRef(null);
      const [confirmReload, setConfirmReload] = React.useState(false);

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
          const usableIds = new Set(usable);
          const saved = Array.isArray(data.selectedPresets)
            ? data.selectedPresets.filter(id => usableIds.has(id))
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
      React.useEffect(() => {
        if (snapshot && !loading && baseline.current === null) baseline.current = JSON.stringify(body());
      }, [snapshot, loading, rows, global, selectedPresets]);
      const reload = () => {
        if (props.saving || loading) return;
        if (baseline.current !== null && baseline.current !== JSON.stringify(body())) setConfirmReload(true);
        else void load();
      };
      useSaveState(props.onSaveState, { collect: body, accept: async data => {
        setResult(data);
        try { await load(true); }
        catch (error) { throw Object.assign(new Error(t('savedRefreshFailed') + ': ' + error.message), { code: 'REFRESH_FAILED', partial: { compactionSaved: true, compaction: data } }); }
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

      const selectedIds = new Set(selectedPresets);
      const modelNames = new Map();
      if (result?.models?.length) {
        for (const model of snapshot?.models || []) {
          const key = subagentRouteKey(model.provider, model.model);
          if (!modelNames.has(key)) modelNames.set(key, model.name);
        }
      }
      return h('div', { style: { ...styles.page, height: 'auto', overflow: 'visible', padding: 0 } },
        h('fieldset', { disabled: !!props.saving || loading || confirmReload, style: { border: 0, padding: 0, margin: 0, minWidth: 0 } },
        h('div', { style: styles.content },
        h('header', { style: styles.actions },
          h('h2', { style: styles.title }, t('title')),
          h('button', {
            type: 'button',
            style: { ...styles.button, marginLeft: 'auto' },
            disabled: props.saveDisabled,
            onClick: props.onSave,
          }, t(props.saving ? 'saving' : 'save')),
          h('span', { style: styles.hint }, t('saveScope'))),
        props.saveOutcome && h('div', {
          role: props.saveOutcome.ok ? 'status' : 'alert',
          style: props.saveOutcome.ok ? styles.success : styles.errorBox,
        }, props.saveOutcome.ok ? t('savedAll') : h(React.Fragment, null,
          h('p', null, t('partialSave')),
          h('p', null, props.saveOutcome.error.code ? props.saveOutcome.error.code + ': ' : '', props.saveOutcome.error.message))),
        loadError && h('div', { role: 'alert', style: styles.errorBox },
          h('p', null, `${t('loadFailed')}: ${loadError.message}`),
          h('p', { style: styles.hint }, t('staleSnapshot'))),
        h('p', { style: styles.intro }, t('intro')),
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
                  checked: selectedIds.has(preset.id),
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
                rows.map((row, index) => h('tr', { key: subagentRouteKey(row.provider, row.model) },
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
                (result.models || []).map(row => h('tr', { key: subagentRouteKey(row.provider, row.model) },
                  h('td', { style: styles.td }, `${modelNames.get(subagentRouteKey(row.provider, row.model)) || row.model} · ${row.providerName || row.provider}`),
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
          h('strong', null, t('reloadTitle')),
          h('p', null, t('reloadHelp')),
          h('button', { type: 'button', disabled: !!props.saving, onClick: cancelReload }, t('cancel')),
          h('button', { type: 'button', disabled: !!props.saving, onClick: discardReload }, t('discardReload'))),
      );
    }

    // Controller for the official default model plus the plugin-supplied effort.
    function useSubagentDefaultsController(props) {
      const t = props.t || fallbackTranslate;
      const [snapshot, setSnapshot] = React.useState(null);
      const [modelKey, setModelKey] = React.useState('');
      const [effort, setEffort] = React.useState('');
      const [loading, setLoading] = React.useState(true);
      const [loadError, setLoadError] = React.useState(null);
      const [saving, setSaving] = React.useState(false);
      const [outcome, setOutcome] = React.useState(null);
      const pending = React.useRef(false);

      function accept(data) {
        setSnapshot(data);
        setModelKey(data?.model ? subagentRouteKey(data.model.provider, data.model.model) : '');
        setEffort(data?.effectiveEffort || '');
      }

      async function load() {
        setLoading(true);
        setLoadError(null);
        try {
          accept(await request('GET', undefined, SUBAGENT_ENDPOINT));
        } catch (error) {
          setLoadError(error);
        } finally {
          setLoading(false);
        }
      }

      React.useEffect(() => { void load(); }, []);

      function groups() {
        return snapshot?.catalog?.groups ?? [];
      }

      function effortsFor(key) {
        const route = subagentRoute(key);
        if (!route) return [];
        const entry = subagentModel(groups(), route);
        if (entry) return entry.model.reasoning?.efforts ?? [];
        if (sameSubagentRoute(route, snapshot?.model)) return snapshot.efforts ?? [];
        return [];
      }

      function changeModel(event) {
        const next = event.target.value;
        setModelKey(next);
        setOutcome(null);
        if (!next) {
          setEffort('');
          return;
        }
        const options = effortsFor(next);
        if (effort && !options.some(item => item.id === effort)) setEffort('');
      }

      function changeEffort(event) {
        setEffort(event.target.value);
        setOutcome(null);
      }

      async function save() {
        if (saving || pending.current || !snapshot) return;
        pending.current = true;
        setSaving(true);
        setOutcome(null);
        try {
          const route = subagentRoute(modelKey);
          const value = await request('POST', {
            ...(route
              ? { provider: route.provider, model: route.model }
              : { provider: null, model: null }),
            reasoningEffort: route ? (effort || null) : null,
          }, SUBAGENT_ENDPOINT);
          if (value?.ok !== true) throw new Error(t('partialSave'));
          accept(value);
          setOutcome({ ok: true, changed: value.changed !== false });
        } catch (error) {
          setOutcome({ ok: false, error });
        } finally {
          pending.current = false;
          setSaving(false);
        }
      }

      async function reload() {
        if (saving || loading) return;
        setOutcome(null);
        await load();
      }

      return { snapshot, modelKey, effort, loading, loadError, saving, outcome,
        changeModel, changeEffort, save, reload };
    }

    function SubagentSection(props) {
      const t = props.t || fallbackTranslate;
      const { snapshot, modelKey, effort, loading, loadError, saving, outcome,
        changeModel, changeEffort, save, reload } = useSubagentDefaultsController(props);
      const sectionStyle = {
        ...styles.page,
        height: 'auto',
        overflow: 'visible',
        padding: 0,
        paddingLeft: 0,
        paddingTop: '16px',
        borderTop: '1px solid var(--dsw-alias-border-l1)',
      };

      if (loading && !snapshot) {
        return h('div', { style: sectionStyle },
          h('div', { style: styles.content },
            h('header', { style: styles.actions },
              h('h2', { style: styles.title }, t('subagentTitle'))),
            h('p', null, t('loading'))));
      }
      if (loadError && !snapshot) {
        return h('div', { style: sectionStyle },
          h('div', { style: styles.content },
            h('header', { style: styles.actions },
              h('h2', { style: styles.title }, t('subagentTitle'))),
            h('p', { style: styles.error }, `${t('subagentLoadFailed')}: ${loadError.message}`),
            h('button', { type: 'button', style: styles.button, disabled: saving || loading, onClick: reload }, t('reload'))));
      }

      const catalog = snapshot.catalog || { groups: [], failures: [] };
      const groups = catalog.groups || [];
      const selectedRoute = subagentRoute(modelKey);
      const selectedEntry = subagentModel(groups, selectedRoute);
      const selectedEfforts = selectedRoute
        ? (selectedEntry?.model.reasoning?.efforts
          ?? (sameSubagentRoute(selectedRoute, snapshot.model) ? snapshot.efforts : []))
        : [];
      const selectedDefault = selectedRoute
        ? (selectedEntry?.model.reasoning?.defaultEffort
          ?? (sameSubagentRoute(selectedRoute, snapshot.model) ? snapshot.defaultEffort : null))
        : null;
      const currentAvailable = snapshot.model === null || subagentModel(groups, snapshot.model) !== undefined;
      const effortUnsupported = Boolean(snapshot.configuredEffort && snapshot.model && !snapshot.effectiveEffort);
      const disabled = saving || loading;
      const saveDisabled = disabled || Boolean(loadError) || !snapshot;
      const modelOptions = [
        h('option', { key: '__inherit', value: '' }, t('subagentModelInherit')),
        ...groups.map(group => h('optgroup', { key: group.id, label: group.name || group.id },
          group.models.map(model => h('option', {
            key: `${group.id}\u0000${model.id}`,
            value: subagentRouteKey(group.id, model.id),
          }, model.name || model.id)))),
      ];
      if (!currentAvailable) {
        modelOptions.push(h('optgroup', { key: '__unavailable', label: t('subagentModelUnavailable') },
          h('option', {
            value: subagentRouteKey(snapshot.model.provider, snapshot.model.model),
          }, `${snapshot.model.modelName} · ${snapshot.model.providerName} (${t('subagentModelUnavailable')})`)));
      }
      const effortOptions = [
        h('option', { key: '__default', value: '' },
          selectedDefault ? `${t('subagentEffortDefault')} (${selectedDefault})` : t('subagentEffortDefault')),
        ...selectedEfforts.map(item => h('option', {
          key: item.id,
          value: item.id,
        }, `${item.name || item.id}${item.id === selectedDefault ? ` (${t('defaultPreset')})` : ''}`)),
      ];
      const effortHint = !selectedRoute
        ? t('subagentEffortDisabled')
        : selectedEfforts.length === 0
          ? t('subagentNoEfforts')
          : t('subagentEffortHint');

      return h('div', { style: sectionStyle, 'aria-busy': saving },
        h('div', { style: styles.content },
          h('header', { style: styles.actions },
            h('h2', { style: styles.title }, t('subagentTitle')),
            h('button', {
              type: 'button',
              style: { ...styles.button, marginLeft: 'auto' },
              disabled: saveDisabled,
              onClick: save,
            }, t(saving ? 'saving' : 'save')),
            h('span', { style: styles.hint }, t('subagentSaveScope')),
          ),
          outcome && h('div', {
            role: outcome.ok ? 'status' : 'alert',
            style: outcome.ok ? styles.success : styles.errorBox,
          }, outcome.ok
            ? t(outcome.changed ? 'subagentSaved' : 'subagentUnchanged')
            : h(React.Fragment, null,
              h('p', null, t('partialSave')),
              h('p', null, outcome.error.code ? outcome.error.code + ': ' : '', outcome.error.message))),
          loadError && h('div', { role: 'alert', style: styles.errorBox },
            h('p', null, `${t('subagentLoadFailed')}: ${loadError.message}`),
            h('p', { style: styles.hint }, t('staleSnapshot'))),
          h('section', { style: styles.section },
            h('p', { style: styles.intro }, t('subagentIntro')),
            h('p', { style: styles.note }, t('subagentForkNote')),
            field(t('subagentModel'),
              h('select', {
                style: styles.input,
                value: modelKey,
                disabled,
                onChange: changeModel,
              }, modelOptions),
              h('span', { style: styles.hint }, t('subagentModelHint'))),
            field(t('subagentEffort'),
              h('select', {
                style: styles.input,
                value: effort,
                disabled: disabled || !selectedRoute || selectedEfforts.length === 0,
                onChange: changeEffort,
              }, effortOptions),
              h('span', { style: styles.hint }, effortHint)),
            effortUnsupported && h('p', { style: styles.warning }, t('subagentEffortUnavailable')),
            catalog.failures.length > 0 && h('p', { style: styles.warning }, t('subagentCatalogPartial')),
            groups.length === 0 && snapshot.model === null && h('p', { style: styles.hint }, t('subagentNoModels')),
            h('div', { style: styles.actions },
              h('button', {
                type: 'button',
                style: styles.secondary,
                disabled,
                onClick: reload,
              }, t('reload'))),
          ),
        ));
    }

    // Save coordinator for the single compaction editor.
    function useSaveCoordinator(props) {
      const t = props.t || fallbackTranslate;
      const [saveState, setSaveState] = React.useState(null);
      const [saving, setSaving] = React.useState(false);
      const [outcome, setOutcome] = React.useState(null);
      const pending = React.useRef(false);
      const onDraftChange = React.useCallback(() => setOutcome(current => current?.ok ? null : current), []);
      const reportCompaction = React.useCallback(value => setSaveState(value), []);
      const disabled = saving || !saveState || saveState.disabled;
      const save = async () => {
        if (disabled || pending.current) return;
        pending.current = true; setSaving(true); setOutcome(null);
        try {
          const value = await request('POST', saveState.collect(), 'api/agent-control-center/compaction');
          if (value?.ok !== true) throw new Error(t('partialSave'));
          await saveState.accept(value);
          setOutcome({ ok: true });
        } catch (error) {
          setOutcome({ ok: false, error });
        } finally { pending.current = false; setSaving(false); }
      };
      return { saving, outcome, disabled, save, reportCompaction, onDraftChange };
    }

    function Page(props) {
      const t = props.t || fallbackTranslate;
      const { saving, outcome, disabled, save, reportCompaction, onDraftChange } = useSaveCoordinator(props);
      return h('div', { style: { ...styles.page, height: '100%' }, 'aria-busy': saving },
        h('div', { style: styles.content },
          h('header', { style: styles.actions },
            h('h1', { style: styles.title }, t('tab'))),
          h('p', { style: styles.intro }, t('pageIntro')),
          h(CompactionPage, {
            ...props,
            saving,
            saveDisabled: disabled,
            saveOutcome: outcome,
            onSave: save,
            onSaveState: reportCompaction,
            onDraftChange,
          }),
          h(SubagentSection, props)));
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
            h('path', { key: 'sliders', d: 'M2 4h2.5M7.5 4H14M2 8h6.5M11.5 8H14M2 12h2.5M7.5 12H14' }),
            h('circle', { key: 'a', cx: 6, cy: 4, r: 1.5 }),
            h('circle', { key: 'b', cx: 10, cy: 8, r: 1.5 }),
            h('circle', { key: 'c', cx: 6, cy: 12, r: 1.5 })),
          h('span', { className: 'acc-sidebar-menu-label' }, t('tab'))));
    }

    // Host integration: effect-owned locales and two slot registrations.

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
