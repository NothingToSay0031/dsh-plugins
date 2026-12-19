import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCompactionService } from '../compaction/runtime.js';
import { TargetError } from '../compaction/domain.js';
import {
  LEGACY_MARKER,
  migrateLegacySettings,
  readLegacyPresetRows,
  readLegacySettings,
} from '../compaction/legacy.js';
import { findPluginRow, createPresetHost } from '../preset-runtime.js';
import {
  PROFILE_PATCH_TEXT,
  createFakeCompactionStore,
  createFakePresetService,
  upstreamPresets,
} from './support.mjs';

async function fixture({ upstream = upstreamPresets(), legacyHome = '' } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'compaction-runtime-'));
  const profileDir = path.join(root, 'profiles', 'desktop');
  const home = path.join(root, 'home');
  await mkdir(profileDir, { recursive: true });
  await mkdir(home, { recursive: true });
  const profilePatchPath = path.join(profileDir, 'cordis.patch.yml');
  const homePatchPath = path.join(home, 'cordis.patch.yml');
  await writeFile(profilePatchPath, PROFILE_PATCH_TEXT, 'utf8');
  if (legacyHome) await writeFile(homePatchPath, legacyHome, 'utf8');
  const service = createFakePresetService();
  const store = createFakeCompactionStore();
  const host = createPresetHost({
    agentPresets: service,
    upstreamReader: () => upstream,
    overrides: {},
  });
  const settings = createCompactionService({
    store,
    presetHost: host,
    presetService: service,
    upstreamReader: () => upstream,
    profilePatchPath,
    presetOverrides: {},
    legacyRowReader: async () => {
      try {
        return await readLegacyPresetRows({ profilePatchPath, homePatchPath });
      } catch {
        return [];
      }
    },
  });
  await host.sync(store.get());
  return { root, profileDir, home, profilePatchPath, homePatchPath, service, store, host, settings, upstream };
}

function body(snapshot, overrides = {}) {
  return {
    models: snapshot.models.map(model => ({
      provider: model.provider,
      model: model.model,
      enabled: true,
      compactAtTokens: model.compactAtTokens,
    })),
    presets: snapshot.selectedPresets,
    retainTokens: snapshot.global.retainTokens,
    headroomTokens: snapshot.global.headroomTokens,
    summarizerMaxTokens: snapshot.global.summarizerMaxTokens,
    ...overrides,
  };
}

function legacyRow(id, config) {
  return `- id: preset-${id}
  config:
    id: ${id}
    plugins:
      - id: compaction
        name: cordis:group
        group: true
        config:
          ${LEGACY_MARKER}
          - id: compaction-basic
            config:
              thresholdRatio: ${config.thresholdRatio}
              headroomTokens: ${config.headroomTokens}
              maxTokens: ${config.maxTokens}
              retainTokens: ${config.retainTokens}
              modelPolicies: []
`;
}

const LEGACY_CONFIG = {
  thresholdRatio: 0.42,
  headroomTokens: 2048,
  maxTokens: 12000,
  retainTokens: 16000,
};
const LEGACY_HOME = legacyRow('standard', LEGACY_CONFIG) + legacyRow('ptc', LEGACY_CONFIG);

test('snapshot reads the plugin store and proposes every managed preset without writing files', async () => {
  const f = await fixture();
  const before = await readFile(f.profilePatchPath, 'utf8');
  const snapshot = await f.settings.getSnapshot();
  assert.equal(snapshot.revision, 0);
  assert.deepEqual(snapshot.selectedPresets, ['standard', 'chat', 'ptc', 'minimal', 'cordis']);
  assert.equal(snapshot.presets.length, 5);
  assert.ok(snapshot.presets.every(preset => preset.upstream === true));
  assert.ok(snapshot.presets.every(preset => preset.managed === true));
  assert.equal(snapshot.global.retainTokens, 30000);
  assert.equal(snapshot.global.headroomTokens, 8192);
  assert.equal(snapshot.global.summarizerMaxTokens, 20000);
  assert.equal(snapshot.models[0].model, 'model-a');
  assert.deepEqual(snapshot.legacyPresetRows, []);
  assert.equal(f.store.writes(), 0);
  assert.equal(await readFile(f.profilePatchPath, 'utf8'), before);
  assert.deepEqual(await readdir(f.home), []);
});

