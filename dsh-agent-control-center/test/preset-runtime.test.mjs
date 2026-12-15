import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MANAGED_PRESET_IDS,
  createPresetHost,
  derivePresetDefinition,
  derivePresetPlugins,
  findPluginRow,
} from '../preset-runtime.js';
import { createFakePresetService, upstreamPreset, upstreamPresets } from './support.mjs';

const SETTINGS = {
  version: 1,
  revision: 1,
  presets: ['standard', 'ptc', 'minimal', 'chat', 'cordis'],
  config: {
    thresholdRatio: 0.5,
    headroomTokens: 4096,
    maxTokens: 30000,
    retainTokens: 20000,
    modelPolicies: [{ provider: 'demo', model: 'model-a', thresholdRatio: 0.5 }],
  },
};

test('unselected presets stay an untouched clone of the current upstream declaration', () => {
  const preset = upstreamPreset('standard', {
    compactionConfig: { thresholdRatio: 0.2, retainRatio: 0.1, custom: 'keep' },
  });
  const definition = derivePresetDefinition(preset, { settings: { ...SETTINGS, presets: [] }, overrides: {} });
  assert.deepEqual(definition.plugins, preset.config.plugins);
  assert.notEqual(definition.plugins, preset.config.plugins);
  assert.equal(definition.order, preset.config.order);
  const pruner = findPluginRow(definition.plugins, 'tool-result-pruner');
  assert.equal(pruner.disabled, undefined);
  const tool = findPluginRow(definition.plugins, 'tool-subagent');
  assert.equal(tool.name, '@deepseek-ai/dsh-tool-subagent');
});

test('selected presets apply compaction and disable the pruner', () => {
  const preset = upstreamPreset('standard', {
    compactionConfig: { thresholdRatio: 0.2, retainRatio: 0.1, custom: 'keep' },
  });
  const definition = derivePresetDefinition(preset, { settings: SETTINGS, overrides: {} });
  const basic = findPluginRow(definition.plugins, 'compaction-basic');
  assert.deepEqual(basic.config, {
    thresholdRatio: 0.5,
    headroomTokens: 4096,
    maxTokens: 30000,
    retainTokens: 20000,
    modelPolicies: [{ provider: 'demo', model: 'model-a', thresholdRatio: 0.5 }],
    custom: 'keep',
  });
  assert.equal(Object.hasOwn(basic.config, 'retainRatio'), false);
  assert.equal(findPluginRow(definition.plugins, 'tool-result-pruner').disabled, true);
  const tool = findPluginRow(definition.plugins, 'tool-subagent');
  assert.equal(tool.name, '@deepseek-ai/dsh-tool-subagent');
  assert.deepEqual(tool.config, {
    provider: 'spawn',
    toolName: 'subagent',
    modelSelection: true,
    modelDiscovery: true,
  });
});

test('declared presetOverrides are merged before compaction', () => {
  const preset = upstreamPreset('standard');
  const overrides = {
    standard: [
      {
        id: 'tool-subagent',
        config: { modelSelection: false, agentOptions: { approval: 'never' } },
      },
      { id: 'tool-custom', name: 'demo:custom', config: { enabled: true } },
    ],
  };
  const definition = derivePresetDefinition(preset, { settings: SETTINGS, overrides });
  const tool = findPluginRow(definition.plugins, 'tool-subagent');
  assert.equal(tool.name, '@deepseek-ai/dsh-tool-subagent');
  assert.deepEqual(tool.config, {
    provider: 'spawn',
    toolName: 'subagent',
    modelSelection: false,
    modelDiscovery: true,
    agentOptions: { approval: 'never' },
  });
  assert.deepEqual(findPluginRow(definition.plugins, 'tool-custom'), {
    id: 'tool-custom',
    name: 'demo:custom',
    config: { enabled: true },
  });
});

test('subagent defaults apply to every managed preset and only the official spawn tool', () => {
  const preset = upstreamPreset('standard', {
    extraPlugins: [{
      id: 'tool-subagent-fork',
      name: '@deepseek-ai/dsh-tool-subagent',
      config: { provider: 'fork', toolName: 'subagent_fork', modelSelection: false },
    }],
  });
  const subagentDefaults = { provider: 'demo', model: 'model-a', reasoningEffort: 'max' };
  const selected = derivePresetDefinition(preset, {
    settings: SETTINGS,
    overrides: {},
    subagentDefaults,
  });
  const spawn = findPluginRow(selected.plugins, 'tool-subagent');
  assert.deepEqual(spawn.config.agentOptions, subagentDefaults);
  assert.equal(spawn.config.modelSelection, true);
  assert.equal(spawn.config.modelDiscovery, true);
  assert.equal(findPluginRow(selected.plugins, 'tool-subagent-fork').config.agentOptions, undefined);
  assert.equal(findPluginRow(selected.plugins, 'tool-result-pruner').disabled, true);

  const unselected = derivePresetDefinition(preset, {
    settings: { ...SETTINGS, presets: [] },
    overrides: {},
    subagentDefaults,
  });
  assert.deepEqual(findPluginRow(unselected.plugins, 'tool-subagent').config.agentOptions, subagentDefaults);
  assert.equal(findPluginRow(unselected.plugins, 'tool-result-pruner').disabled, undefined);
});

