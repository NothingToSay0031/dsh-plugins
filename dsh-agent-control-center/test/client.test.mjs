import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

async function loadClient(fetchImpl) {
  const source = await readFile(path.join(here, '..', 'client.js'), 'utf8');
  let loaded;
  const context = {
    window: {
      __ModuleLoader__: {
        load(value) {
          loaded = value;
        },
      },
      location: { href: 'http://127.0.0.1:8155/' },
    },
    document: { baseURI: 'http://127.0.0.1:8155/' },
    navigator: { language: 'zh-CN' },
    console: { log() {}, error() {} },
    URL,
    AbortController,
    AbortSignal,
    fetch: fetchImpl || (async () => ({ ok: false, status: 500, json: async () => ({}) })),
  };
  vm.runInNewContext(source, context, { filename: 'client.js' });
  return { source, loaded };
}

function fakeReact(states = []) {
  let index = 0;
  return {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children };
    },
    useState(initial) {
      const value = index < states.length
        ? states[index]
        : (typeof initial === 'function' ? initial() : initial);
      index += 1;
      return [value, () => {}];
    },
    useEffect() {},
    useRef: value => ({ current: value }),
    useCallback: callback => callback,
    useId: () => "test-id",
  };
}

function fakeRequire(react) {
  return name => {
    if (name === 'react') return react;
    if (name === '@deepseek-ai/dsh-client-ui-primitives') {
      return {
        IconCompactOutlineRegular: function IconCompactOutlineRegular() { return null; },
        MenuItemButton: function MenuItemButton() { return null; },
      };
    }
    throw new Error(`unexpected require: ${name}`);
  };
}

function textOf(node) {
  if (node === null || node === undefined) return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(textOf);
  return textOf(node.children);
}

function locale() {
  return {
    register(ns, dicts) {
      assert.equal(ns, 'agentControlCenter');
      assert.equal(typeof dicts.zh.tab, 'string');
      assert.equal(typeof dicts.en.tab, 'string');
      assert.match(dicts.zh.prunerNote, /tool-result-pruner/);
      assert.match(dicts.en.prunerNote, /tool-result-pruner/);
      assert.match(dicts.zh.prunerNote, /disabled: true/);
      assert.match(dicts.en.prunerNote, /disabled: true/);
      return () => {};
    },
    bind(ns) {
      assert.equal(ns, 'agentControlCenter');
      return key => (key === 'tab' ? '压缩点' : key);
    },
  };
}

function fakeContext(registrations, panel, options = {}) {
  const withLocale = options.withLocale !== false;
  return {
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId: panel.activePanelId ?? null }) },
      selectPanel(id) { panel.selected = id; },
    },
    get(name) {
      return name === 'locale' && withLocale ? locale() : undefined;
    },
    effect(callback) {
      const cleanup = callback();
      return () => cleanup?.();
    },
    slots: {
      inject(name, callback) {
        assert.ok(name === 'main' || name === 'sidebar.panellist.actions');
        callback();
      },
      register(options, component) {
        registrations.push({ options, component });
        return () => {};
      },
    },
  };
}


function nodes(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { node.forEach(item => nodes(item, predicate, out)); return out; }
  if (predicate(node)) out.push(node);
  nodes(node.children, predicate, out); return out;
}
const byType = (node, type) => nodes(node, item => item.type === type);
const byFunction = (node, name) => nodes(node, item => typeof item.type === 'function' && item.type.name === name);
const text = node => textOf(node).join(' ');
const tick = () => new Promise(resolve => setImmediate(resolve));
const FAST = { provider: 'demo', model: 'fast' };
const DEEP = { provider: 'demo', model: 'deep' };
const MODELS = [
  { ...FAST, name: 'Fast', providerName: 'Demo', available: true, efforts: [{ id: 'low', name: 'Low' }, { id: 'max', name: 'Maximum' }, { id: 'high', name: 'High' }] },
  { ...DEEP, name: 'Deep', providerName: 'Demo', available: true, efforts: [] },
];
const TIER = { ...FAST, allowedEfforts: ['low', 'max', 'high'], reasoningEffort: 'max' };
const SNAPSHOT = { settings: { version: 2, revision: 2, default: FAST, tiers: [TIER] }, models: MODELS, failures: [] };
const COMPACTION = { models: [{ ...FAST, name: 'Fast', providerName: 'Demo', window: 100000, compactAtTokens: 60000, enabled: true }], global: { retainTokens: 30000, headroomTokens: 8192, summarizerMaxTokens: 20000 }, presets: [{ id: 'standard' }] };

