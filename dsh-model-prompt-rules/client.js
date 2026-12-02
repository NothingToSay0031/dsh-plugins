/**
 * dsh-model-prompt-rules — Client half.
 *
 * One global panel beside the built-in panel list. It edits the Host entry's
 * `config` through the `/api/model-prompt-rules` route and never talks to the
 * model services itself: every rule evaluation shown here comes from the Host,
 * so the page cannot drift from what is actually injected.
 *
 * Controls are plain elements styled with the host's `--dsw-alias-*` tokens; no
 * Harness Client package is required or imported.
 */
(() => {
function register() {
window.__ModuleLoader__.load({
  id: '@local/dsh-model-prompt-rules',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The menu row borrows the Client's own row control so it sits in the More menu
    // with exactly the built-in typography, colors and hover treatment.
    const { MenuItemButton } = require('@deepseek-ai/dsh-client-ui-primitives');

    const NS = 'modelPromptRules';
    const PANEL_ID = 'model-prompt-rules';
    const ENDPOINT = 'api/model-prompt-rules';
    const FIELDS = ['model', 'provider', 'route'];
    const KINDS = ['prefix', 'suffix', 'contains', 'exact', 'regex'];

    const DICTS = {
      zh: {
        panel: '提示词注入',
        title: '按模型注入系统提示词',
        intro: '模型命中的规则会把对应文本追加进系统提示词。对本进程所有会话生效：主 Agent、子代理和协作会话都包括在内。',
        loading: '读取配置中…',
        reload: '重新读取',
        save: '保存',
        saving: '保存中…',
        saved: '已保存。规则在下一次模型调用时生效，不需要重启。',
        unsaved: '有未保存的改动',
        loadFailed: '读取配置失败',
        retry: '重试',
        global: '全局',
        enabled: '启用注入',
        enabledHint: '关闭后不注入任何规则，配置保持不变。',
        position: '插入位置',
        'position.first': '最前面（身份说明之前）',
        'position.afterPersona': '人格设定之后（默认）',
        'position.afterPlan': '计划策略之后',
        'position.afterTools': '工具说明之后',
        'position.last': '最后面（人格结尾之后）',
        'position.custom': '自定义数字…',
        'position.customLabel': '自定义位置',
        customOrder: '自定义数字',
        customOrderHint: '整数，-100000 ~ 1000000。这是各段共用的升序排序键，数字越大越靠后。',
        completePresets: '这些预设把系统提示词声明成完整文本（complete），本插件在那里不会注入：',
        completePresetsHint: '这是预设自己的选择，它同时也会丢掉工具说明等其它段落。',
        rules: '规则',
        rulesHint: '从上到下就是拼接顺序。每条规则自带插入位置，决定这段文本落在系统提示词的哪一部分；同一位置的规则按这个顺序排列。',
        addRule: '新增规则',
        remove: '删除',
        moveUp: '上移',
        moveDown: '下移',
        label: '规则名称',
        labelPlaceholder: '可选，例如：GPT 系列直接结论',
        ruleEnabled: '启用这条规则',
        ruleEnabledShort: '启用',
        ruleOff: '已关闭',
        field: '匹配对象',
        'field.model': '模型 id',
        'field.provider': '提供方',
        'field.route': '提供方/模型',
        match: '匹配方式',
        'match.prefix': '开头是',
        'match.suffix': '结尾是',
        'match.contains': '包含',
        'match.exact': '完全等于',
        'match.regex': '正则',
        pattern: '匹配内容',
        patternHint: '正则直接写表达式，不要加斜杠；大小写由下面的开关决定。',
        ignoreCase: '忽略大小写',
        text: '注入文本',
        regexInvalid: '这个正则无法编译，保存会被拒绝。',
        preview: '试算',
        previewHint: '试算使用页面上的当前规则，包含还没保存的改动。',
        probeModel: '模型 id',
        probeProvider: '提供方',
        probePick: '从已配置的模型中选择',
        previewMatched: '命中的规则与落点',
        previewNone: '没有规则命中这个模型。',
        previewError: '试算失败',
        emptyRules: '还没有规则。',
        saveRejected: '保存被拒绝：',
      },
      en: {
        panel: 'Prompt rules',
        title: 'Inject system prompt text per model',
        intro: 'Rules matching a model append their text to the system prompt. This covers every Session in this process, including the main Agent, subagents and collaborators.',
        loading: 'Reading configuration…',
        reload: 'Reload',
        save: 'Save',
        saving: 'Saving…',
        saved: 'Saved. Rules apply from the next model call; no restart needed.',
        unsaved: 'Unsaved changes',
        loadFailed: 'Could not read the configuration',
        retry: 'Retry',
        global: 'Global',
        enabled: 'Injection enabled',
        enabledHint: 'Turned off, no rule is injected; the configuration stays.',
        position: 'Section position',
        'position.first': 'Very first (before the identity)',
        'position.afterPersona': 'After the persona (default)',
        'position.afterPlan': 'After the plan policy',
        'position.afterTools': 'After tool guidance',
        'position.last': 'Very last (after the persona suffix)',
        'position.custom': 'Custom number…',
        'position.customLabel': 'Custom position',
        customOrder: 'Custom number',
        customOrderHint: 'Whole number, -100000 to 1000000: the shared ascending sort key of every section, larger landing later.',
        completePresets: 'These presets declare the complete system prompt, so nothing is injected there:',
        completePresetsHint: 'That is the preset’s own choice; it drops tool guidance and every other section too.',
        rules: 'Rules',
        rulesHint: 'Top to bottom is the join order. Each rule carries its own position, which decides where its text lands in the system prompt; rules sharing a position keep this order.',
        addRule: 'Add rule',
        remove: 'Remove',
        moveUp: 'Move up',
        moveDown: 'Move down',
        label: 'Rule name',
        labelPlaceholder: 'Optional, e.g. Direct conclusions for GPT',
        ruleEnabled: 'Enable this rule',
        ruleEnabledShort: 'On',
        ruleOff: 'Off',
        field: 'Match against',
        'field.model': 'Model id',
        'field.provider': 'Provider',
        'field.route': 'Provider/model',
        match: 'Match kind',
        'match.prefix': 'Starts with',
        'match.suffix': 'Ends with',
        'match.contains': 'Contains',
        'match.exact': 'Equals',
        'match.regex': 'Regex',
        pattern: 'Pattern',
        patternHint: 'Write the regular expression without slashes; the switch below decides case.',
        ignoreCase: 'Ignore case',
        text: 'Injected text',
        regexInvalid: 'This regular expression does not compile; saving is rejected.',
        preview: 'Test',
        previewHint: 'The test uses the rules currently on this page, including unsaved edits.',
        probeModel: 'Model id',
        probeProvider: 'Provider',
        probePick: 'Pick a configured model',
        previewMatched: 'Matching rules and where they land',
        previewNone: 'No rule matches this model.',
        previewError: 'Test failed',
        emptyRules: 'No rules yet.',
        saveRejected: 'Save rejected: ',
      },
    };

    /** One `/api` call; the Host rejects with a code and an actionable message. */
    async function request(payload) {
      const url = new URL(ENDPOINT, document.baseURI || window.location.href);
      let response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          cache: 'no-store',
        });
      } catch (cause) {
        throw new Error(`无法连接宿主接口：${cause instanceof Error ? cause.message : String(cause)}`);
      }
      let value = null;
      try {
        value = await response.json();
      } catch {
        value = null;
      }
      if (!response.ok || value === null || value.ok !== true) {
        const error = new Error(value?.error?.message ?? `HTTP ${response.status}`);
        error.code = value?.error?.code;
        throw error;
      }
      return value.value;
    }

    /** A stable id for a rule the page creates; the Host keeps it across saves. */
    function mintRuleId() {
      return `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    }

    function defaultRule(position) {
      return { id: mintRuleId(), label: '', enabled: true, position, order: 100, field: 'model', match: 'contains', pattern: '', ignoreCase: true, text: '' };
    }

    /** Human-facing name of the place a rule's text lands, including the manual number. */
    function positionLabel(t, entry) {
      if (entry.position === 'custom') return `${t('position.customLabel')} ${entry.order}`;
      const key = `position.${entry.position}`;
      const known = t(key);
      // A position id from a newer Host: show the id rather than an empty label.
      return known === '' || known === key ? String(entry.position ?? '') : known;
    }

    /**
     * Matched rules in the order they reach the prompt. Rules at different insertion
     * points interleave by order, so the list order the cards are arranged in is not
     * the injection order; showing one and calling it the other would mislead.
     */
    function orderedMatches(preview) {
      if (!Array.isArray(preview?.matched)) return [];
      const rows = [...preview.matched];
      // No order (an older Host) keeps the list order, which is still a total order.
      rows.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      return rows;
    }

    function isRegexValid(rule) {
      if (rule.match !== 'regex' || rule.pattern === '') return true;
      try {
        new RegExp(rule.pattern, rule.ignoreCase ? 'i' : '');
        return true;
      } catch {
        return false;
      }
    }

    /** Small labelled block; the label wraps the control so clicking it focuses the input. */
    function Field({ label, hint, children }) {
      return h('label', { style: S.field },
        h('span', { style: S.fieldLabel }, label),
        children,
        hint ? h('span', { style: S.fieldHint }, hint) : null);
    }

    function Toggle({ checked, onChange, label }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked ? 'true' : 'false',
        'aria-label': label,
        title: label,
        onClick: () => onChange(!checked),
        style: checked ? S.switchOn : S.switchOff,
      }, h('span', { style: checked ? S.knobOn : S.knobOff }));
    }

    function RuleCard({ t, rule, index, total, positions, onChange, onRemove, onMove }) {
      const update = patch => onChange({ ...rule, ...patch });
      const invalid = !isRegexValid(rule);
      // A rule stored before positions existed falls back to the default point.
      const position = rule.position ?? 'afterPersona';
      // Text buffer for the custom number, so the field can be cleared while typing.
      const [orderText, setOrderText] = React.useState(String(rule.order));
      return h('div', { style: S.rule },
        h('div', { style: S.ruleHead },
          h('span', { style: S.ruleIndex }, String(index + 1)),
          h('input', {
            style: { ...S.input, flex: '1 1 200px' },
            value: rule.label,
            placeholder: t('labelPlaceholder'),
            'aria-label': t('label'),
            onChange: event => update({ label: event.target.value }),
          }),
          h('span', { style: S.switchLabel },
            h(Toggle, { checked: rule.enabled, label: t('ruleEnabled'), onChange: value => update({ enabled: value }) }),
            h('span', null, t('ruleEnabledShort'))),
          rule.enabled ? null : h('span', { style: S.offChip }, t('ruleOff')),
          h('button', {
            type: 'button', style: S.iconButton, disabled: index === 0,
            title: t('moveUp'), 'aria-label': t('moveUp'), onClick: () => onMove(index, -1),
          }, '↑'),
          h('button', {
            type: 'button', style: S.iconButton, disabled: index === total - 1,
            title: t('moveDown'), 'aria-label': t('moveDown'), onClick: () => onMove(index, 1),
          }, '↓'),
          h('button', { type: 'button', style: S.dangerButton, onClick: onRemove }, t('remove'))),
        h('div', { style: S.ruleGrid },
          h(Field, { label: t('position') },
            h('select', {
              style: S.input,
              value: position,
              onChange: event => update({ position: event.target.value }),
            }, [
              ...(positions.length === 0 ? [{ id: 'afterPersona', order: 0.5 }] : positions)
                .map(point => h('option', { key: point.id, value: point.id }, t(`position.${point.id}`))),
              h('option', { key: 'custom', value: 'custom' }, t('position.custom')),
            ])),
          h(Field, { label: t('field') },
            h('select', { style: S.input, value: rule.field, onChange: event => update({ field: event.target.value }) },
              FIELDS.map(field => h('option', { key: field, value: field }, t(`field.${field}`))))),
          h(Field, { label: t('match') },
            h('select', { style: S.input, value: rule.match, onChange: event => update({ match: event.target.value }) },
              KINDS.map(kind => h('option', { key: kind, value: kind }, t(`match.${kind}`))))),
          h(Field, { label: t('pattern'), hint: t('patternHint') },
            h('input', {
              style: invalid ? { ...S.input, borderColor: 'var(--dsw-alias-state-error-primary)' } : S.input,
              value: rule.pattern,
              spellCheck: false,
              onChange: event => update({ pattern: event.target.value }),
            })),
          h('label', { style: S.checkRow },
            h('input', { type: 'checkbox', checked: rule.ignoreCase, onChange: event => update({ ignoreCase: event.target.checked }) }),
            h('span', null, t('ignoreCase')))),
        position === 'custom' ? h('div', { style: S.customOrderRow },
          h(Field, { label: t('customOrder'), hint: t('customOrderHint') },
            h('input', {
              type: 'number',
              step: 1,
              style: { ...S.input, maxWidth: '200px' },
              value: orderText,
              onChange: event => {
                const text = event.target.value;
                setOrderText(text);
                const next = Number(text);
                // Integers only: the Host schema declares `step(1)`.
                if (text.trim() !== '' && Number.isInteger(next)) update({ order: next });
              },
              onBlur: () => {
                if (orderText.trim() === '' || !Number.isInteger(Number(orderText))) setOrderText(String(rule.order));
              },
            }))) : null,
        h(Field, { label: t('text') },
          h('textarea', {
            style: { ...S.input, minHeight: '104px', resize: 'vertical', lineHeight: 1.5 },
            value: rule.text,
            spellCheck: false,
            onChange: event => update({ text: event.target.value }),
          })),
        invalid ? h('p', { style: S.inlineError }, t('regexInvalid')) : null);
    }

    function Page({ t }) {
      const [status, setStatus] = React.useState('loading');
      const [loadError, setLoadError] = React.useState(null);
      const [draft, setDraft] = React.useState(null);
      const [savedText, setSavedText] = React.useState('');
      const [notice, setNotice] = React.useState(null);
      const [saving, setSaving] = React.useState(false);
      const [models, setModels] = React.useState([]);
      const [modelsNote, setModelsNote] = React.useState(null);
      const [completePresets, setCompletePresets] = React.useState(null);
      const [probe, setProbe] = React.useState({ provider: '', model: '' });
      const [preview, setPreview] = React.useState(null);
      const [previewError, setPreviewError] = React.useState(null);
      const [previewing, setPreviewing] = React.useState(false);
      /** Named insertion points the Host resolved, so the picker offers only real places. */
      const [positions, setPositions] = React.useState([]);
      const [defaultPosition, setDefaultPosition] = React.useState('afterPersona');
      const alive = React.useRef(true);
      const draftRef = React.useRef(draft);
      draftRef.current = draft;

      React.useEffect(() => {
        alive.current = true;
        return () => { alive.current = false; };
      }, []);

      const load = React.useCallback(async () => {
        setStatus('loading');
        setLoadError(null);
        try {
          const value = await request({ action: 'read' });
          if (!alive.current) return;
          const next = { enabled: value.enabled, rules: value.rules };
          setDraft(next);
          setSavedText(JSON.stringify(next));
          setPositions(Array.isArray(value.positions) ? value.positions : []);
          if (typeof value.defaultPosition === 'string') setDefaultPosition(value.defaultPosition);
          setCompletePresets(Array.isArray(value.completePromptPresets) ? value.completePromptPresets : null);
          setStatus('ready');
        } catch (cause) {
          if (!alive.current) return;
          setLoadError(cause);
          setStatus('error');
          return;
        }
        try {
          const value = await request({ action: 'models' });
          if (!alive.current) return;
          setModels(Array.isArray(value.models) ? value.models : []);
          setModelsNote(value.warning ?? null);
        } catch (cause) {
          if (!alive.current) return;
          setModelsNote(cause instanceof Error ? cause.message : String(cause));
        }
      }, []);

      React.useEffect(() => { void load(); }, [load]);

      // Offer the first configured model as a probe, so the test result is never blank on arrival.
      React.useEffect(() => {
        if (models.length === 0) return;
        setProbe(current => (current.model !== '' || current.provider !== '' ? current : { provider: models[0].provider, model: models[0].model }));
      }, [models]);

      const runPreview = async (rules, target) => {
        if (!target || (target.model === '' && target.provider === '')) {
          setPreview(null);
          setPreviewError(null);
          return;
        }
        setPreviewing(true);
        try {
          const value = await request({
            action: 'preview',
            model: target.model,
            provider: target.provider,
            ...(Array.isArray(rules) ? { rules } : {}),
          });
          if (!alive.current) return;
          setPreview(value);
          setPreviewError(null);
        } catch (cause) {
          if (!alive.current) return;
          setPreview(null);
          setPreviewError(cause instanceof Error ? cause.message : String(cause));
        } finally {
          if (alive.current) setPreviewing(false);
        }
      };

      // Probe changes re-run the test; rule edits wait for the Test button so typing stays cheap.
      React.useEffect(() => {
        const current = draftRef.current;
        void runPreview(current === null ? undefined : current.rules, probe);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [probe.provider, probe.model]);

      const save = async () => {
        const current = draftRef.current;
        if (saving || current === null) return;
        setSaving(true);
        setNotice(null);
        try {
          const value = await request({ action: 'save', config: current });
          if (!alive.current) return;
          const next = { enabled: value.enabled, rules: value.rules };
          setDraft(next);
          setSavedText(JSON.stringify(next));
          if (Array.isArray(value.positions)) setPositions(value.positions);
          setNotice({ kind: 'ok', text: t('saved') });
          void runPreview(next.rules, probe);
        } catch (cause) {
          if (!alive.current) return;
          setNotice({ kind: 'error', text: `${t('saveRejected')}${cause.code ? `${cause.code} ` : ''}${cause instanceof Error ? cause.message : String(cause)}` });
        } finally {
          if (alive.current) setSaving(false);
        }
      };

      const patch = value => setDraft(current => (current === null ? current : { ...current, ...value }));
      const updateRule = (index, rule) => setDraft(current => {
        if (current === null) return current;
        const rules = current.rules.slice();
        rules[index] = rule;
        return { ...current, rules };
      });
      const removeRule = index => setDraft(current => (current === null ? current : { ...current, rules: current.rules.filter((_, at) => at !== index) }));
      const moveRule = (index, delta) => setDraft(current => {
        if (current === null) return current;
        const target = index + delta;
        if (target < 0 || target >= current.rules.length) return current;
        const rules = current.rules.slice();
        const [moved] = rules.splice(index, 1);
        rules.splice(target, 0, moved);
        return { ...current, rules };
      });

      if (status === 'loading') {
        return h('div', { style: S.page }, h('div', { style: S.content }, h('p', { style: S.hint }, t('loading'))));
      }
      if (status === 'error' || draft === null) {
        return h('div', { style: S.page }, h('div', { style: S.content },
          h('header', { style: S.header }, h('h1', { style: S.title }, t('title'))),
          h('div', { role: 'alert', style: S.errorBox },
            h('strong', null, t('loadFailed')),
            h('p', { style: S.errorText }, loadError instanceof Error ? loadError.message : String(loadError)),
            h('button', { type: 'button', style: S.button, onClick: () => { void load(); } }, t('retry')))));
      }

      const dirty = JSON.stringify(draft) !== savedText;
      const probeOptions = models.map(row => ({ value: `${row.provider}/${row.model}`, label: `${row.name} · ${row.provider}` }));
      const matches = orderedMatches(preview);

      return h('div', { style: S.page }, h('div', { style: S.content },
        h('header', { style: S.header },
          h('div', { style: S.headerText },
            h('h1', { style: S.title }, t('title')),
            h('p', { style: S.intro }, t('intro'))),
          h('div', { style: S.headerActions },
            dirty ? h('span', { style: S.dirty }, `● ${t('unsaved')}`) : null,
            h('button', { type: 'button', style: S.button, disabled: saving, onClick: () => { void load(); } }, t('reload')),
            h('button', { type: 'button', style: S.primaryButton, disabled: saving || !dirty, onClick: () => { void save(); } }, t(saving ? 'saving' : 'save')))),

        notice === null ? null : h('div', {
          role: notice.kind === 'ok' ? 'status' : 'alert',
          style: notice.kind === 'ok' ? S.okBox : S.errorBox,
        }, notice.text),

        h('section', { style: S.card },
          h('h2', { style: S.cardTitle }, t('global')),
          h('div', { style: S.globalRow },
            h('div', { style: S.globalItem },
              h(Toggle, { checked: draft.enabled, label: t('enabled'), onChange: value => patch({ enabled: value }) }),
              h('span', { style: S.globalLabel }, t('enabled')),
              h('span', { style: S.fieldHint }, t('enabledHint'))))),
        completePresets === null || completePresets.length === 0 ? null : h('div', { style: S.warnBox },
          h('p', { style: S.warnText }, t('completePresets')),
          h('div', { style: S.chips }, completePresets.map(preset => h('span', { key: preset.id, style: S.warnChip }, preset.id))),
          h('p', { style: S.fieldHint }, t('completePresetsHint'))),

        h('section', { style: S.card },
          h('div', { style: S.cardHead },
            h('h2', { style: S.cardTitle }, t('rules')),
            h('span', { style: S.hint }, t('rulesHint'))),
          draft.rules.length === 0
            ? h('p', { style: S.hint }, t('emptyRules'))
            : h('div', { style: S.ruleList }, draft.rules.map((rule, index) => h(RuleCard, {
              key: rule.id,
              t,
              rule,
              index,
              total: draft.rules.length,
              positions,
              onChange: next => updateRule(index, next),
              onRemove: () => removeRule(index),
              onMove: moveRule,
            }))),
          h('button', {
            type: 'button',
            style: S.button,
            onClick: () => patch({ rules: [...draft.rules, defaultRule(defaultPosition)] }),
          }, t('addRule'))),

        h('section', { style: S.card },
          h('div', { style: S.cardHead },
            h('h2', { style: S.cardTitle }, t('preview')),
            h('span', { style: S.hint }, t('previewHint'))),
          h('div', { style: S.ruleGrid },
            h(Field, { label: t('probePick') },
              h('select', {
                style: S.input,
                value: `${probe.provider}/${probe.model}`,
                onChange: event => {
                  const row = models.find(candidate => `${candidate.provider}/${candidate.model}` === event.target.value);
                  if (row !== undefined) setProbe({ provider: row.provider, model: row.model });
                },
              }, [
                h('option', { key: '__custom', value: `${probe.provider}/${probe.model}` }, models.length === 0 ? t('probePick') : '—'),
                ...probeOptions.map(option => h('option', { key: option.value, value: option.value }, option.label)),
              ])),
            h(Field, { label: t('probeModel') },
              h('input', {
                style: S.input,
                value: probe.model,
                spellCheck: false,
                onChange: event => setProbe(current => ({ ...current, model: event.target.value })),
              })),
            h(Field, { label: t('probeProvider') },
              h('input', {
                style: S.input,
                value: probe.provider,
                spellCheck: false,
                onChange: event => setProbe(current => ({ ...current, provider: event.target.value })),
              }))),
          modelsNote === null ? null : h('p', { style: S.hint }, modelsNote),
          h('div', { style: S.previewActions },
            h('button', {
              type: 'button',
              style: S.button,
              disabled: previewing,
              onClick: () => { void runPreview(draft.rules, probe); },
            }, t('preview')),
            previewing ? h('span', { style: S.hint }, t('loading')) : null),
          previewError === null ? null : h('div', { role: 'alert', style: S.errorBox }, `${t('previewError')}：${previewError}`),
          preview === null ? null : h('div', { style: S.previewBody },
            h('div', null,
              h('span', { style: S.fieldLabel }, t('previewMatched')),
              matches.length === 0
                ? h('p', { style: S.hint }, t('previewNone'))
                : h('div', { style: S.matchedList }, matches.map(entry => h('div', {
                  key: entry.id,
                  style: S.matchedCard,
                },
                h('div', { style: S.matchedHead },
                  h('span', { style: S.chip }, entry.label === '' ? entry.id : entry.label),
                  h('span', { style: S.hint }, positionLabel(t, entry))),
                h('pre', { style: S.pre }, entry.text)))))))));
    }

    /** Sidebar glyph: an arrow feeding three prompt lines. */
    function PanelIcon({ size }) {
      const edge = typeof size === 'number' ? size : 16;
      return h('svg', {
        viewBox: '0 0 36 36', width: edge, height: edge, 'aria-hidden': true,
        style: { display: 'block' },
      },
      h('path', {
        d: 'M18 4v7.6M14.3 8.1 18 11.8l3.7-3.7',
        fill: 'none', stroke: 'currentColor', strokeWidth: 2.8, strokeLinecap: 'round', strokeLinejoin: 'round',
      }),
      h('path', {
        d: 'M8 17.4h20M8 23.4h20M8 29.4h12.5',
        fill: 'none', stroke: 'currentColor', strokeWidth: 2.8, strokeLinecap: 'round',
      }));
    }

    /** Whether the layout currently shows this page; a missing layout service reads as false. */
    function isPanelActive(ctx) {
      try {
        return ctx.layout?.panelInfo?.getSnapshot?.().activePanelId === PANEL_ID;
      } catch {
        return false;
      }
    }

    return {
      inject: ['slots', 'locale', 'layout'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, DICTS), 'model-prompt-rules: locale');
        const t = ctx.locale.bind(NS);

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
        }, () => h(Page, { t })));

        // Entry point: a row in the panel list's More menu, ordered with the other
        // plugin rows (-20 协作, -10 调度台, -5 材质, 0 the built-in browse/create
        // actions), so it sits above 材质 instead of below the built-in actions.
        //
        // The row selects the panel through the layout service, like the other
        // plugins that live only in the More menu. The region's own onOpen(id)
        // resolves the id against sidebar.panellist registrations, and this panel
        // registers nothing there, so calling it would silently do nothing.
        ctx.slots.inject('sidebar.panellist.actions', () => ctx.slots.register({
          name: 'sidebar.panellist.actions',
          id: PANEL_ID,
          order: -6,
          locale: NS,
        }, ({ onDismiss }) => h(MenuItemButton, {
          icon: h(PanelIcon, { size: 16 }),
          current: isPanelActive(ctx),
          onSelect: () => {
            onDismiss?.();
            ctx.layout?.selectPanel?.(PANEL_ID);
          },
        }, t('panel'))));
      },
    };
  },
});
}

// Loaded last: the registration must run after every value the factory closes over exists.
const S = {
  page: {
    boxSizing: 'border-box',
    height: '100%',
    minHeight: 0,
    overflow: 'auto',
    padding: 'calc(var(--dsh-frame-top-clearance, 24px) + 10px) 28px 36px',
    paddingLeft: 'max(28px, var(--dsh-frame-leading-clearance, 0px))',
    color: 'var(--dsw-alias-label-primary)',
    fontSize: '13px',
    lineHeight: 1.45,
  },
  content: { display: 'grid', gap: '14px', maxWidth: '1040px', margin: '0 auto' },
  header: { display: 'flex', alignItems: 'flex-start', gap: '16px', flexWrap: 'wrap' },
  headerText: { display: 'grid', gap: '4px', flex: '1 1 320px', minWidth: 0 },
  headerActions: { display: 'flex', alignItems: 'center', gap: '8px', marginLeft: 'auto' },
  title: { margin: 0, fontSize: '18px', fontWeight: 600 },
  intro: { margin: 0, maxWidth: '720px', color: 'var(--dsw-alias-label-secondary)' },
  hint: { margin: 0, color: 'var(--dsw-alias-label-tertiary)', fontSize: '12px' },
  dirty: { color: 'var(--dsw-alias-state-warn-primary)', fontSize: '12px' },
  card: {
    display: 'grid',
    gap: '12px',
    padding: '14px 16px',
    border: '0.5px solid var(--dsw-alias-border-l3)',
    borderRadius: '10px',
    background: 'var(--dsw-alias-bg-layer-1)',
  },
  cardHead: { display: 'grid', gap: '2px' },
  cardTitle: { margin: 0, fontSize: '14px', fontWeight: 600 },
  globalRow: { display: 'grid', gap: '14px', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', alignItems: 'start' },
  globalItem: { display: 'grid', gap: '4px', alignContent: 'start' },
  globalLabel: { fontSize: '13px' },
  ruleList: { display: 'grid', gap: '10px' },
  rule: {
    display: 'grid',
    gap: '10px',
    padding: '12px',
    border: '0.5px solid var(--dsw-alias-border-l4)',
    borderRadius: '8px',
    background: 'var(--dsw-alias-bg-layer-2)',
  },
  ruleHead: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  ruleIndex: {
    minWidth: '18px',
    color: 'var(--dsw-alias-label-tertiary)',
    fontVariantNumeric: 'tabular-nums',
    fontSize: '12px',
  },
  ruleGrid: {
    display: 'grid',
    gap: '10px',
    gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
    alignItems: 'start',
  },
  field: { display: 'grid', gap: '4px', alignContent: 'start', minWidth: 0 },
  fieldLabel: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' },
  fieldHint: { fontSize: '11.5px', color: 'var(--dsw-alias-label-tertiary)', lineHeight: 1.4 },
  checkRow: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', paddingTop: '18px' },
  input: {
    boxSizing: 'border-box',
    width: '100%',
    padding: '6px 8px',
    color: 'var(--dsw-alias-label-primary)',
    background: 'var(--dsw-alias-bg-layer-3)',
    border: '0.5px solid var(--dsw-alias-border-l4)',
    borderRadius: '6px',
    font: 'inherit',
    fontSize: '13px',
  },
  button: {
    padding: '5px 12px',
    color: 'var(--dsw-alias-label-primary)',
    background: 'var(--dsw-alias-bg-layer-3)',
    border: '0.5px solid var(--dsw-alias-border-l4)',
    borderRadius: '6px',
    font: 'inherit',
    fontSize: '13px',
    cursor: 'pointer',
  },
  primaryButton: {
    padding: '5px 14px',
    color: 'var(--dsw-alias-label-primary-foreground)',
    background: 'var(--dsw-alias-brand-primary)',
    border: '0.5px solid var(--dsw-alias-brand-primary)',
    borderRadius: '6px',
    font: 'inherit',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  dangerButton: {
    marginLeft: 'auto',
    padding: '5px 10px',
    color: 'var(--dsw-alias-state-error-primary)',
    background: 'transparent',
    border: '0.5px solid var(--dsw-alias-border-l4)',
    borderRadius: '6px',
    font: 'inherit',
    fontSize: '12px',
    cursor: 'pointer',
  },
  iconButton: {
    width: '26px',
    height: '24px',
    color: 'var(--dsw-alias-label-secondary)',
    background: 'var(--dsw-alias-bg-layer-3)',
    border: '0.5px solid var(--dsw-alias-border-l4)',
    borderRadius: '6px',
    font: 'inherit',
    fontSize: '12px',
    lineHeight: 1,
    cursor: 'pointer',
  },
  switchOn: {
    position: 'relative',
    flex: '0 0 auto',
    width: '34px',
    height: '20px',
    padding: 0,
    background: 'var(--dsw-alias-brand-primary)',
    border: 'none',
    borderRadius: '999px',
    cursor: 'pointer',
  },
  switchOff: {
    position: 'relative',
    flex: '0 0 auto',
    width: '34px',
    height: '20px',
    padding: 0,
    background: 'var(--dsw-alias-border-l3)',
    border: 'none',
    borderRadius: '999px',
    cursor: 'pointer',
  },
  knobOn: {
    position: 'absolute',
    top: '2px',
    left: '2px',
    width: '16px',
    height: '16px',
    background: 'var(--dsw-alias-label-primary-foreground)',
    borderRadius: '50%',
    transform: 'translateX(14px)',
    transition: 'transform 120ms ease',
  },
  knobOff: {
    position: 'absolute',
    top: '2px',
    left: '2px',
    width: '16px',
    height: '16px',
    background: 'var(--dsw-alias-label-primary-foreground)',
    borderRadius: '50%',
    transform: 'translateX(0)',
    transition: 'transform 120ms ease',
  },
  okBox: {
    padding: '8px 12px',
    color: 'var(--dsw-alias-label-primary)',
    background: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent)',
    border: '0.5px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 40%, transparent)',
    borderRadius: '8px',
  },
  errorBox: {
    display: 'grid',
    gap: '6px',
    justifyItems: 'start',
    padding: '8px 12px',
    color: 'var(--dsw-alias-label-primary)',
    background: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent)',
    border: '0.5px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent)',
    borderRadius: '8px',
  },
  errorText: { margin: 0, color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' },
  warnBox: {
    display: 'grid',
    gap: '4px',
    padding: '8px 12px',
    background: 'var(--dsw-alias-state-warn-tertiary)',
    border: '0.5px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, transparent)',
    borderRadius: '8px',
  },
  warnText: { margin: 0, color: 'var(--dsw-alias-label-primary)', fontSize: '12px' },
  warnChip: {
    padding: '2px 8px',
    fontSize: '12px',
    color: 'var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary))',
    background: 'var(--dsw-alias-bg-layer-3)',
    borderRadius: '999px',
  },
  inlineError: { margin: 0, color: 'var(--dsw-alias-state-error-primary)', fontSize: '12px' },
  previewActions: { display: 'flex', alignItems: 'center', gap: '10px' },
  previewBody: { display: 'grid', gap: '10px' },
  matchedList: { display: 'grid', gap: '8px', marginTop: '6px' },
  matchedCard: {
    padding: '10px 12px',
    border: '0.5px solid var(--dsw-alias-border-l3)',
    borderRadius: '10px',
    background: 'var(--dsw-alias-bg-layer-3)',
  },
  matchedHead: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  customOrderRow: { marginTop: '8px' },
  chips: { display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '4px' },
  switchLabel: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' },
  offChip: {
    padding: '1px 7px',
    fontSize: '11.5px',
    color: 'var(--dsw-alias-label-tertiary)',
    background: 'var(--dsw-alias-bg-layer-3)',
    border: '0.5px solid var(--dsw-alias-border-l4)',
    borderRadius: '999px',
  },
  chip: {
    padding: '2px 8px',
    fontSize: '12px',
    color: 'var(--dsw-alias-state-success-primary)',
    background: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent)',
    borderRadius: '999px',
  },
  pre: {
    margin: '4px 0 0',
    padding: '10px 12px',
    maxHeight: '280px',
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    color: 'var(--dsw-alias-label-primary)',
    background: 'var(--dsw-alias-bg-layer-3)',
    border: '0.5px solid var(--dsw-alias-border-l4)',
    borderRadius: '8px',
    fontFamily: 'inherit',
    fontSize: '12.5px',
    lineHeight: 1.55,
  },
};

register();
})();