test('validateOnly checks without writing, save writes only the plugin store, and a repeated save is a no-op', async () => {
  const f = await fixture();
  const snapshot = await f.settings.getSnapshot();
  const input = body(snapshot);
  const profileBefore = await readFile(f.profilePatchPath, 'utf8');
  const validated = await f.settings.applyTargets(input, { validateOnly: true });
  assert.deepEqual(validated, { ok: true, validated: true, changed: true });
  assert.equal(f.store.writes(), 0);
  assert.equal((await f.settings.getSnapshot()).revision, 0);
  assert.equal(await readFile(f.profilePatchPath, 'utf8'), profileBefore);
  assert.deepEqual(await readdir(f.home), []);

  const saved = await f.settings.applyTargets(input);
  assert.equal(saved.ok, true);
  assert.equal(saved.changed, true);
  const record = f.store.get();
  assert.equal(record.revision, 1);
  assert.deepEqual(record.presets, ['standard', 'chat', 'ptc', 'minimal', 'cordis']);
  assert.equal(record.config.retainTokens, 30000);
  assert.equal(record.config.headroomTokens, 8192);
  assert.equal(record.config.maxTokens, 20000);
  assert.equal(record.config.modelPolicies.length, 1);
  assert.equal(record.config.modelPolicies[0].model, 'model-a');
  assert.equal(f.store.writes(), 1);
  assert.equal(await readFile(f.profilePatchPath, 'utf8'), profileBefore);
  assert.deepEqual(await readdir(f.home), []);

  const standard = f.service.definitions.get('standard');
  assert.equal(findPluginRow(standard.plugins, 'tool-result-pruner').disabled, true);
  assert.equal(findPluginRow(standard.plugins, 'tool-subagent').name, '@deepseek-ai/dsh-tool-subagent');
  assert.equal(findPluginRow(standard.plugins, 'compaction-basic').config.maxTokens, 20000);

  const same = await f.settings.applyTargets(input);
  assert.equal(same.changed, false);
  assert.equal(f.store.writes(), 1);
  assert.equal((await f.settings.getSnapshot()).revision, 1);
});

test('preset selection applies settings only to checked presets and keeps the rest upstream', async () => {
  const f = await fixture();
  const snapshot = await f.settings.getSnapshot();
  const saved = await f.settings.applyTargets(body(snapshot, { presets: ['standard'] }));
  assert.equal(saved.changed, true);
  assert.deepEqual(f.store.get().presets, ['standard']);
  const standard = f.service.definitions.get('standard');
  const chat = f.service.definitions.get('chat');
  assert.equal(findPluginRow(standard.plugins, 'tool-result-pruner').disabled, true);
  assert.equal(findPluginRow(chat.plugins, 'tool-result-pruner'), undefined);
  assert.equal(findPluginRow(chat.plugins, 'tool-subagent').name, '@deepseek-ai/dsh-tool-subagent');
  assert.equal(findPluginRow(chat.plugins, 'compaction-basic').config, undefined);
  assert.equal(findPluginRow(standard.plugins, 'tool-subagent').name, '@deepseek-ai/dsh-tool-subagent');
});

test('an unchanged save re-registers current upstream names, order, and plugins', async () => {
  const f = await fixture({
    upstream: upstreamPresets({
      standard: {
        extraPlugins: [{ id: 'tool-office', name: '@deepseek-ai/dsh-tool-office' }],
      },
    }),
  });
  const snapshot = await f.settings.getSnapshot();
  const input = body(snapshot);
  await f.settings.applyTargets(input);
  assert.equal(f.service.definitions.get('standard').name, 'standard preset');
  assert.equal(findPluginRow(f.service.definitions.get('standard').plugins, 'tool-office').name, '@deepseek-ai/dsh-tool-office');

  const standard = f.upstream.find(preset => preset.id === 'standard');
  standard.config.name = 'Renamed standard';
  standard.config.order = 77;
  standard.config.plugins = standard.config.plugins.map(row => (
    row.id === 'tool-office'
      ? { ...row, id: 'tool-document', name: '@deepseek-ai/dsh-tool-document' }
      : row
  ));
  const saved = await f.settings.applyTargets(input);
  assert.equal(saved.changed, false);
  assert.equal(f.store.writes(), 1);
  const definition = f.service.definitions.get('standard');
  assert.equal(definition.name, 'Renamed standard');
  assert.equal(definition.order, 77);
  assert.equal(findPluginRow(definition.plugins, 'tool-document').name, '@deepseek-ai/dsh-tool-document');
  assert.equal(findPluginRow(definition.plugins, 'tool-office'), undefined);
});

test('an unknown preset fails before any write', async () => {
  const f = await fixture();
  const snapshot = await f.settings.getSnapshot();
  await assert.rejects(
    f.settings.applyTargets(body(snapshot, { presets: ['standard', 'unknown'] })),
    error => error instanceof TargetError && /unknown/.test(error.message),
  );
  assert.equal(f.store.writes(), 0);
  assert.equal(f.store.get().revision, 0);
});