function hookReact() {
  let active, index;
  const react = {
    Fragment: 'fragment',
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(initial) {
      const owner = active, i = index++;
      if (!(i in owner.values)) owner.values[i] = typeof initial === 'function' ? initial() : initial;
      return [owner.values[i], value => { owner.values[i] = typeof value === 'function' ? value(owner.values[i]) : value; }];
    },
    useRef(initial) { const i = index++; return active.values[i] ||= { current: initial }; },
    useCallback(fn, deps) {
      const i = index++, prior = active.values[i];
      if (prior && deps.every((value, n) => value === prior.deps[n])) return prior.fn;
      active.values[i] = { fn, deps }; return fn;
    },
    useEffect(fn, deps) {
      const owner = active, i = index++, prior = owner.values[i];
      if (!prior || !deps || deps.some((value, n) => value !== prior.deps[n])) {
        owner.effects.push(() => { prior?.cleanup?.(); owner.values[i] = { deps, cleanup: fn() }; });
      }
    },
    useId: () => 'test-id',
  };
  return { react, mount(element) {
    const owner = { values: [], effects: [], element };
    owner.render = () => { active = owner; index = 0; owner.tree = owner.element.type(owner.element.props); owner.effects.splice(0).forEach(fn => fn()); return owner.tree; };
    owner.render(); return owner;
  } };
}
async function app(fetchImpl) {
  const { loaded, source } = await loadClient(fetchImpl);
  const hooks = hookReact();
  const plugin = loaded.factory(fakeRequire(hooks.react)), registrations = [];
  plugin.apply(fakeContext(registrations, {}, { withLocale: false }));
  const root = hooks.mount(registrations.find(entry => entry.options.name === 'main').component({}));
  const compaction = hooks.mount(byFunction(root.tree, 'CompactionPage')[0]);
  const router = hooks.mount(byFunction(root.tree, 'RouterPage')[0]);
  await tick(); compaction.render(); router.render(); root.render();
  const render = () => {
    root.render();
    compaction.element = byFunction(root.tree, 'CompactionPage')[0]; router.element = byFunction(root.tree, 'RouterPage')[0];
    compaction.render(); router.render(); root.render();
  };
  return { root, compaction, router, render, hooks, source, registrations };
}
function server(calls, saveResponse = { ok: true, compaction: { changed: true, models: [], presets: ['standard'] }, routing: SNAPSHOT }) {
  return async (url, options = {}) => {
    const pathname = new URL(url).pathname;
    const body = options.body && JSON.parse(options.body);
    calls.push({ pathname, options, body });
    let value;
    if (pathname === '/api/agent-control-center/compaction') value = COMPACTION;
    else if (pathname === '/api/agent-control-center/routing') {
      assert.equal(body.method, 'agent-control-center/routing');
      value = { type: 'server-response', rpcId: body.rpcId, result: { ok: true, value: SNAPSHOT } };
    }
    else value = saveResponse;
    return { ok: value.ok !== false, status: value.ok === false ? 409 : 200, json: async () => value };
  };
}

test('one page renders both editors and only one save without tabs', async () => {
  const a = await app(server([]));
  const { loaded } = await loadClient();
  assert.equal(loaded.id, '@local/dsh-agent-control-center');
  const registrations = [];
  loaded.factory(fakeRequire(fakeReact())).apply(fakeContext(registrations, {}));
  assert.equal(registrations.find(entry => entry.options.name === 'main').options.key, 'agent-control-center');
  assert.equal(byFunction(a.root.tree, 'CompactionPage').length, 1);
  assert.equal(byFunction(a.root.tree, 'RouterPage').length, 1);
  assert.equal(nodes(a.root.tree, item => item.props.role === 'tablist' || item.props.role === 'tabpanel').length, 0);
  assert.equal(byType(a.root.tree, 'button').length, 1);
  assert.match(text(a.root.tree), /保存全部设置/);
  assert.equal(byType(a.root.tree, 'button')[0].props.disabled, false);
  assert.equal(a.source.split('__ModuleLoader__.load(').length - 1, 1);
  assert.match(text(a.compaction.tree), /关闭勾选预设中已有的工具结果剪枝/);
  assert.match(text(a.compaction.tree), /原生子代理工具迁移到代理调度台/);
  assert.equal(byType(a.compaction.tree, 'button').some(item => /保存/.test(text(item))), false);
  assert.equal(byType(a.router.tree, 'button').some(item => /保存/.test(text(item))), false);
});

