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
    fetch: fetchImpl || (async () => ({ ok: false, status: 500, json: async () => ({}) })),
  };
  vm.runInNewContext(source, context, { filename: 'client.js' });
  return { source, loaded };
}

function fakeReact() {
  return {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children };
    },
    useState(initial) {
      const value = typeof initial === 'function' ? initial() : initial;
      return [value, () => {}];
    },
    useEffect() {},
    useRef: value => ({ current: value }),
    useCallback: callback => callback,
  };
}

function fakeRequire(react) {
  return name => {
    if (name === 'react') return react;
    throw new Error(`unexpected require: ${name}`);
  };
}

function textOf(node) {
  if (node === null || node === undefined) return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(textOf);
  return textOf(node.children);
}

function fakeContext(registrations, panel, options = {}) {
  const withLocale = options.withLocale !== false;
  return {
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId: panel.activePanelId ?? null }) },
      selectPanel(id) { panel.selected = id; },
    },
    get(name) {
      if (name !== 'locale' || !withLocale) return undefined;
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
          return key => (key === 'tab' ? '代理调度台' : key);
        },
      };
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
  };
  return { react, mount(element) {
    const owner = { values: [], effects: [], element };
    owner.render = () => {
      active = owner; index = 0;
      owner.tree = owner.element.type(owner.element.props);
      owner.effects.splice(0).forEach(fn => fn());
      return owner.tree;
    };
    owner.render(); return owner;
  } };
}

const COMPACTION = {
  models: [{
    provider: 'demo', providerName: 'Demo', model: 'fast', name: 'Fast',
    window: 100000, compactAtTokens: 60000, enabled: true,
  }],
  global: { retainTokens: 30000, headroomTokens: 8192, summarizerMaxTokens: 20000, summarizerUnlimited: false },
  presets: [{ id: 'standard', name: 'Standard', managed: true, upstream: true }],
  selectedPresets: ['standard'],
  revision: 0,
  legacyPresetRows: [],
};

const SUBAGENT = {
  ok: true,
  model: { provider: 'demo', model: 'fast', providerName: 'Demo', modelName: 'Fast', available: true },
  configuredEffort: 'high',
  effectiveEffort: 'high',
  efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
  defaultEffort: 'high',
  catalog: {
    groups: [{
      id: 'demo',
      name: 'Demo',
      models: [{
        id: 'fast',
        name: 'Fast',
        reasoning: {
          efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
          defaultEffort: 'high',
        },
      }],
    }],
    failures: [],
  },
  revision: 1,
};

function ok(value) {
  return { ok: true, status: 200, json: async () => value };
}
function failure(message, status = 500) {
  return {
    ok: false,
    status,
    json: async () => ({ ok: false, error: { code: 'TEST_FAILURE', message } }),
  };
}

function server(calls, options = {}) {
  let reads = 0;
  return async (url, request = {}) => {
    const pathname = new URL(url).pathname;
    const method = request.method || 'GET';
    const body = request.body ? JSON.parse(request.body) : undefined;
    calls.push({ pathname, method, body });
    if (pathname === '/api/agent-control-center/compaction' && method === 'GET') {
      reads += 1;
      if (options.failRead && reads > 1) return failure('read unavailable', 503);
      return ok(options.compaction ?? COMPACTION);
    }
    if (pathname === '/api/agent-control-center/compaction' && method === 'POST') {
      if (options.failSave) return failure('save unavailable', 500);
      return ok(options.saveResult ?? { ok: true, changed: true, models: [], presets: ['standard'] });
    }
    if (pathname === '/api/agent-control-center/subagent-defaults' && method === 'GET') {
      return ok(options.subagent ?? SUBAGENT);
    }
    if (pathname === '/api/agent-control-center/subagent-defaults' && method === 'POST') {
      if (options.failSubagentSave) return failure('subagent save unavailable', 500);
      return ok(options.subagentSave ?? {
        ...SUBAGENT,
        changed: true,
        configuredEffort: body?.reasoningEffort ?? null,
        effectiveEffort: body?.reasoningEffort ?? null,
      });
    }
    return failure('not found', 404);
  };
}

async function app(fetchImpl) {
  const { loaded, source } = await loadClient(fetchImpl);
  const hooks = hookReact();
  const plugin = loaded.factory(fakeRequire(hooks.react));
  const registrations = [];
  plugin.apply(fakeContext(registrations, {}, { withLocale: false }));
  const root = hooks.mount(registrations.find(entry => entry.options.name === 'main').component({}));
  const compaction = hooks.mount(byFunction(root.tree, 'CompactionPage')[0]);
  const render = () => {
    for (let i = 0; i < 3; i += 1) {
      root.render();
      compaction.element = byFunction(root.tree, 'CompactionPage')[0];
      compaction.render();
    }
    root.render();
  };
  await tick();
  render();
  return { root, compaction, render, hooks, source, registrations };
}

