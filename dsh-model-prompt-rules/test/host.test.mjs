/**
 * Host-half integration test.
 *
 * `apply` is exercised against a stand-in context that implements only the
 * members the plugin documents using: `systemPrompt.section`,
 * `systemPrompt.getSectionOrder`, `on`, `get`, `inject`, `effect` and
 * `fiber.entry`. Nothing here talks to a real Harness install, so the test proves
 * the plugin's own wiring and its use of those contracts, not the contracts
 * themselves.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ENTRY_ID, ROUTE_PATH, apply, Config, sectionName } from '../index.js';

/** A stable reference holding one config field, as a volatile field resolves. */
function box(holder) {
  return { get: () => holder.value };
}

/** The order the running release publishes for each first-party section. */
const ANCHORS = {
  HARNESS_IDENTITY: -1000,
  DEPLOYMENT_PERSONA_PREFIX: 0,
  PLAN_POLICY: 500,
  HARNESS_SOURCE: 10_000,
  DEPLOYMENT_PERSONA_SUFFIX: 10_200,
};

function createHarness(options = {}) {
  const sections = [];
  const routes = [];
  const listeners = new Map();
  const effects = [];
  const edits = [];
  const entry = { options: { id: ENTRY_ID, config: {} } };
  const services = {
    connection: { fetch: { register(route) { routes.push(route); return async () => {}; } } },
    configEditor: {
      entries: () => [entry],
      async edit(target, change) {
        const next = change(target.options.config);
        edits.push(next);
        target.options.config = next;
      },
    },
    ...(options.llm === undefined ? {} : { llm: options.llm }),
    ...(options.presets === undefined ? {} : { agentPresets: options.presets }),
  };
  const ctx = {
    fiber: { entry },
    systemPrompt: {
      section(section) {
        sections.push(section);
        return () => {
          const at = sections.indexOf(section);
          if (at >= 0) sections.splice(at, 1);
        };
      },
      getSectionOrder(name) {
        if (options.refuseSectionOrder === true) throw new Error(`unknown section order ${name}`);
        const value = ANCHORS[name];
        if (value === undefined) throw new Error(`unknown section order ${name}`);
        return value;
      },
    },
    on(name, listener) {
      const list = listeners.get(name) ?? [];
      list.push(listener);
      listeners.set(name, list);
      return () => {};
    },
    effect(body) {
      const dispose = body();
      if (typeof dispose === 'function') effects.push(dispose);
      return () => {};
    },
    get: name => services[name],
    inject(names, callback) {
      callback({ get: ctx.get, effect: ctx.effect });
    },
  };
  const emit = (name) => {
    for (const listener of listeners.get(name) ?? []) listener();
  };
  return { ctx, sections, routes, emit, edits, entry, editCount: () => edits.length };
}

/** Build the config row as the schema resolves it: every field a volatile reference. */
function liveConfig(initial) {
  const state = {
    enabled: { value: initial.enabled },
    rules: { value: initial.rules },
  };
  return {
    config: { enabled: box(state.enabled), rules: box(state.rules) },
    state,
  };
}

const RULE = {
  id: 'gpt-direct',
  label: 'GPT 直接结论',
  enabled: true,
  position: 'afterPersona',
  field: 'model',
  match: 'contains',
  pattern: 'gpt',
  ignoreCase: true,
  text: '直接给结论，不要堆砌免责。',
};
const DEEPSEEK = {
  id: 'ds',
  label: '',
  enabled: true,
  position: 'last',
  field: 'model',
  match: 'contains',
  pattern: 'deepseek',
  ignoreCase: true,
  text: '不要注入到 deepseek。',
};

const sectionOf = (harness, id) => harness.sections.find(section => section.name === sectionName(id));
const GPT_CALL = { modelSelection: { provider: 'magpie', model: 'codemaker/gpt-6-luna-hc-yd' } };

test('the schema resolves every field to a volatile reference', () => {
  const resolved = Config['~standard'].validate({ enabled: true, rules: [{ pattern: 'gpt' }] });
  assert.equal(resolved.issues, undefined);
  for (const key of ['enabled', 'rules']) {
    assert.equal(typeof resolved.value[key].get, 'function', `${key} should resolve to a reference`);
  }
  assert.equal(resolved.value.enabled.get(), true);
  // A row written before positions existed still resolves to the documented default.
  const [rule] = resolved.value.rules.get();
  assert.equal(rule.position, 'afterPersona');
  assert.equal(rule.order, 100);
});

