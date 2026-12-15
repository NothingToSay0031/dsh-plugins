// Runtime Agent presets owned by this plugin.
//
// DSH replaces a preset row's complete `config` on override, so a copy kept in
// a user patch becomes stale as soon as upstream renames a plugin, changes an
// order or adds a row. This module therefore never persists an upstream copy:
// the plugin bundle disables the shipped preset rows it owns and this Host code
// derives the current declarations from the installed upstream layer on every
// load and settings change. Unloading the plugin disposes these registrations,
// and removing its bundle restores the shipped rows.

import { applyPresetOverrides } from './compaction/patch-document.js';
import { SUBAGENT_TOOL_ID, SUBAGENT_TOOL_NAME } from './subagent-defaults.js';

export const MANAGED_PRESET_IDS = Object.freeze(['standard', 'chat', 'ptc', 'minimal', 'cordis']);
export const COMPACTION_BASIC_ID = 'compaction-basic';
export const TOOL_RESULT_PRUNER_ID = 'tool-result-pruner';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function visitRows(rows, visit) {
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    if (!isRecord(row)) continue;
    visit(row);
    if (row.group === true && Array.isArray(row.config)) visitRows(row.config, visit);
    else if (isRecord(row.config) && Array.isArray(row.config.plugins)) visitRows(row.config.plugins, visit);
  }
}

export function findPluginRow(rows, id) {
  let found;
  visitRows(rows, row => {
    if (!found && row.id === id) found = row;
  });
  return found;
}

/**
 * Apply the plugin's single subagent default to the official spawn tool.
 * This is intentionally separate from compaction's preset selection: the
 * default applies to every managed preset while compaction settings apply
 * only to the checked presets.
 * @param plugins - A detached preset plugin list.
 * @param defaults - Verified `{ provider, model, reasoningEffort }`.
 * @returns Whether an official spawn row was found and updated.
 */
export function applySubagentDefaults(plugins, defaults) {
  if (!isRecord(defaults)) return false;
  const { provider, model, reasoningEffort } = defaults;
  if (typeof provider !== 'string' || typeof model !== 'string'
    || typeof reasoningEffort !== 'string') return false;
  const row = findPluginRow(plugins, SUBAGENT_TOOL_ID);
  if (!row || row.name !== SUBAGENT_TOOL_NAME) return false;
  const config = isRecord(row.config) ? row.config : {};
  const agentOptions = isRecord(config.agentOptions) ? config.agentOptions : {};
  row.config = {
    ...config,
    agentOptions: {
      ...agentOptions,
      provider,
      model,
      reasoningEffort,
    },
  };
  return true;
}

export function findCompactionConfig(plugins) {
  const row = findPluginRow(plugins, COMPACTION_BASIC_ID);
  return isRecord(row?.config) ? row.config : null;
}

// The plugin writes absolute retention in tokens. An upstream row may use the
// mutually exclusive `retainRatio` form; the managed settings win, so that
// conflicting key is removed instead of producing an invalid compaction row.
export function mergeCompactionConfig(current, settings) {
  if (!isRecord(settings)) return isRecord(current) ? structuredClone(current) : {};
  const next = {
    ...(isRecord(current) ? structuredClone(current) : {}),
    ...structuredClone(settings),
  };
  if (Object.hasOwn(settings, 'retainTokens')) delete next.retainRatio;
  return next;
}

export function applyCompactionSettings(plugins, config) {
  let applied = false;
  visitRows(plugins, row => {
    if (row.id === COMPACTION_BASIC_ID) {
      row.config = mergeCompactionConfig(row.config, config);
      applied = true;
    }
    if (row.id === TOOL_RESULT_PRUNER_ID) row.disabled = true;
  });
  return applied;
}

export function overrideList(overrides, presetId) {
  if (overrides === undefined || overrides === null) return [];
  if (!isRecord(overrides)) {
    const error = new Error('agent-control-center config.presetOverrides 必须是对象');
    error.code = 'agent-control-center/preset-overrides';
    throw error;
  }
  const list = overrides[presetId];
  if (list === undefined) return [];
  if (!Array.isArray(list)) {
    const error = new Error(`agent-control-center config.presetOverrides.${presetId} 必须是数组`);
    error.code = 'agent-control-center/preset-overrides';
    throw error;
  }
  return list;
}