test('subagent defaults merge with other tool options instead of replacing them', () => {
  const preset = upstreamPreset('standard');
  const definition = derivePresetDefinition(preset, {
    settings: SETTINGS,
    overrides: {
      standard: [{ id: 'tool-subagent', config: { agentOptions: { maxTokens: 1234 } } }],
    },
    subagentDefaults: { provider: 'demo', model: 'model-a', reasoningEffort: 'max' },
  });
  assert.deepEqual(findPluginRow(definition.plugins, 'tool-subagent').config.agentOptions, {
    maxTokens: 1234,
    provider: 'demo',
    model: 'model-a',
    reasoningEffort: 'max',
  });
});

test('metadata and plugin renames are taken from the declaration at derive time', () => {
  const before = derivePresetDefinition(upstreamPreset('standard', {
    name: 'Old name',
    order: 1,
    extraPlugins: [{ id: 'tool-office', name: '@deepseek-ai/dsh-tool-office' }],
  }), { settings: SETTINGS, overrides: {} });
  const after = derivePresetDefinition(upstreamPreset('standard', {
    name: 'New name',
    order: 9,
    extraPlugins: [{ id: 'tool-document', name: '@deepseek-ai/dsh-tool-document' }],
  }), { settings: SETTINGS, overrides: {} });
  assert.equal(before.name, 'Old name');
  assert.equal(before.order, 1);
  assert.equal(findPluginRow(before.plugins, 'tool-office').name, '@deepseek-ai/dsh-tool-office');
  assert.equal(after.name, 'New name');
  assert.equal(after.order, 9);
  assert.equal(findPluginRow(after.plugins, 'tool-document').name, '@deepseek-ai/dsh-tool-document');
  assert.equal(findPluginRow(after.plugins, 'tool-office'), undefined);
});

test('a selected preset without compaction-basic fails instead of silently dropping settings', () => {
  const preset = upstreamPreset('standard');
  preset.config.plugins = preset.config.plugins.filter(row => row.id !== 'compaction');
  assert.throws(
    () => derivePresetPlugins(preset.config.plugins, {
      presetId: 'standard',
      selected: true,
      overrides: {},
      compactionConfig: SETTINGS.config,
    }),
    error => error.code === 'agent-control-center/compaction-row-missing',
  );
});

test('preset host registers derived definitions, replaces them on sync, and disposes on unload', async () => {
  const service = createFakePresetService();
  const upstream = upstreamPresets();
  const host = createPresetHost({
    agentPresets: service,
    upstreamReader: () => upstream,
    overrides: {},
  });
  assert.equal(MANAGED_PRESET_IDS.length, 5);
  await host.sync(SETTINGS);
  assert.deepEqual([...service.definitions.keys()].sort(), [...MANAGED_PRESET_IDS].sort());
  assert.equal(findPluginRow(service.definitions.get('ptc').plugins, 'tool-result-pruner').disabled, true);
  assert.equal(findPluginRow(service.definitions.get('minimal').plugins, 'tool-subagent').name, '@deepseek-ai/dsh-tool-subagent');
  assert.deepEqual(host.registered().sort(), [...MANAGED_PRESET_IDS].sort());

  await host.sync({ ...SETTINGS, presets: ['ptc'] });
  assert.equal(findPluginRow(service.definitions.get('ptc').plugins, 'tool-result-pruner').disabled, true);
  assert.equal(findPluginRow(service.definitions.get('standard').plugins, 'tool-subagent').name, '@deepseek-ai/dsh-tool-subagent');
  assert.equal(service.definitions.size, MANAGED_PRESET_IDS.length);

  await host.dispose();
  assert.equal(service.definitions.size, 0);
  assert.deepEqual(host.registered(), []);
});

test('preset host applies resolved subagent defaults while registering presets', async () => {
  const service = createFakePresetService();
  const upstream = upstreamPresets();
  const host = createPresetHost({
    agentPresets: service,
    upstreamReader: () => upstream,
    overrides: {},
    subagentDefaultsReader: () => ({
      provider: 'demo',
      model: 'model-a',
      reasoningEffort: 'max',
    }),
  });
  await host.sync(SETTINGS);
  const definition = service.definitions.get('standard');
  assert.deepEqual(findPluginRow(definition.plugins, 'tool-subagent').config.agentOptions, {
    provider: 'demo',
    model: 'model-a',
    reasoningEffort: 'max',
  });
  await host.dispose();
});

test('preset host does not collide with a preset row re-enabled by another layer', async () => {
  const service = createFakePresetService();
  const upstream = upstreamPresets({
    ptc: { disabled: false },
  });
  const host = createPresetHost({
    agentPresets: service,
    upstreamReader: () => upstream,
    overrides: {},
  });
  await host.sync(SETTINGS);
  assert.equal(service.definitions.has('ptc'), false);
  assert.equal(service.definitions.has('standard'), true);
  assert.equal(service.definitions.size, MANAGED_PRESET_IDS.length - 1);
  await host.dispose();
});

test('preset host records a derivation failure and still registers the upstream fallback', async () => {
  const service = createFakePresetService();
  const preset = upstreamPreset('standard');
  preset.config.plugins = preset.config.plugins.filter(row => row.id !== 'compaction');
  const host = createPresetHost({
    agentPresets: service,
    upstreamReader: () => [preset],
    overrides: {},
  });
  await host.sync(SETTINGS);
  assert.match(host.errors().get('standard'), /compaction-basic/);
  assert.equal(service.definitions.has('standard'), true);
  assert.equal(findPluginRow(service.definitions.get('standard').plugins, 'tool-subagent').name, '@deepseek-ai/dsh-tool-subagent');
  await host.dispose();
});
