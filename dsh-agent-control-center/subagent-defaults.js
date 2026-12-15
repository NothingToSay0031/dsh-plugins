// Plugin-owned reasoning-effort setting for the official subagent tool.
//
// The default child model stays in DSH's official
// `subagent-model-selection-settings` entry. That setting has no reasoning
// effort field, so this plugin stores the effort and hands the model + effort
// pair to the official `tool-subagent` instance as its configured
// `agentOptions`. The official subagent runtime still starts, runs, and
// reports every child.

import { z } from 'zod';

export const SUBAGENT_MODEL_SELECTION_NAMESPACE = 'subagent-model-selection-settings';
export const SUBAGENT_TOOL_ID = 'tool-subagent';
export const SUBAGENT_TOOL_NAME = '@deepseek-ai/dsh-tool-subagent';

const effortText = z.string().trim().min(1).max(200);

const subagentDefaultsSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  reasoningEffort: effortText.nullable(),
}).strict();

export const subagentDefaultsDomainSpec = {
  name: 'local_agent_control_center_subagent',
  version: 1,
  layout: 'per-record',
  global: {
    schema: subagentDefaultsSchema,
    initial: {
      version: 1,
      revision: 0,
      reasoningEffort: null,
    },
  },
  tables: {},
};

export class SubagentDefaultsError extends Error {
  constructor(message, code, status = 400) {
    super(message);
    this.name = 'SubagentDefaultsError';
    this.code = code;
    this.status = status;
  }
}

/** A detached initial record, useful for tests and bootstrap snapshots. */
export function initialSubagentDefaultsRecord() {
  return structuredClone(subagentDefaultsDomainSpec.global.initial);
}

/**
 * Open the plugin's own subagent-defaults domain. The caller owns the handle
 * and must close it with the returned function.
 */
export async function openSubagentDefaultsStore(ctx) {
  const existing = ctx.storageDomain.get?.(subagentDefaultsDomainSpec.name);
  if (existing) await existing.close();
  const domain = await ctx.storageDomain.open(subagentDefaultsDomainSpec);
  return {
    get: () => structuredClone(domain.global.get()),
    set: value => domain.global.set(value),
    close: () => domain.close(),
  };
}

function recordOf(value) {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return record;
}

/**
 * Recover the old tool-level effort while moving from the hand-written
 * `presetOverrides` configuration. Only a single, consistent value migrates:
 * the new page has one global default, while the old form allowed a different
 * value for every preset.
 * @param overrides - The configured presetOverrides map.
 * @returns The single legacy effort, or undefined.
 */
export function legacySubagentEffort(overrides) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return undefined;
  const efforts = new Set();
  for (const list of Object.values(overrides)) {
    if (!Array.isArray(list)) continue;
    for (const override of list) {
      if (!override || typeof override !== 'object' || override.id !== SUBAGENT_TOOL_ID) continue;
      const agentOptions = recordOf(override.config).agentOptions;
      const effort = recordOf(agentOptions).reasoningEffort;
      if (typeof effort === 'string' && effort.trim()) efforts.add(effort.trim());
    }
  }
  if (efforts.size !== 1) return undefined;
  return [...efforts][0];
}

/**
 * Seed the new store once from the old explicit configuration. A store that
 * has already been written (including an explicit clear) is left alone.
 */
export async function seedLegacySubagentEffort(store, overrides) {
  const record = store.get();
  if (record.revision > 0) return { migrated: false };
  const effort = legacySubagentEffort(overrides);
  if (effort === undefined) return { migrated: false };
  await store.set({
    ...record,
    revision: record.revision + 1,
    reasoningEffort: effort,
  });
  return { migrated: true, effort };
}

function optionalText(value, field) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new SubagentDefaultsError(`${field} must be a string`, 'agent-control-center/subagent-defaults-input');
  }
  const text = value.trim();
  if (!text) return null;
  if (text.length > 200) {
    throw new SubagentDefaultsError(`${field} is too long`, 'agent-control-center/subagent-defaults-input');
  }
  return text;
}