test('legacy generated rows migrate into the store once and stay out of the user files', async () => {
  const f = await fixture({ legacyHome: LEGACY_HOME });
  const homeBefore = await readFile(f.homePatchPath, 'utf8');
  const rows = await readLegacyPresetRows({
    profilePatchPath: f.profilePatchPath,
    homePatchPath: f.homePatchPath,
  });
  assert.deepEqual(rows.map(row => row.presetId), ['standard', 'ptc']);
  const legacy = await readLegacySettings({
    profilePatchPath: f.profilePatchPath,
    homePatchPath: f.homePatchPath,
  });
  assert.deepEqual(legacy.selected, ['standard', 'ptc']);
  assert.equal(legacy.config.thresholdRatio, 0.42);

  const migrated = await migrateLegacySettings(f.store, {
    profilePatchPath: f.profilePatchPath,
    homePatchPath: f.homePatchPath,
  });
  assert.equal(migrated.migrated, true);
  const record = f.store.get();
  assert.equal(record.revision, 1);
  assert.deepEqual(record.presets, ['standard', 'ptc']);
  assert.equal(record.config.retainTokens, 16000);
  assert.equal(record.config.maxTokens, 12000);

  const again = await migrateLegacySettings(f.store, {
    profilePatchPath: f.profilePatchPath,
    homePatchPath: f.homePatchPath,
  });
  assert.equal(again.migrated, false);
  assert.equal(f.store.writes(), 1);
  assert.equal(await readFile(f.homePatchPath, 'utf8'), homeBefore);

  const snapshot = await f.settings.getSnapshot();
  assert.deepEqual(snapshot.legacyPresetRows, ['standard', 'ptc']);
  assert.equal(snapshot.selectedPresets[0], 'standard');
  assert.equal(snapshot.selectedPresets[1], 'ptc');
});

test('a generated row without the marker is not treated as plugin-owned legacy state', async () => {
  const f = await fixture({
    legacyHome: legacyRow('standard', LEGACY_CONFIG).replace(LEGACY_MARKER, '# user comment'),
  });
  assert.deepEqual(await readLegacyPresetRows({
    profilePatchPath: f.profilePatchPath,
    homePatchPath: f.homePatchPath,
  }), []);
  assert.equal(await readLegacySettings({
    profilePatchPath: f.profilePatchPath,
    homePatchPath: f.homePatchPath,
  }), null);
  const migrated = await migrateLegacySettings(f.store, {
    profilePatchPath: f.profilePatchPath,
    homePatchPath: f.homePatchPath,
  });
  assert.equal(migrated, null);
  assert.equal(f.store.writes(), 0);
});

test('migration still validates malformed YAML when there is no legacy marker', async () => {
  const f = await fixture({ legacyHome: '- id: preset-standard\n  config: [missing\n' });
  await assert.rejects(migrateLegacySettings(f.store, f), { code: 'agent-control-center/patch-parse' });
  assert.equal(f.store.writes(), 0);
});

test('legacy scan respects exact headers, first occurrence, row boundaries and home precedence', async () => {
  const ordinary = id => legacyRow(id, LEGACY_CONFIG).replace(LEGACY_MARKER, '# ordinary');
  const home = [
    ordinary('minimal'), legacyRow('minimal', LEGACY_CONFIG),
    legacyRow('standard', { ...LEGACY_CONFIG, thresholdRatio: 0.55 }), ordinary('standard'),
    ordinary('chat'), `- id: unrelated\n  ${LEGACY_MARKER}\n`,
    legacyRow('cordis', LEGACY_CONFIG).replace('preset-cordis', 'preset-cordis # user'),
  ].join('').replaceAll('\n', '\r\n');
  const f = await fixture({ legacyHome: home });
  await writeFile(f.profilePatchPath, LEGACY_HOME, 'utf8');
  const rows = await readLegacyPresetRows(f);
  assert.deepEqual(rows.map(row => [row.presetId, row.layer]), [['standard', 'home'], ['ptc', 'profile']]);
  assert.equal((await readLegacySettings(f)).config.thresholdRatio, 0.55);
});

test('large layers without markers and with one marked preset keep the same migration result', async () => {
  const f = await fixture();
  const large = Array.from({ length: 600 }, (_, i) => `- id: preset-user-${i}\n  config: {}\n`).join('');
  await writeFile(f.profilePatchPath, large, 'utf8');
  assert.deepEqual(await readLegacyPresetRows(f), []);
  await writeFile(f.profilePatchPath, large + legacyRow('ptc', LEGACY_CONFIG), 'utf8');
  const rows = await readLegacyPresetRows(f);
  assert.deepEqual(rows.map(row => row.rowId), ['preset-ptc']);
});