test('unchanged valid routing still permits migration: one combined POST with full fields', async () => {
  const calls = [], a = await app(server(calls));
  await byType(a.root.tree, 'button')[0].props.onClick();
  a.render();
  const saves = calls.filter(call => call.pathname === '/api/agent-control-center');
  assert.equal(saves.length, 1);
  assert.deepEqual(saves[0].body.routing, { revision: 2, default: FAST, tiers: [TIER] });
  assert.deepEqual(saves[0].body.compaction, { models: [{ ...FAST, enabled: true, compactAtTokens: 60000 }], presets: ['standard'], dropUndeclared: false, retainTokens: 30000, headroomTokens: 8192, summarizerMaxTokens: 20000 });
  assert.match(text(a.root.tree), /全部设置已保存/);
  assert.equal(calls.some(call => call.pathname === '/api/agent-control-center/routing' && call.body.payload.method === 'save'), false);
});

test('candidate efforts use named catalog entries, protect default checkbox and restrict default selector', async () => {
  const a = await app(server([]));
  const effort = byFunction(a.router.tree, 'EffortSelect')[0];
  const mounted = a.hooks.mount(effort);
  const checks = byType(mounted.tree, 'input');
  assert.equal(checks.length, 3);
  assert.equal(checks[1].props.disabled, true);
  checks[1].props.onChange({ target: { checked: false } });
  checks[0].props.onChange({ target: { checked: false } });
  a.router.render();
  const updated = a.hooks.mount(byFunction(a.router.tree, 'EffortSelect')[0]);
  assert.deepEqual(byType(updated.tree, 'option').map(item => item.props.value), ['max', 'high']);
  assert.match(text(updated.tree), /Maximum/);
  assert.equal(byFunction(a.router.tree, 'EffortSelect').length, 1);
  const defaults = byFunction(a.router.tree, 'ModelSelect').find(item => item.props.id.endsWith('-default-model'));
  assert.deepEqual(Array.from(defaults.props.models, item => item.model), ['fast']);
  assert.equal(byType(a.router.tree, 'button').find(item => item.props['aria-label']?.startsWith('删除')).props.disabled, true);
});

test('adding no-effort candidate emits empty allowlist and no effort, duplicate is blocked', async () => {
  const a = await app(server([]));
  byFunction(a.router.tree, 'ModelSelect').find(item => item.props.id.endsWith('-candidate')).props.onChange(DEEP);
  a.router.render();
  byType(a.router.tree, 'button').find(item => text(item) === '添加到末尾').props.onClick();
  a.router.render(); a.root.render();
  const effort = byFunction(a.router.tree, 'EffortSelect')[1];
  assert.equal(effort.props.selection.reasoningEffort, undefined);
  assert.deepEqual(Array.from(effort.props.selection.allowedEfforts), []);
  assert.equal(byType(a.router.tree, 'button').find(item => text(item) === '添加到末尾').props.disabled, true);
});

test('busy disables both editors and duplicate submissions', async () => {
  let release;
  const handler = server([]), a = await app(async (url, options) => {
    if (new URL(url).pathname === '/api/agent-control-center') await new Promise(resolve => { release = resolve; });
    return handler(url, options);
  });
  const button = byType(a.root.tree, 'button')[0];
  const pending = button.props.onClick();
  a.render();
  assert.equal(byType(a.root.tree, 'button')[0].props.disabled, true);
  assert.equal(byType(a.compaction.tree, 'fieldset')[0].props.disabled, true);
  assert.equal(byFunction(a.router.tree, 'EffortSelect')[0].props.disabled, true);
  await button.props.onClick(); release(); await pending;
});