function currentModelRoute(ctx) {
  const service = ctx.get?.('subagentModelSelection');
  if (!service || typeof service.defaultRoute !== 'function') return null;
  const route = service.defaultRoute();
  if (!route || typeof route !== 'object') return null;
  if (typeof route.provider !== 'string' || typeof route.model !== 'string') return null;
  return { provider: route.provider, model: route.model };
}

function routeKey(route) {
  return route === null ? '' : `${route.provider}\u0000${route.model}`;
}

function mapCatalog(raw) {
  const groups = Array.isArray(raw?.groups) ? raw.groups : [];
  const failures = Array.isArray(raw?.failures) ? raw.failures : [];
  return {
    groups: groups.map(group => ({
      id: String(group?.id ?? ''),
      name: String(group?.name ?? group?.id ?? ''),
      models: (Array.isArray(group?.models) ? group.models : []).map(model => ({
        id: String(model?.id ?? ''),
        name: String(model?.name ?? model?.id ?? ''),
        ...(typeof model?.description === 'string' && model.description
          ? { description: model.description }
          : {}),
        ...(model?.reasoning === undefined
          ? {}
          : {
            reasoning: {
              efforts: (Array.isArray(model.reasoning.efforts) ? model.reasoning.efforts : []).map(effort => ({
                id: String(effort?.id ?? ''),
                name: String(effort?.name ?? effort?.id ?? ''),
                ...(typeof effort?.description === 'string' && effort.description
                  ? { description: effort.description }
                  : {}),
              })),
              ...(typeof model.reasoning.defaultEffort === 'string' && model.reasoning.defaultEffort
                ? { defaultEffort: model.reasoning.defaultEffort }
                : {}),
            },
          }),
      })),
    })),
    failures: failures.map(failure => ({
      id: String(failure?.id ?? ''),
      name: String(failure?.name ?? failure?.id ?? ''),
      message: String(failure?.message ?? ''),
    })),
  };
}

function findModel(catalog, route) {
  const group = catalog.groups.find(candidate => candidate.id === route.provider);
  const model = group?.models.find(candidate => candidate.id === route.model);
  return group && model ? { group, model } : undefined;
}

/**
 * Own the model-catalog projection, the legacy effort migration, and the
 * official tool-subagent configuration bridge for one plugin instance.
 * @param options.ctx - Host context carrying live services.
 * @param options.store - Plugin-owned subagent defaults store.
 * @param options.refresh - Re-register the derived Agent presets.
 * @returns Tool-default resolution and the settings page operations.
 */
