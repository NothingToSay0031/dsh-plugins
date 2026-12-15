// Compaction settings without user-file writes.
//
// The compaction values live in the plugin's own storage domain. Agent presets
// are derived from the current installed upstream declaration every time they
// are registered, so the plugin never persists a copy that an upgrade can make
// stale. The profile patch is read only to discover the llm-pi-ai model table.

import { readFile } from 'node:fs/promises';
import {
  fail, isRecord, buildSnapshotFromDocuments, normalizeRequest, buildNextConfig,
  verifyPresetConfigs, verifySnapshot, canonical, policyKey,
} from './domain.js';
import { parseDocuments } from './patch-document.js';
import { MANAGED_PRESET_IDS, derivePresetDefinition, findCompactionConfig } from '../preset-runtime.js';
import { DEFAULT_COMPACTION_CONFIG } from './settings-store.js';

function managedUpstream(upstream) {
  const map = new Map();
  for (const preset of upstream || []) {
    if (!preset || !MANAGED_PRESET_IDS.includes(preset.id)) continue;
    if (!isRecord(preset.config) || !Array.isArray(preset.config.plugins)) continue;
    if (!map.has(preset.id)) map.set(preset.id, preset);
  }
  return map;
}

function baselineConfig(upstreamMap) {
  const standard = upstreamMap.get('standard');
  const source = standard ? findCompactionConfig(standard.config.plugins) : null;
  const fallback = [...upstreamMap.values()]
    .map(preset => findCompactionConfig(preset.config.plugins))
    .find(config => isRecord(config));
  return {
    ...structuredClone(DEFAULT_COMPACTION_CONFIG),
    ...(isRecord(source) ? structuredClone(source) : isRecord(fallback) ? structuredClone(fallback) : {}),
  };
}

function effectiveSettings(record, upstreamMap) {
  const persisted = record.revision > 0;
  const selected = Array.isArray(record.presets)
    ? record.presets.filter(id => upstreamMap.has(id))
    : [];
  return {
    persisted,
    selected,
    config: persisted ? structuredClone(record.config) : baselineConfig(upstreamMap),
  };
}

function minimalStandardPlugins() {
  return [{
    id: 'compaction',
    name: 'cordis:group',
    group: true,
    config: [{
      id: 'compaction-basic',
      name: '@deepseek-ai/dsh-compaction-basic',
      config: structuredClone(DEFAULT_COMPACTION_CONFIG),
    }],
  }];
}

function snapshotModels(snapshot) {
  return snapshot.models.map(model => ({
    provider: model.provider,
    model: model.model,
    name: model.name,
    window: model.window,
    actualReserve: model.actualReserve,
    reserveTokens: model.actualReserve,
    reserveSource: model.reserveSource,
    enabled: model.enabled,
    compactAtTokens: model.compactAtTokens,
    thresholdRatio: model.thresholdRatio,
    efforts: model.efforts,
  }));
}