async function subagentApp(fetchImpl) {
  const { loaded, source } = await loadClient(fetchImpl);
  const hooks = hookReact();
  const plugin = loaded.factory(fakeRequire(hooks.react));
  const registrations = [];
  plugin.apply(fakeContext(registrations, {}, { withLocale: false }));
  const entry = registrations.find(item => item.options.name === 'main');
  assert.ok(entry, 'settings page is registered');
  const root = hooks.mount(entry.component({}));
  await tick();
  root.render();
  const section = hooks.mount(byFunction(root.tree, 'SubagentSection')[0]);
  await tick();
  section.render();
  root.render();
  return { root, section, hooks, source, registrations };
}

function modelInput(scope) {
  return byType(scope, 'input').find(item => item.props.value === '60000'
    || item.props.value === '65000'
    || item.props.value === '70000');
}

function compactionSave(a) {
  return byType(a.compaction.tree, 'button').find(item => /保存/.test(text(item)));
}

test('sidebar launcher uses a plain menu row, SVG icon and native menu keyboard semantics', async () => {
  for (const current of [false, true]) {
    const { loaded } = await loadClient();
    const registrations = [], events = [];
    const ctx = fakeContext(registrations, { activePanelId: current ? 'agent-control-center' : null }, { withLocale: false });
    ctx.layout.selectPanel = id => events.push(`open:${id}`);
    loaded.factory(fakeRequire(fakeReact())).apply(ctx);
    const registration = registrations.find(entry => entry.options.name === 'sidebar.panellist.actions');
    const entry = registration.component({ onDismiss: () => events.push('dismiss') });
    const row = entry.type(entry.props);
    const button = byType(row, 'button')[0];
    assert.equal(button.props.role, 'menuitem');
    assert.equal(button.props.className, 'acc-sidebar-menu-item');
    assert.equal(button.props.style, undefined, 'menu entry does not inherit page button borders or selected fill');
    assert.equal(button.props['aria-current'], current ? 'page' : undefined);
    assert.match(text(button), /代理调度台/);
    assert.doesNotMatch(text(button), /≡/);
    assert.equal(byType(button, 'svg').length, 1);
    assert.equal(byType(button, 'svg')[0].props['aria-hidden'], true);
    assert.match(text(byType(row, 'style')[0]), /\.acc-sidebar-menu-item:focus-visible/);
    button.props.onClick();
    assert.deepEqual(events, ['dismiss', 'open:agent-control-center']);
  }
});

test('one sidebar entry opens one page with compaction and subagent sections', async () => {
  const a = await app(server([]));
  const { loaded } = await loadClient();
  assert.equal(loaded.id, '@local/dsh-agent-control-center');
  const registrations = [];
  loaded.factory(fakeRequire(fakeReact())).apply(fakeContext(registrations, {}));
  assert.deepEqual(
    registrations.filter(entry => entry.options.name === 'main').map(entry => entry.options.key),
    ['agent-control-center'],
  );
  assert.deepEqual(
    registrations.filter(entry => entry.options.name === 'sidebar.panellist.actions').map(entry => entry.options.id),
    ['agent-control-center'],
  );
  assert.equal(byType(a.root.tree, 'button').length, 0);
  assert.equal(byFunction(a.root.tree, 'CompactionPage').length, 1);
  assert.equal(byFunction(a.root.tree, 'SubagentSection').length, 1);
  assert.equal(byFunction(a.root.tree, 'RouterPage').length, 0);
  assert.equal(nodes(a.root.tree, item => item.props.role === 'tablist' || item.props.role === 'tabpanel').length, 0);
  assert.match(text(a.root.tree), /代理调度台/);
  const save = compactionSave(a);
  assert.ok(save);
  assert.equal(save.props.disabled, false);
  assert.equal(a.source.split('__ModuleLoader__.load(').length - 1, 1);
  assert.doesNotMatch(a.source, /RouterPage|agent-control-center\/routing|agent-control-center-subagent|能力排序/);
  assert.match(a.source, /agent-control-center\/subagent-defaults/);
  assert.match(text(a.compaction.tree), /压缩设置/);
  assert.match(text(a.compaction.tree), /工具结果剪枝/);
  assert.doesNotMatch(text(a.compaction.tree), /子代理路由/);
});

test('save posts the full compaction payload once and reloads the snapshot', async () => {
  const calls = [];
  const a = await app(server(calls));
  await compactionSave(a).props.onClick();
  a.render();
  const saves = calls.filter(call => call.method === 'POST');
  assert.equal(saves.length, 1);
  assert.equal(saves[0].pathname, '/api/agent-control-center/compaction');
  assert.deepEqual(saves[0].body, {
    models: [{ provider: 'demo', model: 'fast', enabled: true, compactAtTokens: 60000 }],
    presets: ['standard'],
    retainTokens: 30000,
    headroomTokens: 8192,
    summarizerMaxTokens: 20000,
  });
  assert.equal(calls.filter(call => call.method === 'GET').length, 2);
  assert.equal(calls.some(call => call.pathname !== '/api/agent-control-center/compaction'), false);
  assert.match(text(a.compaction.tree), /压缩设置已保存/);
});

