window.__ModuleLoader__.load({
  id: '@local/dsh-session-collab',
  factory(require) {
    const React = require('react');
    const { MenuItemButton } = require('@deepseek-ai/dsh-client-ui-primitives');
    const h = React.createElement;
    const { useState, useEffect, useRef, useCallback } = React;
    const NS = 'local.session-collab';

    const zh = {
      panel: '自主协作',
      title: '候选模型设置',
      subtitle: '按能力从低到高排列候选模型，设置允许的思考强度、默认强度和默认候选模型。',
      refresh: '刷新',
      refreshing: '刷新中…',
      loading: '正在加载…',
      loadFailed: '加载失败',
      invalidSnapshot: 'Host 返回的快照不符合 v3 契约，请确认 Host 与 Client 版本一致。',
      invalidSettings: 'Host 返回的模型设置无效，未保存设置已保留。',
      unknownError: '请求失败，请重试。',
      candidates: '候选模型',
      candidatesHelp: '从上到下：能力由低到高，对应能力档位 1..N。选择一个默认候选模型。',
      dragHelp: '拖动模型调整顺序或加入、移出候选区；也可使用上移、下移、移除和添加按钮。',
      catalog: '其他模型',
      catalogHelp: '添加模型后可设置允许的思考强度和默认强度。',
      noCandidates: '尚无候选模型，请从下方添加。',
      noCatalog: '没有其他模型。',
      noModels: 'Host 尚未提供模型名单。刷新后重试；此处不会配置提供方。',
      dropAtEnd: '拖到这里，放在候选列表末尾',
      dropToRemove: '拖到这里移出候选列表',
      moveUp: '上移',
      moveDown: '下移',
      remove: '移除',
      add: '添加',
      draggableModel: '可拖动的模型',
      position: '能力',
      unavailable: '当前不可用',
      unavailableHelp: '不可用模型仅保留显示，不能添加或设为默认，也不能用于协作。请检查提供方或移除该候选模型。',
      allowedEfforts: '允许的思考强度',
      defaultEffort: '默认强度',
      defaultCandidate: '默认候选模型',
      noEffort: '无思考强度设置',
      effortHelp: '默认强度只能从已勾选的强度中选择。',
      setupHint: '请添加候选模型并选择默认候选模型后再保存。',
      autoSaveReady: '调整后自动保存',
      saving: '保存中…',
      saved: '设置已保存',
      saveFailed: '保存失败',
      retrySave: '重试保存当前设置',
      reconciling: '正在读取最新版本并重试…',
      preserved: '未保存设置已保留。重试会先读取最新版本，再保存当前设置。',
      REVISION_CONFLICT: '设置已被其他页面修改，请重试保存当前设置。',
      EFFORT_REQUIRED: '每个支持思考强度的候选模型至少需要勾选一档。',
      EFFORT_UNAVAILABLE: '所选思考强度不受支持，请刷新并调整。',
      EFFORT_CHANGED: '提供方返回了不同的思考强度，请检查后重试。',
      MODEL_UNAVAILABLE: '模型当前不可用，请检查提供方或移除该模型。',
      MODEL_CHANGED: '提供方返回了不同的模型，请检查后重试。',
      DUPLICATE_MODEL: '候选模型不能重复。',
      DEFAULT_NOT_CANDIDATE: '默认模型必须在候选列表中。',
      SETUP_REQUIRED: '请添加候选模型并选择默认候选模型。',
      archiveBlank: '归档空白会话',
      archiveBlankConfirm: '再次点击确认归档',
      archiveBlankDone: '已归档空白会话：',
      archiveBlankFailed: '失败：',
    };

    const en = {
      panel: 'Autonomous Collaboration',
      title: 'Candidate model settings',
      subtitle: 'Order candidate models by capability, lowest to highest; set allowed efforts, a default effort and a default candidate.',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      loading: 'Loading…',
      loadFailed: 'Loading failed',
      invalidSnapshot: 'The Host snapshot does not match the v3 contract. Check Host and Client versions.',
      invalidSettings: 'The Host returned invalid model settings. Your unsaved settings are preserved.',
      unknownError: 'The request failed. Please retry.',
      candidates: 'Candidate models',
      candidatesHelp: 'Top to bottom: lowest to highest capability, numbered 1..N. Choose one default candidate.',
      dragHelp: 'Drag to reorder, add or remove candidates, or use Move up, Move down, Remove and Add.',
      catalog: 'Other models',
      catalogHelp: 'Add a model to set its allowed efforts and default effort.',
      noCandidates: 'No candidates yet. Add a model from below.',
      noCatalog: 'No other models.',
      noModels: 'The Host has not provided any models. Refresh to retry; this page does not configure providers.',
      dropAtEnd: 'Drop here to append to the candidate list',
      dropToRemove: 'Drop here to remove from the candidate list',
      moveUp: 'Move up',
      moveDown: 'Move down',
      remove: 'Remove',
      add: 'Add',
      draggableModel: 'Draggable model',
      position: 'Capability',
      unavailable: 'Currently unavailable',
      unavailableHelp: 'Unavailable models stay visible but cannot be added, chosen as default or used. Check the provider or remove the candidate.',
      allowedEfforts: 'Allowed reasoning efforts',
      defaultEffort: 'Default effort',
      defaultCandidate: 'Default candidate',
      noEffort: 'No reasoning effort',
      effortHelp: 'The default effort must be one of the checked efforts.',
      setupHint: 'Add candidates and choose a default candidate before saving.',
      autoSaveReady: 'Changes save automatically',
      saving: 'Saving…',
      saved: 'Settings saved',
      saveFailed: 'Saving failed',
      retrySave: 'Retry saving current settings',
      reconciling: 'Reading the latest version and retrying…',
      preserved: 'Your unsaved settings are preserved. Retry reads the latest revision, then saves your current settings.',
      REVISION_CONFLICT: 'Another page changed the settings. Retry to save your current settings.',
      EFFORT_REQUIRED: 'Select at least one effort for each candidate that supports reasoning efforts.',
      EFFORT_UNAVAILABLE: 'A selected effort is unsupported. Refresh and adjust it.',
      EFFORT_CHANGED: 'The provider returned a different effort. Check it and retry.',
      MODEL_UNAVAILABLE: 'A model is unavailable. Check its provider or remove it.',
      MODEL_CHANGED: 'The provider returned a different model. Check it and retry.',
      DUPLICATE_MODEL: 'Candidates must not contain duplicate models.',
      DEFAULT_NOT_CANDIDATE: 'The default model must be a candidate.',
      SETUP_REQUIRED: 'Add candidates and choose a default candidate.',
      archiveBlank: 'Archive blank Sessions',
      archiveBlankConfirm: 'Click again to archive',
      archiveBlankDone: 'Archived blank Sessions: ',
      archiveBlankFailed: 'Failed: ',
    };

    const css = `
      .sc-page {
        height: 100%; min-height: 0; overflow: auto; box-sizing: border-box;
        padding: 28px 36px; background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary); font-size: 14px;
      }
      .sc-page * { box-sizing: border-box; }
      .sc-content { max-width: 1080px; margin: 0 auto; }
      .sc-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; margin-bottom: 22px; }
      .sc-header-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
      .sc-header h1 { margin: 0 0 6px; font-size: 23px; line-height: 1.4; font-weight: 650; }
      .sc-muted { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.7; overflow-wrap: anywhere; }
      .sc-button {
        border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 8px 12px;
        background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
        font: inherit; cursor: pointer; line-height: 1.4;
      }
      .sc-button:hover:not(:disabled) { border-color: var(--dsw-alias-brand-primary); }
      .sc-button:focus-visible, .sc-model-row:focus-visible, .sc-choice input:focus-visible, .sc-select:focus-visible {
        outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 3px;
      }
      .sc-button:disabled { opacity: .45; cursor: not-allowed; }
      .sc-small-button { padding: 6px 9px; font-size: 12px; }
      .sc-savebar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; min-height: 32px; }
      .sc-save-status { font-size: 12px; line-height: 1.7; }
      .sc-save-status[data-state=saving], .sc-save-status[data-state=saved] { color: var(--dsw-alias-brand-primary); }
      .sc-alert { border: 1px solid var(--dsw-alias-brand-primary); border-radius: 10px; padding: 13px 15px; margin-bottom: 16px; line-height: 1.7; overflow-wrap: anywhere; }
      .sc-alert-title { font-weight: 600; }
      .sc-alert .sc-button { margin-top: 10px; }
      .sc-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; padding: 18px; margin-bottom: 18px; background: var(--dsw-alias-bg-layer-1); }
      .sc-card-header { margin-bottom: 14px; }
      .sc-card h2 { margin: 0 0 6px; font-size: 16px; line-height: 1.5; }
      .sc-count { margin-left: 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 400; }
      .sc-instructions { margin: 0 0 16px; }
      .sc-model-list { list-style: none; padding: 0; margin: 0; }
      .sc-model-row { display: flex; align-items: center; gap: 12px; padding: 15px 0; border-top: 1px solid var(--dsw-alias-border-l1); min-width: 0; cursor: grab; }
      .sc-model-row:active { cursor: grabbing; }
      .sc-model-row[data-dragging=true] { opacity: .55; }
      .sc-model-row[data-drop-before=true] { box-shadow: inset 0 2px 0 var(--dsw-alias-brand-primary); }
      .sc-position { min-width: 26px; text-align: center; font-size: 16px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
      .sc-grip { color: var(--dsw-alias-label-secondary); letter-spacing: -2px; flex-shrink: 0; user-select: none; }
      .sc-model-details { min-width: 0; flex: 1; }
      .sc-model-name { font-size: 14px; font-weight: 600; line-height: 1.6; overflow-wrap: anywhere; }
      .sc-badges, .sc-controls { display: flex; gap: 7px; align-items: center; flex-wrap: wrap; }
      .sc-badges { margin-top: 6px; }
      .sc-badge { display: inline-block; border: 1px solid var(--dsw-alias-border-l1); border-radius: 5px; padding: 2px 7px; font-size: 11px; line-height: 1.6; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
      .sc-badge-warning { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-label-primary); }
      .sc-efforts { margin-top: 10px; cursor: default; }
      .sc-choice { display: inline-flex; align-items: center; gap: 6px; margin: 3px 10px 3px 0; font-size: 12px; }
      .sc-choice input { accent-color: var(--dsw-alias-brand-primary); }
      .sc-effort-options { display: flex; flex-wrap: wrap; }
      .sc-select { font: inherit; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-radius: 5px; padding: 4px; }
      .sc-controls { flex-shrink: 0; justify-content: flex-end; }
      .sc-drop-zone { margin-top: 10px; border: 1px dashed var(--dsw-alias-border-l1); border-radius: 8px; padding: 12px; text-align: center; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.7; }
      .sc-drop-zone[data-drop-target=true] { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
      .sc-empty { padding: 22px 12px; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.8; }
      @media (max-width: 760px) {
        .sc-page { padding: 20px 16px; }
        .sc-header { gap: 12px; }
        .sc-header h1 { font-size: 20px; }
        .sc-card { padding: 14px; }
        .sc-model-row { flex-wrap: wrap; gap: 10px; }
        .sc-model-details { flex-basis: calc(100% - 65px); }
        .sc-controls { width: 100%; justify-content: flex-start; padding-left: 36px; }
      }
    `;

    const routeKey = route => JSON.stringify([route.provider, route.model]);
    const routeOnly = route => ({ provider: route.provider, model: route.model });
    const isRoute = route => route && typeof route.provider === 'string' && route.provider.length > 0
      && typeof route.model === 'string' && route.model.length > 0;

    const isEfforts = value => Array.isArray(value)
      && value.every(item => typeof item === 'string' && item.length > 0)
      && new Set(value).size === value.length;
    const candidateOnly = candidate => ({
      ...routeOnly(candidate), allowedEfforts: candidate.allowedEfforts.slice(),
      ...(candidate.reasoningEffort ? { reasoningEffort: candidate.reasoningEffort } : {}),
    });
    const settingsOnly = value => ({
      default: value.default ? routeOnly(value.default) : null,
      candidates: value.candidates.map(candidateOnly), revision: value.revision,
    });

    function parseSnapshot(value) {
      if (!value || value.version !== 3 || !Number.isSafeInteger(value.revision) || value.revision < 0
        || !Array.isArray(value.candidates) || !Array.isArray(value.catalog)
        || (value.default !== null && !isRoute(value.default))) return null;
      for (const [rows, candidate] of [[value.candidates, true], [value.catalog, false]]) {
        const seen = new Set();
        for (const row of rows) {
          if (!isRoute(row) || seen.has(routeKey(row)) || typeof row.available !== 'boolean') return null;
          seen.add(routeKey(row));
          if (candidate) {
            if ((row.available || row.allowedEfforts !== undefined) && !isEfforts(row.allowedEfforts)) return null;
            if (row.reasoningEffort !== undefined && (typeof row.reasoningEffort !== 'string'
              || (row.available && !row.allowedEfforts.includes(row.reasoningEffort)))) return null;
            if (row.available && (!isEfforts(row.supportedEfforts)
              || row.allowedEfforts.some(effort => !row.supportedEfforts.includes(effort))
              || (row.supportedEfforts.length > 0 && (!row.allowedEfforts.length || !row.reasoningEffort))
              || (!row.supportedEfforts.length && row.reasoningEffort !== undefined))) return null;
          } else if (row.available && !isEfforts(row.efforts)) return null;
        }
      }
      if (value.default && !value.candidates.some(row => routeKey(row) === routeKey(value.default))) return null;
      return { ...value, candidates: value.candidates.map(row => row.available ? row
        : { ...row, allowedEfforts: (row.allowedEfforts || []).slice() }) };
    }

    function settingsEquals(left, right) {
      return (left.default ? routeKey(left.default) : null) === (right.default ? routeKey(right.default) : null)
        && left.candidates.length === right.candidates.length
        && left.candidates.every((row, index) => {
          const other = right.candidates[index];
          return routeKey(row) === routeKey(other) && row.reasoningEffort === other.reasoningEffort
            && row.allowedEfforts.length === other.allowedEfforts.length
            && row.allowedEfforts.every(effort => other.allowedEfforts.includes(effort));
        });
    }

    function highestEffort(model, efforts) {
      if (efforts.includes(model.highestEffort)) return model.highestEffort;
      return ['max', 'xhigh', 'high', 'medium', 'low', 'minimal'].find(effort => efforts.includes(effort))
        || efforts[efforts.length - 1];
    }

    function newCandidate(model) {
      const allowedEfforts = (model.efforts || []).slice();
      const reasoningEffort = highestEffort(model, allowedEfforts);
      return { ...routeOnly(model), allowedEfforts, ...(reasoningEffort ? { reasoningEffort } : {}) };
    }

    // Catalog updates are read-only; only an explicit add creates candidate settings.
    function includeCatalog(settings, catalog) {
      const seen = new Set(settings.candidates.map(routeKey));
      return { ...settings, catalog: catalog.filter(model => !seen.has(routeKey(model))) };
    }

    // Remove and insert as one operation. Drag start never removes an item.
    function transferRoute(settings, catalog, key, zone, beforeKey = null) {
      if (zone !== 'candidates' && zone !== 'catalog') return settings;
      const oldIndex = settings.candidates.findIndex(item => routeKey(item) === key);
      const model = catalog.find(item => routeKey(item) === key);
      if (beforeKey === key || (oldIndex < 0 && (!model || !model.available || zone !== 'candidates'))
        || (zone === 'candidates' && beforeKey !== null
          && !settings.candidates.some(item => routeKey(item) === beforeKey))) return settings;
      const candidates = settings.candidates.filter(item => routeKey(item) !== key);
      let defaultCandidate = settings.default;
      if (zone === 'candidates') {
        const row = oldIndex < 0 ? newCandidate(model) : settings.candidates[oldIndex];
        const index = beforeKey === null ? candidates.length : candidates.findIndex(item => routeKey(item) === beforeKey);
        candidates.splice(index, 0, row);
        if (!defaultCandidate) defaultCandidate = routeOnly(row);
      } else if (defaultCandidate && routeKey(defaultCandidate) === key) {
        const nearest = candidates[Math.min(oldIndex, candidates.length - 1)];
        defaultCandidate = nearest ? routeOnly(nearest) : null;
      }
      const next = { ...settings, candidates, default: defaultCandidate };
      return settingsEquals(settings, next) ? settings : next;
    }

    function editEffort(candidate, effort, checked) {
      const allowedEfforts = checked ? [...candidate.allowedEfforts, effort]
        : candidate.allowedEfforts.filter(item => item !== effort);
      if (!allowedEfforts.length) return candidate;
      return { ...candidate, allowedEfforts,
        reasoningEffort: allowedEfforts.includes(candidate.reasoningEffort)
          ? candidate.reasoningEffort : highestEffort({}, allowedEfforts) };
    }

    const canSave = settings => settings && settings.candidates.length > 0 && settings.default
      && settings.candidates.some(row => routeKey(row) === routeKey(settings.default));

    function Icon({ size = 20 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6, 'aria-hidden': true,
      }, h('path', { d: 'M3 4h13v9H9l-4 4v-4H3z' }),
      h('path', { d: 'M18 9h3v10h-3v3l-4-3H9v-3' }));
    }

    function modelInfo(route, models) {
      return models.find(model => routeKey(model) === routeKey(route)) || {
        ...route, name: route.model, providerName: route.provider, available: false,
      };
    }

    function RankingArea({ zone, routes, models, defaultCandidate, dragging, dropTarget, onStart, onEnd, onOver, onDrop, onMove, onEdit, onDefault, t }) {
      const active = zone === 'candidates';
      return h('section', {
        className: 'sc-card', 'aria-labelledby': `sc-${zone}-title`,
        onDragOver: event => onOver(event, zone, null),
        onDrop: event => onDrop(event, zone, null),
      },
      h('header', { className: 'sc-card-header' },
        h('h2', { id: `sc-${zone}-title` }, t(active ? 'candidates' : 'catalog'),
          h('span', { className: 'sc-count' }, routes.length)),
        h('div', { className: 'sc-muted' }, t(active ? 'candidatesHelp' : 'catalogHelp'))),
      h('ol', { className: 'sc-model-list', 'aria-label': t(active ? 'candidates' : 'catalog') },
        ...routes.map((route, index) => {
          const key = routeKey(route);
          const model = modelInfo(route, models);
          const name = model.name || route.model;
          const supportedEfforts = model.supportedEfforts || model.efforts || [];
          const button = (action, onClick, disabled = false) => h('button', {
            key: action, type: 'button', className: 'sc-button sc-small-button',
            disabled, draggable: false, onClick,
            'aria-label': `${t(action)} · ${name}`,
          }, t(action));
          const rowTarget = event => {
            const rect = event.currentTarget.getBoundingClientRect();
            return event.clientY < rect.top + rect.height / 2
              ? key : (routes[index + 1] ? routeKey(routes[index + 1]) : null);
          };
          return h('li', {
            key, className: 'sc-model-row', draggable: true, tabIndex: 0,
            'aria-roledescription': t('draggableModel'), 'aria-describedby': 'sc-drag-help',
            'data-dragging': dragging === key,
            'data-drop-before': !!dropTarget && dropTarget.zone === zone && dropTarget.beforeKey === key,
            onDragStart: event => onStart(event, key), onDragEnd: onEnd,
            onDragOver: event => onOver(event, zone, rowTarget(event)),
            onDrop: event => onDrop(event, zone, rowTarget(event)),
          },
          h('span', { className: 'sc-grip', 'aria-hidden': true }, '⋮⋮'),
          active && h('span', { className: 'sc-position', 'aria-label': `${t('position')} ${index + 1}` }, index + 1),
          h('div', { className: 'sc-model-details' },
            h('div', { className: 'sc-model-name' }, name),
            h('div', { className: 'sc-muted' }, model.providerName || route.provider),
            h('div', { className: 'sc-badges' },
              !model.available && h('span', { className: 'sc-badge sc-badge-warning' }, t('unavailable'))),
            active && h('div', { className: 'sc-efforts' },
              h('label', { className: 'sc-choice' },
                h('input', { type: 'radio', name: 'sc-default-candidate',
                  checked: !!defaultCandidate && routeKey(defaultCandidate) === key,
                  disabled: !model.available, 'aria-label': `${t('defaultCandidate')} · ${name}`,
                  onChange: () => onDefault(route) }), t('defaultCandidate')),
              model.available && supportedEfforts.length
                ? h(React.Fragment, null,
                  h('div', { className: 'sc-muted' }, t('allowedEfforts')),
                  h('div', { className: 'sc-effort-options', role: 'group', 'aria-label': `${t('allowedEfforts')} · ${name}` },
                    ...supportedEfforts.map(effort => h('label', { key: effort, className: 'sc-choice' },
                      h('input', { type: 'checkbox', checked: route.allowedEfforts.includes(effort),
                        disabled: route.allowedEfforts.length === 1 && route.allowedEfforts.includes(effort),
                        title: route.allowedEfforts.length === 1 ? t('EFFORT_REQUIRED') : undefined,
                        'aria-label': `${t('allowedEfforts')} · ${name} · ${effort}`,
                        onChange: event => onEdit(key, editEffort(route, effort, event.target.checked)) }), effort))),
                  h('label', { className: 'sc-choice' }, t('defaultEffort'),
                    h('select', { className: 'sc-select', value: route.reasoningEffort,
                      'aria-label': `${t('defaultEffort')} · ${name}`,
                      onChange: event => onEdit(key, { ...route, reasoningEffort: event.target.value }) },
                    ...route.allowedEfforts.map(effort => h('option', { key: effort, value: effort }, effort)))))
                : h('div', { className: 'sc-muted' }, t(model.available ? 'noEffort' : 'unavailable')))),
          h('div', { className: 'sc-controls' }, ...(active ? [
            button('moveUp', () => onMove(key, zone, index > 0 ? routeKey(routes[index - 1]) : null), index === 0),
            button('moveDown', () => onMove(key, zone, routes[index + 2] ? routeKey(routes[index + 2]) : null), index === routes.length - 1),
            button('remove', () => onMove(key, 'catalog', null)),
          ] : [button('add', () => onMove(key, 'candidates', null), !model.available)])));
        })),
      !routes.length && h('div', { className: 'sc-empty' }, t(active ? 'noCandidates' : 'noCatalog')),
      h('div', {
        className: 'sc-drop-zone',
        'data-drop-target': !!dropTarget && dropTarget.zone === zone && dropTarget.beforeKey === null,
        onDragOver: event => onOver(event, zone, null),
        onDrop: event => onDrop(event, zone, null),
      }, t(active ? 'dropAtEnd' : 'dropToRemove')));
    }

    function Page({ api, t }) {
      const [snapshot, setSnapshot] = useState(null);
      const [draft, setDraft] = useState(null);
      const [loading, setLoading] = useState(false);
      const [loadError, setLoadError] = useState('');
      const [saveState, setSaveState] = useState('idle');
      const [saveError, setSaveError] = useState('');
      const [dirty, setDirty] = useState(false);
      const [dragging, setDragging] = useState(null);
      const [dropTarget, setDropTarget] = useState(null);
      // Blank Sessions never appear in the official sidebar, so this page is the only place the
      // user can archive the empty rows that pile up from abandoned opens.
      const [blankAction, setBlankAction] = useState({ confirm: false, state: 'idle', text: '' });
      const archiveBlank = async () => {
        if (!blankAction.confirm) {
          setBlankAction({ confirm: true, state: 'idle', text: '' });
          return;
        }
        setBlankAction({ confirm: false, state: 'running', text: '' });
        try {
          const value = await api('archive-blank', {});
          const archived = (value && value.archived) || 0;
          const failed = Array.isArray(value && value.failed) ? value.failed.length : 0;
          setBlankAction({ confirm: false, state: 'done', text: `${t('archiveBlankDone')}${archived}${failed ? ` · ${t('archiveBlankFailed')}${failed}` : ''}` });
        } catch (error) {
          setBlankAction({ confirm: false, state: 'error', text: (error && error.message) || t('unknownError') });
        }
      };
      const tRef = useRef(t);
      tRef.current = t;
      const alive = useRef(false);
      const lifetime = useRef(0);
      const snapshotRef = useRef(null);
      const draftRef = useRef(null);
      const revisionRef = useRef(null);
      const editVersion = useRef(0);
      const dirtyRef = useRef(false);
      const savingRef = useRef(false);
      const blockedRef = useRef(false);
      const reconcilingRef = useRef(false);
      const loadSequence = useRef(0);
      const dragRef = useRef(null);
      const pumpRef = useRef(null);

      const errorCodes = ['REVISION_CONFLICT', 'EFFORT_REQUIRED', 'EFFORT_UNAVAILABLE', 'EFFORT_CHANGED',
        'MODEL_UNAVAILABLE', 'MODEL_CHANGED', 'DUPLICATE_MODEL', 'DEFAULT_NOT_CANDIDATE', 'SETUP_REQUIRED'];
      const errorMessage = error => error && errorCodes.includes(error.code)
        ? `${error.code}: ${tRef.current(error.code)}${error.message ? ` · ${error.message}` : ''}`
        : error && typeof error.message === 'string' ? error.message : tRef.current('unknownError');

      const decodeSnapshot = value => {
        const decoded = parseSnapshot(value);
        if (!decoded) throw new Error(tRef.current('invalidSnapshot'));
        return decoded;
      };

      // One writer at a time; edits during an in-flight request are coalesced into its successor.
      const pump = useCallback(async () => {
        if (!alive.current || savingRef.current || reconcilingRef.current || blockedRef.current || !dirtyRef.current || !canSave(draftRef.current)) return;
        const owner = lifetime.current;
        savingRef.current = true;
        setSaveState('saving');
        try {
          while (alive.current && lifetime.current === owner && dirtyRef.current && !blockedRef.current && canSave(draftRef.current)) {
            const version = editVersion.current;
            const submitted = draftRef.current;
            const result = await api('models', {
              revision: revisionRef.current,
              default: routeOnly(submitted.default),
              candidates: submitted.candidates.map(candidateOnly),
            });
            if (!alive.current || lifetime.current !== owner) return;
            const savedSnapshot = decodeSnapshot(result);
            const saved = settingsOnly(savedSnapshot);
            if (!saved || saved.revision <= revisionRef.current) {
              throw new Error(tRef.current('invalidSettings'));
            }
            revisionRef.current = saved.revision;
            if (snapshotRef.current) {
              snapshotRef.current = savedSnapshot;
              setSnapshot(snapshotRef.current);
            }
            if (editVersion.current === version) {
              draftRef.current = saved;
              setDraft(saved);
              dirtyRef.current = false;
              setDirty(false);
            }
            // Otherwise keep the newer local draft intact and save it using this acknowledgement's revision.
          }
          if (alive.current && lifetime.current === owner) {
            setSaveError('');
            setSaveState('saved');
          }
        } catch (error) {
          if (!alive.current || lifetime.current !== owner) return;
          blockedRef.current = true;
          setSaveError(errorMessage(error));
          setSaveState('error');
        } finally {
          if (lifetime.current === owner) savingRef.current = false;
        }
      }, [api]);
      pumpRef.current = pump;

      const load = useCallback(async (reconcile = false) => {
        if (!alive.current || (reconcile && (savingRef.current || reconcilingRef.current))) return;
        const owner = lifetime.current;
        const sequence = ++loadSequence.current;
        const startedAtVersion = editVersion.current;
        if (reconcile) {
          reconcilingRef.current = true;
          setSaveState('reconciling');
        }
        setLoading(true);
        setLoadError('');
        let shouldSave = false;
        try {
          const next = decodeSnapshot(await api('snapshot', {}));
          if (!alive.current || lifetime.current !== owner || sequence !== loadSequence.current) return;
          snapshotRef.current = next;
          setSnapshot(next);
          if (reconcile) {
            // A failed call may already have committed. Read its revision without replacing local intent.
            revisionRef.current = next.revision;
            blockedRef.current = false;
            setSaveError('');
            if (draftRef.current && settingsEquals(draftRef.current, next)) {
              draftRef.current = { ...draftRef.current, revision: next.revision };
              setDraft(draftRef.current);
              dirtyRef.current = false;
              setDirty(false);
              setSaveState('saved');
            } else {
              shouldSave = dirtyRef.current;
            }
          } else if (!draftRef.current || (!dirtyRef.current && !savingRef.current
            && startedAtVersion === editVersion.current
            && next.revision >= revisionRef.current)) {
            revisionRef.current = next.revision;
            draftRef.current = settingsOnly(next);
            setDraft(draftRef.current);
          }
          // Normal refreshes update model metadata, never in-flight or unsaved settings.
        } catch (error) {
          if (!alive.current || lifetime.current !== owner || sequence !== loadSequence.current) return;
          setLoadError(errorMessage(error));
          if (reconcile) {
            blockedRef.current = true;
            setSaveState('error');
          }
        } finally {
          if (lifetime.current === owner && sequence === loadSequence.current) {
            reconcilingRef.current = false;
            if (alive.current) setLoading(false);
            if (shouldSave && alive.current) void pumpRef.current();
          }
        }
      }, [api]);

      useEffect(() => {
        alive.current = true;
        lifetime.current += 1;
        void load();
        return () => {
          alive.current = false;
          lifetime.current += 1;
          loadSequence.current += 1;
          dragRef.current = null;
        };
      }, [load]);

      const commit = next => {
        if (!next || next === draftRef.current) return;
        draftRef.current = next;
        editVersion.current += 1;
        dirtyRef.current = true;
        setDraft(next);
        setDirty(true);
        if (!blockedRef.current && !reconcilingRef.current) setSaveState(canSave(next) ? 'saving' : 'idle');
      };
      const move = (key, zone, beforeKey = null) => {
        if (!draftRef.current || !snapshotRef.current) return;
        commit(transferRoute(draftRef.current, snapshotRef.current.catalog, key, zone, beforeKey));
      };
      const edit = (key, candidate) => {
        if (!draftRef.current || draftRef.current.candidates.find(row => routeKey(row) === key) === candidate) return;
        commit({ ...draftRef.current,
          candidates: draftRef.current.candidates.map(row => routeKey(row) === key ? candidate : row) });
      };
      const chooseDefault = route => commit({ ...draftRef.current, default: routeOnly(route) });

      // Debounce user edits; loading and normal refresh never schedule a write.
      useEffect(() => {
        if (!dirty || !canSave(draft) || blockedRef.current || reconcilingRef.current) return;
        const timer = setTimeout(() => { void pumpRef.current(); }, 350);
        return () => clearTimeout(timer);
      }, [draft, dirty]);

      const endDrag = () => {
        dragRef.current = null;
        setDragging(null);
        setDropTarget(null);
      };
      const startDrag = (event, key) => {
        // Buttons remain ordinary keyboard and pointer controls, not drag handles.
        if (event.target && event.target.closest && event.target.closest('button, input, select, label')) {
          event.preventDefault();
          return;
        }
        if (!event.dataTransfer) return;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('application/x-dsh-session-collab-model', key);
        dragRef.current = key;
        setDragging(key);
      };
      const over = (event, zone, beforeKey) => {
        if (!dragRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        setDropTarget(old => old && old.zone === zone && old.beforeKey === beforeKey
          ? old : { zone, beforeKey });
      };
      const drop = (event, zone, beforeKey) => {
        if (!dragRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        const key = dragRef.current;
        endDrag();
        move(key, zone, beforeKey);
      };
      const visible = draft && snapshot ? includeCatalog(draft, snapshot.catalog) : null;
      const unavailable = visible && [...visible.candidates, ...visible.catalog]
        .some(route => !modelInfo(route, [...snapshot.candidates, ...snapshot.catalog]).available);
      const statusKey = {
        idle: 'autoSaveReady', saving: 'saving', saved: 'saved', error: 'saveFailed', reconciling: 'reconciling',
      }[saveState];

      return h('div', { className: 'sc-page' }, h('style', null, css),
        h('div', { className: 'sc-content' },
          h('header', { className: 'sc-header' },
            h('div', null, h('h1', null, t('title')), h('div', { className: 'sc-muted' }, t('subtitle'))),
            h('div', { className: 'sc-header-actions' },
              blankAction.text && h('div', {
                className: blankAction.state === 'error' ? 'sc-save-status' : 'sc-muted',
                role: 'status', 'aria-live': 'polite',
              }, blankAction.text),
              h('button', {
                type: 'button', className: 'sc-button sc-small-button',
                disabled: loading || blankAction.state === 'running',
                onClick: () => { void archiveBlank(); },
              }, t(blankAction.confirm ? 'archiveBlankConfirm' : 'archiveBlank')),
              h('button', {
                type: 'button', className: 'sc-button', disabled: loading,
                onClick: () => { void load(); },
              }, t(loading ? 'refreshing' : 'refresh')))),
          loadError && h('div', { className: 'sc-alert', role: 'alert' },
            h('div', { className: 'sc-alert-title' }, t('loadFailed')),
            h('div', null, loadError)),
          saveState === 'error' && h('div', { className: 'sc-alert', role: 'alert' },
            h('div', { className: 'sc-alert-title' }, t('saveFailed')),
            saveError && h('div', null, saveError),
            h('div', { className: 'sc-muted' }, t('preserved')),
            h('button', {
              type: 'button', className: 'sc-button', disabled: loading || !dirty,
              onClick: () => { void load(true); },
            }, t('retrySave'))),
          !snapshot ? h('div', { className: 'sc-empty', role: 'status' }, t(loadError ? 'loadFailed' : 'loading'))
            : h(React.Fragment, null,
              h('div', { className: 'sc-savebar' },
                h('div', {
                  className: canSave(draft) ? 'sc-save-status' : 'sc-save-status sc-muted',
                  role: 'status', 'aria-live': 'polite', 'aria-atomic': true,
                  'data-state': saveState,
                }, t(!canSave(draft) ? 'setupHint' : statusKey)),
                h('div', { className: 'sc-muted' }, t('effortHelp'))),
              visible && h(React.Fragment, null,
                h('p', { id: 'sc-drag-help', className: 'sc-instructions sc-muted' }, t('dragHelp')),
                !visible.candidates.length && !visible.catalog.length
                  && h('div', { className: 'sc-empty' }, t('noModels')),
                ...['candidates', 'catalog'].map(zone => h(RankingArea, {
                  key: zone, zone, routes: visible[zone], models: [...snapshot.candidates, ...snapshot.catalog], defaultCandidate: draft.default, dragging, dropTarget,
                  onStart: startDrag, onEnd: endDrag, onOver: over, onDrop: drop, onMove: move, onEdit: edit, onDefault: chooseDefault, t,
                })),
                unavailable && h('p', { className: 'sc-muted' }, t('unavailableHelp'))))));
    }

    return {
      inject: ['slots', 'locale', 'connection', 'layout'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }));
        const t = ctx.locale.bind(NS);
        const controller = new AbortController();
        ctx.effect(() => () => controller.abort());
        const api = async (method, args) => {
          const result = await ctx.connection.rpc.call(
            '/api', 'session-collab', { method, args }, controller.signal,
          );
          if (!result || !result.ok) {
            const detail = result && result.error;
            const error = new Error(detail && detail.message ? detail.message : t('unknownError'));
            if (detail && detail.code) error.code = detail.code;
            throw error;
          }
          return result.value;
        };
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: 'session-collab', locale: NS, inject: () => ({ api }),
        }, Page));
        ctx.slots.inject('sidebar.panellist.actions', () => ctx.slots.register({
          name: 'sidebar.panellist.actions', id: 'session-collab', order: -20, locale: NS,
        }, ({ onDismiss }) => h(MenuItemButton, {
          icon: h(Icon, { size: 16 }),
          current: ctx.layout.panelInfo.getSnapshot().activePanelId === 'session-collab',
          onSelect: () => {
            onDismiss();
            ctx.layout.selectPanel('session-collab');
          },
        }, t('panel'))));
      },
    };
  },
});