export function createSubagentDefaultsService({ ctx, store, refresh }) {
  async function readCatalog() {
    const controller = ctx.get?.('modelController');
    if (!controller || typeof controller.catalog !== 'function') {
      throw new SubagentDefaultsError(
        'The DSH model catalog service is unavailable',
        'agent-control-center/model-catalog-unavailable',
        503,
      );
    }
    try {
      return mapCatalog(await controller.catalog());
    } catch (error) {
      throw new SubagentDefaultsError(
        `Could not read the DSH model catalog: ${error instanceof Error ? error.message : String(error)}`,
        'agent-control-center/model-catalog-failed',
        500,
      );
    }
  }

  function buildSnapshot(catalog) {
    const route = currentModelRoute(ctx);
    const record = store.get();
    const current = route === null ? undefined : findModel(catalog, route);
    const efforts = current?.model.reasoning?.efforts ?? [];
    const configuredEffort = record.reasoningEffort;
    const effectiveEffort = current !== undefined && configuredEffort !== null
      && efforts.some(effort => effort.id === configuredEffort)
      ? configuredEffort
      : null;
    return {
      model: route === null
        ? null
        : {
          provider: route.provider,
          model: route.model,
          providerName: current?.group.name ?? route.provider,
          modelName: current?.model.name ?? route.model,
          available: current !== undefined,
        },
      configuredEffort,
      effectiveEffort,
      efforts,
      defaultEffort: current?.model.reasoning?.defaultEffort ?? null,
      catalog,
      revision: record.revision,
    };
  }

  async function readSnapshot() {
    return buildSnapshot(await readCatalog());
  }

  /**
   * The official tool-subagent defaults for derived presets. Only return a
   * tool-level route when both an official default model and a configured
   * effort exist; otherwise leave the official Host setting in charge.
   */
  function resolveToolDefaults() {
    const route = currentModelRoute(ctx);
    const effort = store.get().reasoningEffort;
    if (route === null || effort === null || effort === '') return undefined;
    return {
      provider: route.provider,
      model: route.model,
      reasoningEffort: effort,
    };
  }

  async function save(body) {
    const input = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    if (input === null) {
      throw new SubagentDefaultsError('The request body must be a JSON object', 'agent-control-center/subagent-defaults-input');
    }
    const provider = optionalText(input.provider, 'provider');
    const model = optionalText(input.model, 'model');
    if ((provider === null) !== (model === null)) {
      throw new SubagentDefaultsError('provider and model must be set together', 'agent-control-center/subagent-defaults-input');
    }
    const targetRoute = provider === null ? null : { provider, model };
    let targetEffort = optionalText(input.reasoningEffort, 'reasoningEffort');
    if (targetRoute === null) targetEffort = null;

    const catalog = await readCatalog();
    const current = currentModelRoute(ctx);
    const currentRecord = store.get();
    const previousEffort = currentRecord.reasoningEffort;
    const effectiveTarget = targetRoute === null ? undefined : findModel(catalog, targetRoute);
    if (targetRoute !== null && effectiveTarget === undefined && routeKey(targetRoute) !== routeKey(current)) {
      throw new SubagentDefaultsError(
        `The model route "${targetRoute.provider}/${targetRoute.model}" is not advertised by the current DSH runtime`,
        'agent-control-center/model-unavailable',
      );
    }
    if (targetRoute !== null && targetEffort !== null) {
      if (effectiveTarget === undefined) {
        throw new SubagentDefaultsError(
          `Cannot verify reasoning effort "${targetEffort}" for the currently unavailable model`,
          'agent-control-center/effort-unavailable',
        );
      }
      const supported = effectiveTarget.model.reasoning?.efforts ?? [];
      if (!supported.some(effort => effort.id === targetEffort)) {
        throw new SubagentDefaultsError(
          `Model "${targetRoute.provider}/${targetRoute.model}" does not support reasoning effort "${targetEffort}"`,
          'agent-control-center/effort-unsupported',
        );
      }
    }

    const modelChanged = routeKey(current) !== routeKey(targetRoute);
    const effortChanged = previousEffort !== targetEffort;
    const settings = ctx.get?.('settings');
    if (modelChanged) {
      if (!settings || typeof settings.mutate !== 'function') {
        throw new SubagentDefaultsError(
          'The DSH settings service is unavailable',
          'agent-control-center/settings-unavailable',
          503,
        );
      }
      await settings.mutate(
        SUBAGENT_MODEL_SELECTION_NAMESPACE,
        targetRoute === null
          ? [{ op: 'unset', path: ['defaultModel'] }]
          : [{ op: 'set', path: ['defaultModel'], value: targetRoute }],
      );
    }
    if (effortChanged) {
      try {
        await store.set({
          ...currentRecord,
          revision: currentRecord.revision + 1,
          reasoningEffort: targetEffort,
        });
      } catch (error) {
        if (modelChanged) {
          try {
            await settings.mutate(
              SUBAGENT_MODEL_SELECTION_NAMESPACE,
              current === null
                ? [{ op: 'unset', path: ['defaultModel'] }]
                : [{ op: 'set', path: ['defaultModel'], value: current }],
            );
          } catch {
            // The original write already reported the failure; keep that error.
          }
        }
        throw error;
      }
    }
    if (modelChanged) {
      try {
        settings.describe?.();
      } catch (error) {
        ctx.logger?.warn?.('agent-control-center: could not notify the settings page after updating the subagent default model', error);
      }
    }
    if (typeof refresh === 'function') await refresh();
    return {
      changed: modelChanged || effortChanged,
      ...buildSnapshot(catalog),
    };
  }

  return {
    getSnapshot: readSnapshot,
    save,
    resolveToolDefaults,
  };
}