test('large result tables resolve names linearly and distinguish slashes in provider/model pairs', async () => {
  let reads = 0;
  const models = Array.from({ length: 400 }, (_, i) => ({
    ...COMPACTION.models[0], get provider() { reads++; return i === 0 ? 'a/b' : 'a'; },
    model: i === 0 ? 'c' : i === 1 ? 'b/c' : `id-${i}`, name: `display-${i}`,
  }));
  const result = models.map(({ provider, model }) => ({ provider, model, targetTokens: 60000, actualTokens: 60000 })).reverse();
  const a = await app(server([], { compaction: { ...COMPACTION, models }, saveResult: { ok: true, models: result } }));
  await compactionSave(a).props.onClick();
  reads = 0;
  a.compaction.render();
  assert.ok(reads <= models.length, `snapshot provider lookups: ${reads}`);
  const rows = byType(byType(a.compaction.tree, 'table')[1], 'tr');
  assert.match(text(rows.at(-1)), /display-0 · a\/b/);
  assert.match(text(rows.at(-2)), /display-1 · a/);
  assert.notEqual(rows.at(-1).props.key, rows.at(-2).props.key);
});

test('a failed save keeps the edited draft and can be retried', async () => {
  const calls = [];
  const a = await app(server(calls, { failSave: true }));
  modelInput(a.compaction.tree).props.onChange({ target: { value: '65000' } });
  a.render();
  await compactionSave(a).props.onClick();
  a.render();
  assert.match(text(a.compaction.tree), /保存或刷新未完成/);
  assert.match(text(a.compaction.tree), /save unavailable/);
  assert.equal(modelInput(a.compaction.tree).props.value, '65000');
  assert.equal(compactionSave(a).props.disabled, false);
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});

test('a successful save with failed reload preserves the draft and reports it', async () => {
  const calls = [];
  const a = await app(server(calls, { failRead: true }));
  modelInput(a.compaction.tree).props.onChange({ target: { value: '65000' } });
  a.render();
  await compactionSave(a).props.onClick();
  a.render();
  assert.match(text(a.compaction.tree), /REFRESH_FAILED/);
  assert.match(text(a.compaction.tree), /保存或刷新未完成/);
  assert.equal(modelInput(a.compaction.tree).props.value, '65000');
  assert.equal(compactionSave(a).props.disabled, true);
  assert.match(text(a.compaction.tree), /仍显示上次成功读取的配置/);
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});

test('compaction dirty reload confirms and failed reload keeps the editable draft', async () => {
  const calls = [];
  const a = await app(server(calls, { failRead: true }));
  modelInput(a.compaction.tree).props.onChange({ target: { value: '65000' } });
  a.render();
  await byType(a.compaction.tree, 'button').find(item => text(item) === '重新读取').props.onClick();
  a.render();
  assert.match(text(a.compaction.tree), /放弃未保存的更改/);
  assert.match(text(a.compaction.tree), /当前草稿将被服务器最新配置替换/);
  await byType(a.compaction.tree, 'button').find(item => text(item) === '放弃更改并重新加载').props.onClick();
  a.render();
  assert.equal(modelInput(a.compaction.tree).props.value, '65000');
  assert.match(text(a.compaction.tree), /仍显示上次成功读取的配置/);
  assert.equal(calls.filter(call => call.method === 'POST').length, 0);
});

test('the editor is disabled while saving and duplicate submissions are ignored', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const calls = [];
  const handler = server(calls);
  const a = await app(async (url, request = {}) => {
    if (new URL(url).pathname === '/api/agent-control-center/compaction' && request.method === 'POST') await gate;
    return handler(url, request);
  });
  const button = () => compactionSave(a);
  const pending = button().props.onClick();
  a.render();
  assert.equal(button().props.disabled, true);
  assert.equal(byType(a.compaction.tree, 'fieldset')[0].props.disabled, true);
  await button().props.onClick();
  assert.equal(calls.filter(call => call.method === 'POST').length, 0);
  release();
  await pending;
  a.render();
  assert.equal(button().props.disabled, false);
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});

test('the subagent section loads the official model and saves the plugin-supplied effort', async () => {
  const calls = [];
  const a = await subagentApp(server(calls));
  const selects = byType(a.section.tree, 'select');
  assert.equal(selects.length, 2);
  assert.equal(selects[0].props.value, JSON.stringify(['demo', 'fast']));
  assert.equal(selects[1].props.value, 'high');
  assert.match(text(a.section.tree), /subagent_fork/);

  selects[1].props.onChange({ target: { value: 'low' } });
  a.section.render();
  const save = byType(a.section.tree, 'button').find(button => /保存/.test(text(button)));
  assert.ok(save);
  await save.props.onClick();
  a.section.render();

  const posts = calls.filter(call => call.method === 'POST');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].pathname, '/api/agent-control-center/subagent-defaults');
  assert.deepEqual(posts[0].body, {
    provider: 'demo',
    model: 'fast',
    reasoningEffort: 'low',
  });
  assert.match(text(a.section.tree), /Subagent 默认设置已保存/);
});