export function createCompactionService({
  store,
  presetHost,
  presetService,
  upstreamReader,
  profilePatchPath,
  presetOverrides,
  legacyRowReader,
}) {
  let queue = Promise.resolve();

  function enqueue(operation) {
    const run = queue.then(operation, operation);
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async function readProfileText() {
    try {
      return await readFile(profilePatchPath, 'utf8');
    } catch (error) {
      fail(`读取 profile patch 失败：${profilePatchPath}：${error instanceof Error ? error.message : String(error)}`, {
        code: 'agent-control-center/patch-read',
        profilePatchPath,
      });
    }
  }

  async function buildSnapshotFor(settings, upstreamMap, overrides = presetOverrides) {
    const profileDocs = parseDocuments(await readProfileText());
    const standard = upstreamMap.get('standard');
    let plugins;
    try {
      plugins = standard
        ? derivePresetDefinition(standard, {
          settings: { ...settings, presets: [...new Set([...settings.selected, 'standard'])] },
          overrides,
        }).plugins
        : minimalStandardPlugins();
    } catch {
      plugins = standard
        ? derivePresetDefinition(standard, {
          settings: { ...settings, presets: [...new Set([...settings.selected, 'standard'])] },
          overrides: undefined,
        }).plugins
        : minimalStandardPlugins();
    }
    const homeDocs = [{
      id: 'preset-standard',
      config: { id: 'standard', plugins },
    }];
    return buildSnapshotFromDocuments(profileDocs, homeDocs, {
      patchPath: null,
      profilePatchPath,
    });
  }

  function selectedDocs(settings, selected, upstreamMap, overrides = presetOverrides) {
    const docs = [];
    for (const presetId of selected) {
      const preset = upstreamMap.get(presetId);
      if (!preset) fail(`缺少 Agent 预设 ${presetId} 的上游声明`, { code: 'agent-control-center/preset-source', preset: presetId });
      let definition;
      try {
        definition = derivePresetDefinition(preset, {
          settings: { ...settings, presets: selected },
          overrides,
        });
      } catch (error) {
        fail(`预设 ${presetId} 无法应用当前设置：${error instanceof Error ? error.message : String(error)}`, {
          code: error?.code || 'agent-control-center/preset-derive',
          preset: presetId,
        });
      }
      docs.push({
        id: `preset-${presetId}`,
        config: {
          id: definition.id,
          ...(definition.name === undefined ? {} : { name: definition.name }),
          ...(definition.description === undefined ? {} : { description: definition.description }),
          ...(definition.order === undefined ? {} : { order: definition.order }),
          plugins: definition.plugins,
        },
      });
    }
    return docs;
  }

  function selectPresets(body, upstreamMap, currentSelected) {
    const known = new Set(upstreamMap.keys());
    if (known.size === 0) fail('当前没有可接管的 Agent 预设', { code: 'agent-control-center/no-presets' });
    let requested;
    if (Array.isArray(body.presets)) requested = body.presets;
    else if (currentSelected.length > 0) requested = currentSelected;
    else requested = [...known];
    const wanted = new Set();
    for (const raw of requested) {
      const id = typeof raw === 'string' ? raw.trim() : '';
      if (!id) fail('presets 中的预设 id 不能为空');
      if (!known.has(id)) fail(`未知 Agent 预设：${id}`, { preset: id });
      wanted.add(id);
    }
    // Keep a stable order from the current Host declaration. The selection is
    // a set; a checkbox toggled off and on again must not look like a change.
    const selected = [...known].filter(id => wanted.has(id));
    if (selected.length === 0) fail('至少选择一个 Agent 预设');
    return selected;
  }

  async function plan(body) {
    if (isRecord(body) && Object.hasOwn(body, 'subagentRoutes')) {
      fail('请通过子代理设置接口保存模型路由。', { code: 'agent-control-center/legacy-route-api' });
    }
    const record = store.get();
    const upstreamMap = managedUpstream(upstreamReader());
    const current = effectiveSettings(record, upstreamMap);
    const snapshot = await buildSnapshotFor(current, upstreamMap);
    const normalized = normalizeRequest(body, snapshot);
    const selected = selectPresets(body, upstreamMap, current.selected);
    const config = buildNextConfig(snapshot, normalized);
    const nextRecord = {
      version: 1,
      revision: record.revision,
      presets: selected,
      config,
    };
    const candidateSettings = { persisted: true, selected, config };
    const candidateSnapshot = await buildSnapshotFor(candidateSettings, upstreamMap);
    const docs = selectedDocs(candidateSettings, selected, upstreamMap);
    verifyPresetConfigs(docs, selected, normalized, candidateSnapshot);
    verifySnapshot(candidateSnapshot, normalized, '写入前候选校验');
    return { record, upstreamMap, current, snapshot, normalized, selected, config, nextRecord };
  }

  function result(planValue, afterSnapshot, changed) {
    const { normalized, selected } = planValue;
    const actualByKey = new Map(afterSnapshot.models.map(model => [policyKey(model.provider, model.model), model]));
    return {
      ok: true,
      changed,
      patchPath: null,
      backupPath: null,
      presets: selected,
      drift: [],
      restartRequired: false,
      restartNotice: '无需重启客户端，新建会话即可生效；已有会话沿用创建时的预设设置',
      global: {
        retainTokens: normalized.retainTokens,
        headroomTokens: normalized.headroomTokens,
        summarizerMaxTokens: normalized.summarizerMaxTokens,
        summarizerUnlimited: normalized.summarizerUnlimited,
      },
      models: normalized.rows.map(row => {
        const key = policyKey(row.provider, row.model);
        const actual = actualByKey.get(key);
        return {
          provider: row.provider,
          model: row.model,
          window: row.window,
          enabled: row.enabled,
          targetTokens: row.compactAtTokens,
          actualTokens: actual ? actual.compactAtTokens : row.compactAtTokens,
          thresholdRatio: row.thresholdRatio,
          reserveTokens: row.reserveTokens,
          actualReserve: row.actualReserve,
          reserveSource: row.reserveSource,
          retainTokens: row.retainTokens,
        };
      }),
      reserveNotes: normalized.reserveNotes,
    };
  }

  async function getSnapshot() {
    const record = store.get();
    const upstreamMap = managedUpstream(upstreamReader());
    const settings = effectiveSettings(record, upstreamMap);
    const snapshot = await buildSnapshotFor(settings, upstreamMap);
    let runtimeRows = new Map();
    let defaultId;
    try {
      const rows = await presetService.list();
      runtimeRows = new Map((rows || []).filter(row => row && typeof row.id === 'string').map(row => [row.id, row]));
    } catch {
      runtimeRows = new Map();
    }
    try {
      defaultId = (await presetService.resolve()).id;
    } catch {
      defaultId = undefined;
    }
    const runtimeErrors = presetHost.errors();
    const displaySelected = settings.persisted ? settings.selected : [...upstreamMap.keys()];
    const presets = [...upstreamMap.values()].map(preset => {
      const row = runtimeRows.get(preset.id);
      const config = preset.config;
      const managed = preset.disabled === true;
      const definition = {
        id: preset.id,
        ...(config.name === undefined ? {} : { name: config.name }),
        ...(config.description === undefined ? {} : { description: config.description }),
        ...(config.order === undefined ? {} : { order: config.order }),
        isDefault: preset.id === defaultId,
        upstream: true,
        managed,
        selected: displaySelected.includes(preset.id),
        ...(row?.broken ? { broken: row.broken } : {}),
        ...(runtimeErrors.has(preset.id)
          ? { error: runtimeErrors.get(preset.id) }
          : managed
            ? {}
            : { error: 'shipped preset row is enabled by the effective profile/home configuration' }),
      };
      return definition;
    });
    let legacyPresetRows = [];
    if (typeof legacyRowReader === 'function') {
      try {
        legacyPresetRows = (await legacyRowReader()).map(row => row.presetId);
      } catch {
        legacyPresetRows = [];
      }
    }
    return {
      presets,
      // Before the first save every usable preset is proposed, matching the
      // editor's default. A saved selection, including a migrated one, wins.
      selectedPresets: displaySelected,
      legacyPresetRows,
      revision: record.revision,
      fallbackRatio: snapshot.global.fallbackRatio,
      global: {
        retainTokens: snapshot.global.retainTokens,
        headroomTokens: snapshot.global.headroomTokens,
        summarizerMaxTokens: snapshot.global.summarizerMaxTokens,
        summarizerUnlimited: snapshot.global.summarizerUnlimited,
      },
      models: snapshotModels(snapshot),
    };
  }

  async function applyTargets(body, options = {}) {
    return enqueue(async () => {
      const planValue = await plan(body);
      const { record, current, upstreamMap, normalized, selected, config, nextRecord } = planValue;
      const samePresets = Array.isArray(record.presets)
        && record.presets.length === selected.length
        && record.presets.every(id => selected.includes(id));
      const same = record.revision > 0
        && JSON.stringify(canonical(record.config)) === JSON.stringify(canonical(config))
        && samePresets;
      if (options.validateOnly === true) {
        return { ok: true, validated: true, changed: !same };
      }
      const stored = same ? record : { ...nextRecord, revision: record.revision + 1 };
      let wrote = false;
      try {
        if (!same) {
          await store.set(stored);
          wrote = true;
        }
        await presetHost.sync(stored);
        const afterSnapshot = await buildSnapshotFor({
          persisted: true,
          selected,
          config,
        }, upstreamMap);
        verifySnapshot(afterSnapshot, normalized, '写入后回读校验');
        const docs = selectedDocs({ persisted: true, selected, config }, selected, upstreamMap);
        verifyPresetConfigs(docs, selected, normalized, afterSnapshot);
        return result(planValue, afterSnapshot, !same);
      } catch (error) {
        let rollback = 'not-needed';
        if (wrote) {
          try {
            await store.set(record);
            await presetHost.sync(record);
            rollback = 'restored';
          } catch {
            rollback = 'failed';
          }
        }
        const message = error instanceof Error ? error.message : String(error);
        fail(rollback === 'restored'
          ? `${message}；已恢复原设置`
          : rollback === 'failed'
            ? `${message}；恢复原设置失败，请重新读取后重试`
            : message, {
          code: error?.code || 'agent-control-center/save-failed',
          rollback,
        });
      }
      // `current` is intentionally read for symmetry with the old save path;
      // keeping it here documents that a no-op save still repairs runtime
      // registrations without rewriting stored settings.
      void current;
    });
  }

  return { getSnapshot, applyTargets };
}