export function derivePresetPlugins(upstreamConfig, { presetId, selected, overrides, compactionConfig }) {
  const source = Array.isArray(upstreamConfig?.plugins) ? upstreamConfig.plugins : [];
  if (!selected) return structuredClone(source);
  const overridden = applyPresetOverrides(source, overrideList(overrides, presetId), presetId);
  if (compactionConfig !== undefined && compactionConfig !== null) {
    if (!applyCompactionSettings(overridden, compactionConfig)) {
      const error = new Error(`Agent preset ${presetId} has no ${COMPACTION_BASIC_ID} row to configure`);
      error.code = 'agent-control-center/compaction-row-missing';
      throw error;
    }
  }
  return overridden;
}

export function derivePresetDefinition(upstreamPreset, { settings, overrides, subagentDefaults }) {
  const config = upstreamPreset?.config;
  if (!isRecord(config) || !Array.isArray(config.plugins)) {
    throw new Error(`Agent preset ${upstreamPreset?.id ?? ''} has no plugin list`);
  }
  const presetId = upstreamPreset.id;
  const selected = Array.isArray(settings?.presets) && settings.presets.includes(presetId);
  const plugins = derivePresetPlugins(config, {
    presetId,
    selected,
    overrides,
    compactionConfig: selected ? settings?.config : undefined,
  });
  if (subagentDefaults !== undefined) applySubagentDefaults(plugins, subagentDefaults);
  const definition = {
    id: typeof config.id === 'string' && config.id.trim() ? config.id.trim() : presetId,
    plugins,
  };
  if (config.name !== undefined) definition.name = config.name;
  if (config.description !== undefined) definition.description = config.description;
  if (config.order !== undefined) definition.order = config.order;
  return definition;
}

/**
 * Own runtime registrations for the shipped presets this bundle disables.
 * Syncs are serialized, and every registration is disposed on unload or before
 * a replacement, so the plugin never relies on persisted copies of upstream.
 */
export function createPresetHost({
  agentPresets,
  upstreamReader,
  overrides,
  subagentDefaultsReader,
  logger,
}) {
  const registrations = new Map();
  const errors = new Map();
  let queue = Promise.resolve();
  let closed = false;

  function enqueue(operation) {
    const run = queue.then(operation, operation);
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async function disposeRegistrations() {
    for (const [id, dispose] of [...registrations.entries()]) {
      registrations.delete(id);
      try {
        await dispose();
      } catch (error) {
        logger?.warn?.(`agent-control-center: failed to release preset ${id}`, error);
      }
    }
  }

  async function sync(settings) {
    if (closed) return;
    return enqueue(async () => {
      if (closed) return;
      await disposeRegistrations();
      errors.clear();
      let subagentDefaults;
      if (typeof subagentDefaultsReader === 'function') {
        try {
          subagentDefaults = await subagentDefaultsReader();
        } catch (error) {
          logger?.warn?.('agent-control-center: failed to resolve subagent defaults', error);
        }
      }
      const upstream = upstreamReader() || [];
      const seen = new Set();
      for (const preset of upstream) {
        if (!preset || !MANAGED_PRESET_IDS.includes(preset.id)) continue;
        if (seen.has(preset.id)) {
          errors.set(preset.id, `Duplicate upstream declaration for preset ${preset.id}`);
          continue;
        }
        seen.add(preset.id);
        // A profile/home override that re-enables the shipped row already
        // publishes this preset id; registering another copy would collide.
        if (!preset.disabled) continue;
        let definition;
        try {
          definition = derivePresetDefinition(preset, { settings, overrides, subagentDefaults });
        } catch (error) {
          errors.set(preset.id, error instanceof Error ? error.message : String(error));
          try {
            definition = derivePresetDefinition(preset, {
              settings: { ...settings, presets: [] },
              overrides: undefined,
              subagentDefaults,
            });
          } catch (fallbackError) {
            logger?.warn?.(`agent-control-center: cannot register preset ${preset.id}`, fallbackError);
            continue;
          }
        }
        try {
          const dispose = await agentPresets.register(definition);
          registrations.set(definition.id, dispose);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          errors.set(preset.id, message);
          logger?.warn?.(`agent-control-center: preset ${preset.id} was not registered`, error);
        }
      }
    });
  }

  async function dispose() {
    if (closed) return queue;
    closed = true;
    return enqueue(() => disposeRegistrations());
  }

  return {
    sync,
    dispose,
    errors: () => new Map(errors),
    registered: () => [...registrations.keys()],
  };
}