test('partial errors preserve drafts, surface partial data and never claim all success', async () => {
  const a = await app(server([], { ok: false, error: { code: 'REFRESH_FAILED', message: 'Catalog refresh failed' }, partial: { compactionSaved: true, routingSaved: true } }));
  const effort = a.hooks.mount(byFunction(a.router.tree, 'EffortSelect')[0]);
  byType(effort.tree, 'select')[0].props.onChange({ target: { value: 'high' } });
  a.router.render();
  await byType(a.root.tree, 'button')[0].props.onClick(); a.render();
  assert.match(text(a.root.tree), /部分设置可能已保存/);
  assert.match(text(a.root.tree), /REFRESH_FAILED/);
  assert.match(text(a.root.tree), /routingSaved/);
  assert.doesNotMatch(text(a.root.tree), /全部设置已保存/);
  assert.equal(byType(a.root.tree, 'button')[0].props.disabled, true);
  assert.equal(byFunction(a.router.tree, 'EffortSelect')[0].props.selection.reasoningEffort, 'high');
});

test('routing dirty reload asks confirmation and does not silently replace draft', async () => {
  const a = await app(server([]));
  const effort = a.hooks.mount(byFunction(a.router.tree, 'EffortSelect')[0]);
  byType(effort.tree, 'select')[0].props.onChange({ target: { value: 'high' } });
  a.router.render();
  byType(a.router.tree, 'button').find(item => text(item) === '重新加载').props.onClick();
  a.router.render();
  assert.match(text(a.router.tree), /放弃未保存的更改/);
  assert.equal(byFunction(a.router.tree, 'EffortSelect')[0].props.selection.reasoningEffort, 'high');
});


test('legacy v1 snapshots migrate effort catalog and preserve route-only default', async () => {
  const handler = server([]);
  const a = await app(async (url, options) => {
    if (new URL(url).pathname !== '/api/agent-control-center/routing') return handler(url, options);
    const body = JSON.parse(options.body);
    return { ok: true, json: async () => ({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value: { ...SNAPSHOT, settings: { version: 1, revision: 1, default: { ...FAST, reasoningEffort: 'low' }, tiers: [FAST, FAST] } } } }) };
  });
  assert.equal(byType(a.root.tree, 'button')[0].props.disabled, false);
  const tiers = byFunction(a.router.tree, 'EffortSelect');
  assert.equal(tiers.length, 1);
  assert.equal(tiers[0].props.selection.reasoningEffort, 'low');
  assert.deepEqual(Array.from(tiers[0].props.selection.allowedEfforts), ['low']);
  const defaults = byFunction(a.router.tree, 'ModelSelect').find(item => item.props.id.endsWith('-default-model'));
  assert.equal(defaults.props.selection.reasoningEffort, undefined);
});

test('new candidates select max regardless of catalog ordering; unknown efforts use last', async () => {
  for (const [efforts, expected] of [[[{ id: 'max' }, { id: 'low' }], 'max'], [[{ id: 'alpha' }, { id: 'omega' }], 'omega']]) {
    const handler = server([]);
    const model = { ...DEEP, name: 'Deep', providerName: 'Demo', available: true, efforts };
    const a = await app(async (url, options) => {
      if (new URL(url).pathname !== '/api/agent-control-center/routing') return handler(url, options);
      const body = JSON.parse(options.body);
      return { ok: true, json: async () => ({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value: { ...SNAPSHOT, models: [MODELS[0], model] } } }) };
    });
    byFunction(a.router.tree, 'ModelSelect').find(item => item.props.id.endsWith('-candidate')).props.onChange(DEEP);
    a.router.render();
    byType(a.router.tree, 'button').find(item => text(item) === '添加到末尾').props.onClick();
    a.router.render();
    const selection = byFunction(a.router.tree, 'EffortSelect')[1].props.selection;
    assert.equal(selection.reasoningEffort, expected);
    assert.deepEqual(Array.from(selection.allowedEfforts), efforts.map(item => item.id));
  }
});
