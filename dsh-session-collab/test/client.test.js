import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const plain = value => JSON.parse(JSON.stringify(value));
const route = model => ({ provider: 'magpie', model });
const catalogModel = (model, efforts = ['low', 'max', 'high']) => ({
  ...route(model), name: model, providerName: 'Magpie', available: true, efforts,
});
const candidate = (model, efforts = ['low', 'max', 'high']) => ({
  ...catalogModel(model, efforts), allowedEfforts: efforts.slice(), supportedEfforts: efforts,
  ...(efforts.length ? { reasoningEffort: efforts.includes('max') ? 'max' : efforts[efforts.length - 1] } : {}),
});
const snapshot = (candidates = [], defaultCandidate = null, revision = 4) => ({
  version: 3, revision, default: defaultCandidate, candidates,
  catalog: [catalogModel('a'), catalogModel('b'), catalogModel('plain', [])],
});

async function harness(initial = snapshot(), handler) {
  const source = await readFile(path.join(here, '..', 'client.js'), 'utf8');
  let loaded;
  const timers = new Map();
  let timerId = 0;
  const context = {
    window: { __ModuleLoader__: { load(value) { loaded = value; } } },
    navigator: { language: 'zh-CN' }, document: {}, console, AbortController,
    setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  };
  vm.runInNewContext(source, context, { filename: 'client.js' });
  const hooks = [];
  let cursor = 0;
  let pending = false;
  let effects = [];
  const changed = (left, right) => !left || left.length !== right.length
    || left.some((value, index) => value !== right[index]);
  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useState(value) {
      const index = cursor++;
      if (!hooks[index]) hooks[index] = { value: typeof value === 'function' ? value() : value };
      return [hooks[index].value, next => {
        hooks[index].value = typeof next === 'function' ? next(hooks[index].value) : next;
        pending = true;
      }];
    },
    useRef(value) {
      const index = cursor++;
      if (!hooks[index]) hooks[index] = { current: value };
      return hooks[index];
    },
    useCallback(callback, deps) {
      const index = cursor++;
      if (changed(hooks[index]?.deps, deps)) hooks[index] = { callback, deps };
      return hooks[index].callback;
    },
    useEffect(callback, deps) {
      const index = cursor++;
      if (changed(hooks[index]?.deps, deps)) {
        const old = hooks[index];
        hooks[index] = { deps };
        effects.push(() => { old?.cleanup?.(); hooks[index].cleanup = callback(); });
      }
    },
  };
  const MenuItemButton = function MenuItemButton() { return null; };
  const plugin = loaded.factory(name => {
    if (name === 'react') return React;
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return { MenuItemButton };
    throw new Error(`unexpected require: ${name}`);
  });
  const registrations = [];
  const cleanups = [];
  const calls = [];
  let translations;
  let selected = null;
  let dismissed = 0;
  let current = initial;
  const ctx = {
    locale: {
      register(_namespace, messages) { translations = messages; return () => {}; },
      bind() { return key => key; },
    },
    connection: { rpc: { async call(endpoint, method, payload, signal) {
      calls.push({ endpoint, method, payload: plain(payload), signal });
      const custom = handler && await handler(payload.method, plain(payload.args));
      if (custom) return custom;
      if (payload.method === 'models') {
        current = { ...current, ...plain(payload.args), revision: payload.args.revision + 1,
          candidates: payload.args.candidates.map(row => ({
            ...candidate(row.model, current.catalog.find(model => model.model === row.model)?.efforts || []), ...row,
          })) };
      }
      return { ok: true, value: current };
    } } },
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId: null }) },
      selectPanel(id) { selected = id; },
    },
    effect(callback) {
      const cleanup = callback();
      cleanups.push(cleanup);
      return () => cleanup?.();
    },
    slots: {
      inject(_name, callback) { callback(); },
      register(options, component) { registrations.push({ options, component }); return () => {}; },
    },
  };
  plugin.apply(ctx);
  const main = registrations.find(entry => entry.options.name === 'main');
  const api = main.options.inject().api;
  let tree;
  const render = () => {
    cursor = 0;
    pending = false;
    tree = main.component({ api, t: key => key });
    const queued = effects;
    effects = [];
    queued.forEach(effect => effect());
  };
  const settle = async () => {
    for (let i = 0; i < 12; i += 1) {
      await Promise.resolve();
      if (pending) render();
    }
  };
  const nodes = () => {
    const result = [];
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(visit); return; }
      if (typeof node.type === 'function') { visit(node.type(node.props)); return; }
      result.push(node);
      node.children?.forEach(visit);
    };
    visit(tree);
    return result;
  };
  const find = predicate => nodes().find(predicate);
  const label = text => find(node => node.props['aria-label'] === text);
  const clickText = text => {
    const button = find(node => node.type === 'button' && node.children.includes(text));
    assert.ok(button, `missing button: ${text}`);
    button.props.onClick();
  };
  const flushSave = async () => {
    await settle();
    const queued = [...timers.values()];
    timers.clear();
    queued.forEach(callback => callback());
    await settle();
  };
  render();
  await settle();
  return {
    loaded, plugin, translations, registrations, MenuItemButton, calls, api, nodes, find, label,
    clickText, settle, flushSave, setSnapshot(value) { current = value; },
    get selected() { return selected; }, get dismissed() { return dismissed; },
    menu() {
      return registrations[1].component({ onDismiss: () => { dismissed += 1; } });
    },
    dispose() {
      hooks.forEach(hook => hook?.cleanup?.());
      cleanups.forEach(cleanup => cleanup?.());
    },
  };
}