test('each rule owns one section, placed at its own point', () => {
  const harness = createHarness();
  const live = liveConfig({ enabled: true, rules: [RULE, DEEPSEEK, { ...RULE, id: 'custom', position: 'custom', order: 250 }] });
  apply(harness.ctx, live.config);

  assert.equal(harness.sections.length, 3);
  const gpt = sectionOf(harness, 'gpt-direct');
  assert.equal(gpt.name, sectionName('gpt-direct'));
  // Half a step past the persona prefix, so it sits between the first-party sections.
  assert.equal(gpt.order, ANCHORS.DEPLOYMENT_PERSONA_PREFIX + 0.5);
  // Rule text is literal prose: an unregistered `{{name}}` must never reach the
  // prompt-variable resolver, which fails the whole model call when it sees one.
  assert.equal(gpt.interpolate, false);
  assert.equal(sectionOf(harness, 'ds').order, ANCHORS.DEPLOYMENT_PERSONA_SUFFIX + 0.5 + 1 * 0.001);
  // A custom number is used exactly as configured.
  assert.equal(sectionOf(harness, 'custom').order, 250);
});

test('a section carries only its own rule, and nothing when the rule does not match', () => {
  const harness = createHarness();
  const live = liveConfig({ enabled: true, rules: [RULE, DEEPSEEK] });
  apply(harness.ctx, live.config);
  const gpt = sectionOf(harness, 'gpt-direct');
  const deepseek = sectionOf(harness, 'ds');

  assert.equal(gpt.text(GPT_CALL), RULE.text);
  assert.equal(gpt.text({ agent: { options: { provider: 'magpie', model: 'gpt-5' } } }), RULE.text);
  assert.equal(gpt.text({ modelSelection: { provider: 'magpie', model: 'codemaker/deepseek-flash' } }), '');
  // No resolved route at all (diagnostics assembly): nothing is injected.
  assert.equal(gpt.text({}), '');
  assert.equal(deepseek.text({ modelSelection: { provider: 'magpie', model: 'codemaker/deepseek-flash' } }), DEEPSEEK.text);
  assert.equal(deepseek.text(GPT_CALL), '');
});

test('the master switch suppresses every section without touching the config', () => {
  const harness = createHarness();
  const live = liveConfig({ enabled: true, rules: [RULE] });
  apply(harness.ctx, live.config);
  const gpt = sectionOf(harness, 'gpt-direct');
  assert.equal(gpt.text(GPT_CALL), RULE.text);
  live.state.enabled.value = false;
  assert.equal(gpt.text(GPT_CALL), '');
});

test('rules sharing one point keep list order through the order number', () => {
  const harness = createHarness();
  const live = liveConfig({ enabled: true, rules: [RULE, { ...RULE, id: 'second', text: '第二段。' }] });
  apply(harness.ctx, live.config);
  const first = sectionOf(harness, 'gpt-direct');
  const second = sectionOf(harness, 'second');
  assert.ok(first.order < second.order);
  assert.equal(first.text(GPT_CALL), RULE.text);
  assert.equal(second.text(GPT_CALL), '第二段。');
});

test('a save, an added rule and a removed rule each reconcile the registered sections', () => {
  const harness = createHarness();
  const live = liveConfig({ enabled: true, rules: [RULE] });
  apply(harness.ctx, live.config);
  assert.equal(harness.sections.length, 1);

  // A rule whose order changed is re-registered at the new number.
  live.state.rules.value = [{ ...RULE, position: 'last' }];
  harness.emit('loader/volatile-update');
  assert.equal(harness.sections.length, 1);
  assert.equal(sectionOf(harness, 'gpt-direct').order, ANCHORS.DEPLOYMENT_PERSONA_SUFFIX + 0.5);

  // A text edit alone must not re-register, but the section picks up the new text.
  const before = sectionOf(harness, 'gpt-direct');
  live.state.rules.value = [{ ...RULE, position: 'last', text: '改过的文本' }];
  harness.emit('loader/volatile-update');
  assert.equal(sectionOf(harness, 'gpt-direct'), before);
  assert.equal(before.text(GPT_CALL), '改过的文本');

  // Added rules get their own section; removed rules lose theirs.
  live.state.rules.value = [{ ...RULE, position: 'last' }, { ...DEEPSEEK }];
  harness.emit('loader/volatile-update');
  assert.equal(harness.sections.length, 2);
  live.state.rules.value = [];
  harness.emit('loader/volatile-update');
  assert.equal(harness.sections.length, 0);
});

test('a service that refuses a section-order name falls back to the shipped numbers', () => {
  const harness = createHarness({ refuseSectionOrder: true });
  const live = liveConfig({ enabled: true, rules: [RULE] });
  apply(harness.ctx, live.config);
  assert.equal(sectionOf(harness, 'gpt-direct').order, 0.5);
});

