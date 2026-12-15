import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSubagentDefaultsService,
  initialSubagentDefaultsRecord,
  legacySubagentEffort,
  seedLegacySubagentEffort,
} from '../subagent-defaults.js';

function createStore(initial = initialSubagentDefaultsRecord()) {
  let value = structuredClone(initial);
  return {
    get: () => structuredClone(value),
    set: async next => { value = structuredClone(next); },
  };
}

function createHarness() {
  const state = {
    route: { provider: 'demo', model: 'fast' },
    catalog: {
      groups: [{
        id: 'demo',
        name: 'Demo',
        models: [
          {
            id: 'fast',
            name: 'Fast',
            reasoning: {
              efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
              defaultEffort: 'high',
            },
          },
          {
            id: 'slow',
            name: 'Slow',
            reasoning: {
              efforts: [{ id: 'high', name: 'High' }],
              defaultEffort: 'high',
            },
          },
        ],
      }],
      failures: [],
    },
    settingsOps: [],
    descriptions: 0,
  };
  const settings = {
    async mutate(ns, ops) {
      state.settingsOps.push({ ns, ops });
      if (ops[0].op === 'set') state.route = ops[0].value;
      else state.route = null;
    },
    describe() {
      state.descriptions += 1;
      return [];
    },
  };
  const ctx = {
    get(name) {
      if (name === 'modelController') {
        return { async catalog() { return structuredClone(state.catalog); } };
      }
      if (name === 'subagentModelSelection') {
        return { defaultRoute: () => (state.route ? { ...state.route } : undefined) };
      }
      if (name === 'settings') return settings;
      return undefined;
    },
  };
  return { state, ctx, settings };
}

test('legacy effort migrates once and conflicting preset values are not invented', async () => {
  const overrides = {
    standard: [{
      id: 'tool-subagent',
      config: { agentOptions: { provider: 'demo', model: 'fast', reasoningEffort: 'max' } },
    }],
    ptc: [{
      id: 'tool-subagent',
      config: { agentOptions: { reasoningEffort: 'max' } },
    }],
  };
  assert.equal(legacySubagentEffort(overrides), 'max');
  assert.equal(legacySubagentEffort({
    standard: [{ id: 'tool-subagent', config: { agentOptions: { reasoningEffort: 'max' } } }],
    ptc: [{ id: 'tool-subagent', config: { agentOptions: { reasoningEffort: 'high' } } }],
  }), undefined);

  const store = createStore();
  assert.deepEqual(await seedLegacySubagentEffort(store, overrides), { migrated: true, effort: 'max' });
  assert.equal(store.get().reasoningEffort, 'max');
  assert.equal(store.get().revision, 1);
  assert.deepEqual(await seedLegacySubagentEffort(store, overrides), { migrated: false });
  assert.equal(store.get().revision, 1);
});

test('the service reads the official default and saves model and effort together', async () => {
  const { state, ctx } = createHarness();
  const store = createStore();
  let refreshes = 0;
  const service = createSubagentDefaultsService({
    ctx,
    store,
    refresh: async () => { refreshes += 1; },
  });

  const initial = await service.getSnapshot();
  assert.deepEqual(initial.model, {
    provider: 'demo',
    model: 'fast',
    providerName: 'Demo',
    modelName: 'Fast',
    available: true,
  });
  assert.equal(initial.configuredEffort, null);
  assert.equal(initial.effectiveEffort, null);
  assert.deepEqual(initial.efforts.map(effort => effort.id), ['low', 'high']);
  assert.equal(initial.defaultEffort, 'high');

  const saved = await service.save({
    provider: 'demo',
    model: 'slow',
    reasoningEffort: 'high',
  });
  assert.equal(saved.changed, true);
  assert.equal(saved.model.model, 'slow');
  assert.equal(saved.configuredEffort, 'high');
  assert.equal(saved.effectiveEffort, 'high');
  assert.equal(refreshes, 1);
  assert.equal(state.descriptions, 1);
  assert.deepEqual(state.settingsOps, [{
    ns: 'subagent-model-selection-settings',
    ops: [{ op: 'set', path: ['defaultModel'], value: { provider: 'demo', model: 'slow' } }],
  }]);
  assert.equal(store.get().reasoningEffort, 'high');
  assert.deepEqual(service.resolveToolDefaults(), {
    provider: 'demo',
    model: 'slow',
    reasoningEffort: 'high',
  });

  await assert.rejects(
    service.save({ provider: 'demo', model: 'slow', reasoningEffort: 'max' }),
    error => error.code === 'agent-control-center/effort-unsupported',
  );

  const cleared = await service.save({
    provider: null,
    model: null,
    reasoningEffort: null,
  });
  assert.equal(cleared.changed, true);
  assert.equal(cleared.model, null);
  assert.equal(cleared.configuredEffort, null);
  assert.equal(state.route, null);
  assert.equal(store.get().reasoningEffort, null);
  assert.deepEqual(state.settingsOps.at(-1), {
    ns: 'subagent-model-selection-settings',
    ops: [{ op: 'unset', path: ['defaultModel'] }],
  });
  assert.equal(service.resolveToolDefaults(), undefined);
});

test('the service rejects an unadvertised replacement model but preserves an already saved route', async () => {
  const { state, ctx } = createHarness();
  const store = createStore();
  const service = createSubagentDefaultsService({ ctx, store });

  await assert.rejects(
    service.save({ provider: 'demo', model: 'missing', reasoningEffort: null }),
    error => error.code === 'agent-control-center/model-unavailable',
  );

  state.route = { provider: 'demo', model: 'missing' };
  const preserved = await service.save({ provider: 'demo', model: 'missing', reasoningEffort: null });
  assert.equal(preserved.model.model, 'missing');
  assert.equal(preserved.model.available, false);
});