const saves = ui => ui.calls.filter(call => call.payload.method === 'models');

test('registers the page and More menu entry with candidate model translations', async () => {
  const ui = await harness();
  assert.equal(ui.loaded.id, '@local/dsh-session-collab');
  assert.equal(ui.translations.zh.subtitle, '按能力从低到高排列候选模型，设置允许的思考强度、默认强度和默认候选模型。');
  assert.equal(ui.translations.en.subtitle, 'Order candidate models by capability, lowest to highest; set allowed efforts, a default effort and a default candidate.');
  assert.match(ui.translations.zh.candidatesHelp, /能力由低到高/);
  assert.match(ui.translations.en.candidatesHelp, /lowest to highest capability/);
  assert.ok(!/active model|disabled model|默认最高思考强度|难度/i.test(JSON.stringify(ui.translations)));
  assert.ok(ui.plugin.inject.includes('layout'));
  assert.deepEqual(ui.registrations.map(entry => entry.options.name), ['main', 'sidebar.panellist.actions']);
  assert.equal(ui.registrations[0].options.key, 'session-collab');
  assert.equal(ui.registrations[1].options.id, 'session-collab');
  assert.equal(ui.registrations[1].options.order, -20);
  const row = ui.menu();
  assert.equal(row.type, ui.MenuItemButton);
  assert.equal(row.children[0], 'panel');
  row.props.onSelect();
  assert.equal(ui.dismissed, 1);
  assert.equal(ui.selected, 'session-collab');
  ui.dispose();
});

test('RPC helper keeps the session-collab envelope and exposes host error codes', async () => {
  const ui = await harness(snapshot(), method => method === 'models'
    ? { ok: false, error: { code: 'EFFORT_CHANGED', message: 'provider changed effort' } } : null);
  assert.equal(ui.calls[0].endpoint, '/api');
  assert.equal(ui.calls[0].method, 'session-collab');
  assert.deepEqual(ui.calls[0].payload, { method: 'snapshot', args: {} });
  assert.ok(ui.calls[0].signal instanceof AbortSignal);
  await assert.rejects(ui.api('models', { revision: 4 }), error =>
    error.code === 'EFFORT_CHANGED' && error.message === 'provider changed effort');
  ui.dispose();
  assert.equal(ui.calls[0].signal.aborted, true);
});

test('v3 decoding accepts settings, rejects other versions, and mount/refresh are read-only', async () => {
  const ui = await harness(snapshot([candidate('a')], route('a')));
  assert.ok(ui.label('defaultCandidate · a').props.checked);
  await ui.flushSave();
  ui.clickText('refresh');
  await ui.settle();
  await ui.flushSave();
  assert.equal(saves(ui).length, 0);
  ui.dispose();
  for (const version of [undefined, 1, 2, 4]) {
    const invalid = await harness({ ...snapshot(), version });
    assert.ok(invalid.find(node => node.children.includes('invalidSnapshot')));
    assert.equal(saves(invalid).length, 0);
    invalid.dispose();
  }
});