test('the route answers read, preview and models', async () => {
  const harness = createHarness({
    llm: {
      listProviders: () => [{ id: 'magpie', name: 'Magpie' }],
      listModels: async () => [{ id: 'gpt-6', name: 'gpt-6' }],
    },
  });
  const live = liveConfig({ enabled: true, rules: [RULE] });
  apply(harness.ctx, live.config);
  assert.equal(harness.routes.length, 1);
  const route = harness.routes[0];
  assert.equal(route.path, ROUTE_PATH);
  assert.deepEqual(route.methods, ['POST']);

  const post = async (body) => {
    const response = await route.fetch(new Request('http://localhost/api/model-prompt-rules', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));
    return { status: response.status, body: await response.json() };
  };

  const read = await post({ action: 'read' });
  assert.equal(read.status, 200);
  assert.equal(read.body.value.enabled, true);
  assert.equal(read.body.value.defaultPosition, 'afterPersona');
  assert.deepEqual(read.body.value.positions.map(point => point.id), ['first', 'afterPersona', 'afterPlan', 'afterTools', 'last']);
  assert.equal(read.body.value.rules[0].id, 'gpt-direct');

  const preview = await post({ action: 'preview', model: 'codemaker/gpt-6-luna', provider: 'magpie' });
  assert.deepEqual(preview.body.value.matched, [{
    id: 'gpt-direct',
    label: 'GPT 直接结论',
    position: 'afterPersona',
    order: ANCHORS.DEPLOYMENT_PERSONA_PREFIX + 0.5,
    text: RULE.text,
  }]);

  // A draft in the request wins over the stored rules, so the page can test unsaved edits.
  const draft = await post({ action: 'preview', model: 'gpt-5', provider: 'p', rules: [{ ...RULE, text: '草稿文本' }] });
  assert.equal(draft.body.value.matched[0].text, '草稿文本');

  const models = await post({ action: 'models' });
  assert.deepEqual(models.body.value.models, [{ provider: 'magpie', providerName: 'Magpie', model: 'gpt-6', name: 'gpt-6' }]);

  const unknown = await post({ action: 'nope' });
  assert.equal(unknown.status, 400);

  const broken = await route.fetch(new Request('http://localhost/x', { method: 'POST', body: 'not json' }));
  assert.equal(broken.status, 400);
});

test('saving validates and writes the accepted row through the config editor', async () => {
  const harness = createHarness();
  const live = liveConfig({ enabled: true, rules: [] });
  apply(harness.ctx, live.config);
  const route = harness.routes[0];
  const post = async (body) => {
    const response = await route.fetch(new Request('http://localhost/api/model-prompt-rules', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    return { status: response.status, body: await response.json() };
  };

  const rejected = await post({ action: 'save', config: { enabled: true, rules: [{ match: 'regex', pattern: '(' }] } });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.error.code, 'rule-entry/regex');
  assert.equal(harness.editCount(), 0);

  const saved = await post({ action: 'save', config: { enabled: false, rules: [RULE] } });
  assert.equal(saved.status, 200);
  assert.equal(harness.editCount(), 1);
  // Exactly the accepted fields: no stale top-level `order` from an older release.
  assert.deepEqual(harness.edits[0], { enabled: false, rules: [{ ...RULE, order: 100 }] });
  assert.deepEqual(saved.body.value, { enabled: false, rules: [{ ...RULE, order: 100 }], positions: saved.body.value.positions, bounds: saved.body.value.bounds });
});

test('the route is absent without a connection, and the injection still works', () => {
  const harness = createHarness();
  harness.ctx.get = () => undefined;
  const live = liveConfig({ enabled: true, rules: [RULE] });
  apply(harness.ctx, live.config);
  assert.equal(harness.routes.length, 0);
  assert.equal(sectionOf(harness, 'gpt-direct').text(GPT_CALL), RULE.text);
});

test('the snapshot names the presets whose complete prompt would drop the injection', async () => {
  const presets = {
    async list() {
      return [
        { id: 'preset-standard', name: 'Standard', config: { id: 'standard', plugins: [{ id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'hi' } }] } },
        { id: 'preset-minimal', name: 'Minimal', config: { id: 'minimal', plugins: [{ id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'hi', complete: true } }] } },
        { id: 'preset-other', name: 'Other', config: { id: 'other', plugins: [{ id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'hi', complete: false } }] } },
        { id: 'preset-plain', name: 'Plain', config: { id: 'plain' } },
      ];
    },
  };
  const harness = createHarness({ presets });
  const live = liveConfig({ enabled: true, rules: [RULE] });
  apply(harness.ctx, live.config);
  const route = harness.routes[0];
  const response = await route.fetch(new Request('http://localhost/api/model-prompt-rules', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'read' }),
  }));
  const body = await response.json();
  assert.deepEqual(body.value.completePromptPresets, [{ id: 'minimal' }]);
});

test('a preset registry that cannot list presets leaves the page working', async () => {
  const harness = createHarness({ presets: { async list() { throw new Error('registry down'); } } });
  const live = liveConfig({ enabled: true, rules: [RULE] });
  apply(harness.ctx, live.config);
  const route = harness.routes[0];
  const response = await route.fetch(new Request('http://localhost/api/model-prompt-rules', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'read' }),
  }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).value.completePromptPresets, undefined);
});