test('adding candidates prefills all efforts, chooses highest, and sends the exact models payload', async () => {
  const ui = await harness();
  assert.ok(ui.find(node => node.children.includes('setupHint')));
  ui.label('add · a').props.onClick();
  await ui.settle();
  assert.equal(saves(ui).length, 0, 'save is debounced');
  assert.ok(ui.label('defaultCandidate · a').props.checked);
  assert.equal(ui.label('defaultEffort · a').props.value, 'max');
  await ui.flushSave();
  assert.deepEqual(saves(ui)[0].payload, { method: 'models', args: {
    revision: 4, default: route('a'), candidates: [{ ...route('a'),
      allowedEfforts: ['low', 'max', 'high'], reasoningEffort: 'max' }],
  } });
  ui.label('add · plain').props.onClick();
  await ui.flushSave();
  assert.deepEqual(saves(ui)[1].payload.args.candidates[1], { ...route('plain'), allowedEfforts: [] });
  assert.ok(ui.find(node => node.children.includes('noEffort')));
  ui.dispose();
});

test('allowed efforts constrain the default select and block removing the final effort', async () => {
  const ui = await harness(snapshot([candidate('a')], route('a')));
  ui.label('allowedEfforts · a · max').props.onChange({ target: { checked: false } });
  await ui.settle();
  let select = ui.label('defaultEffort · a');
  assert.deepEqual(select.children.map(node => node.props.value), ['low', 'high']);
  assert.equal(select.props.value, 'high');
  select.props.onChange({ target: { value: 'low' } });
  await ui.settle();
  ui.label('allowedEfforts · a · high').props.onChange({ target: { checked: false } });
  await ui.settle();
  select = ui.label('defaultEffort · a');
  assert.deepEqual(select.children.map(node => node.props.value), ['low']);
  assert.equal(select.props.value, 'low');
  assert.equal(ui.label('allowedEfforts · a · low').props.disabled, true);
  ui.label('allowedEfforts · a · low').props.onChange({ target: { checked: false } });
  await ui.flushSave();
  assert.deepEqual(saves(ui)[0].payload.args.candidates[0].allowedEfforts, ['low']);
  assert.equal(saves(ui)[0].payload.args.candidates[0].reasoningEffort, 'low');
  ui.dispose();
});

test('default selection and removal pick the nearest remaining candidate; empty drafts never save', async () => {
  const ui = await harness(snapshot([candidate('a'), candidate('b'), candidate('plain', [])], route('a')));
  ui.label('defaultCandidate · b').props.onChange();
  await ui.flushSave();
  assert.deepEqual(saves(ui)[0].payload.args.default, route('b'));
  ui.label('remove · b').props.onClick();
  await ui.settle();
  assert.ok(ui.label('defaultCandidate · plain').props.checked);
  ui.label('remove · plain').props.onClick();
  await ui.settle();
  assert.ok(ui.label('defaultCandidate · a').props.checked);
  ui.label('remove · a').props.onClick();
  await ui.flushSave();
  assert.equal(saves(ui).length, 1);
  assert.ok(ui.find(node => node.children.includes('setupHint')));
  ui.dispose();
});

test('drag and Move up/down reorder candidate capability without changing the default', async () => {
  const ui = await harness(snapshot([candidate('a'), candidate('b')], route('a')));
  ui.label('moveUp · b').props.onClick();
  await ui.flushSave();
  assert.deepEqual(saves(ui)[0].payload.args.candidates.map(row => row.model), ['b', 'a']);
  assert.deepEqual(saves(ui)[0].payload.args.default, route('a'));
  const row = ui.find(node => node.type === 'li' && node.props.key === JSON.stringify(['magpie', 'b']));
  row.props.onDragStart({ target: {}, dataTransfer: { setData() {} } });
  const area = ui.find(node => node.type === 'section' && node.props['aria-labelledby'] === 'sc-candidates-title');
  area.props.onDrop({ preventDefault() {}, stopPropagation() {} });
  await ui.flushSave();
  assert.deepEqual(saves(ui)[1].payload.args.candidates.map(item => item.model), ['a', 'b']);
  ui.dispose();
});

test('conflict retry reloads revision, reapplies the preserved draft, and normal refresh does not save', async () => {
  let conflict = true;
  const ui = await harness(snapshot([candidate('a'), candidate('b')], route('a')), method => {
    if (method === 'models' && conflict) {
      conflict = false;
      return { ok: false, error: { code: 'REVISION_CONFLICT', message: 'new revision' } };
    }
    return null;
  });
  ui.label('defaultCandidate · b').props.onChange();
  await ui.flushSave();
  assert.ok(ui.find(node => node.children.some(child => typeof child === 'string' && child.includes('REVISION_CONFLICT'))));
  ui.setSnapshot(snapshot([candidate('a'), candidate('b')], route('a'), 9));
  ui.clickText('refresh');
  await ui.flushSave();
  assert.equal(saves(ui).length, 1);
  assert.ok(ui.label('defaultCandidate · b').props.checked);
  ui.clickText('retrySave');
  await ui.settle();
  assert.equal(saves(ui).length, 2);
  assert.equal(saves(ui)[1].payload.args.revision, 9);
  assert.deepEqual(saves(ui)[1].payload.args.default, route('b'));
  ui.dispose();
});

test('unavailable candidates retain stored settings and can be removed, not silently replaced', async () => {
  const missing = { ...candidate('gone', ['max']), available: false, supportedEfforts: [] };
  const initial = snapshot([missing, candidate('a')], route('gone'));
  initial.catalog.push({ ...catalogModel('gone'), available: false, efforts: [] });
  const ui = await harness(initial, method => method === 'models'
    ? { ok: false, error: { code: 'MODEL_UNAVAILABLE', message: 'provider gone' } } : null);
  assert.equal(ui.label('defaultCandidate · gone').props.disabled, true);
  assert.equal(ui.label('defaultEffort · gone'), undefined);
  ui.label('defaultCandidate · a').props.onChange();
  await ui.flushSave();
  assert.deepEqual(saves(ui)[0].payload.args.candidates[0], {
    ...route('gone'), allowedEfforts: ['max'], reasoningEffort: 'max',
  });
  assert.ok(ui.find(node => node.children.some(child => typeof child === 'string' && child.includes('MODEL_UNAVAILABLE'))));
  ui.label('remove · gone').props.onClick();
  await ui.settle();
  assert.equal(ui.label('add · gone').props.disabled, true);
  assert.equal(ui.label('remove · gone'), undefined);
  ui.dispose();
});

test('catalog effort preference honors highestEffort, known order, and unknown fallback', async () => {
  for (const [efforts, explicit, expected] of [
    [['max'], undefined, 'max'], [['low', 'high', 'medium'], undefined, 'high'],
    [['custom-a', 'custom-b'], undefined, 'custom-b'], [['max', 'low'], 'low', 'low'],
  ]) {
    const initial = snapshot();
    initial.catalog[0] = { ...catalogModel('a', efforts), highestEffort: explicit };
    const ui = await harness(initial);
    ui.label('add · a').props.onClick();
    await ui.flushSave();
    assert.equal(saves(ui)[0].payload.args.candidates[0].reasoningEffort, expected);
    ui.dispose();
  }
});

test('edits made during a save are preserved and sent with the acknowledged revision', async () => {
  let acknowledge;
  let first = true;
  const ui = await harness(snapshot([candidate('a'), candidate('b')], route('a')), (method, args) => {
    if (method === 'models' && first) {
      first = false;
      return new Promise(resolve => {
        acknowledge = () => resolve({ ok: true, value: snapshot(
          args.candidates.map(row => ({ ...candidate(row.model), ...row })), args.default, 5,
        ) });
      });
    }
    return null;
  });
  ui.label('defaultCandidate · b').props.onChange();
  await ui.flushSave();
  assert.equal(saves(ui).length, 1);
  ui.label('moveUp · b').props.onClick();
  await ui.flushSave();
  assert.equal(saves(ui).length, 1, 'only one writer may be in flight');
  acknowledge();
  await ui.settle();
  assert.equal(saves(ui).length, 2);
  assert.equal(saves(ui)[1].payload.args.revision, 5);
  assert.deepEqual(saves(ui)[1].payload.args.candidates.map(row => row.model), ['b', 'a']);
  assert.deepEqual(saves(ui)[1].payload.args.default, route('b'));
  ui.dispose();
});

test('a loaded candidate list with no default remains read-only until the user chooses one', async () => {
  const ui = await harness(snapshot([candidate('a')], null));
  await ui.flushSave();
  assert.equal(saves(ui).length, 0);
  assert.ok(ui.find(node => node.children.includes('setupHint')));
  assert.equal(ui.label('defaultCandidate · a').props.checked, false);
  ui.label('defaultCandidate · a').props.onChange();
  await ui.flushSave();
  assert.deepEqual(saves(ui)[0].payload.args.default, route('a'));
  ui.dispose();
});

test('the communication-log UI stays removed', async () => {
  const source = await readFile(path.join(here, '..', 'client.js'), 'utf8');
  for (const marker of ['LogList', 'sessionLabel', 'sc-tabs', 'sc-log', '通信日志', 'Communication log', "api('logs'"]) {
    assert.ok(!source.includes(marker), `client.js must not reference removed log UI: ${marker}`);
  }
});
