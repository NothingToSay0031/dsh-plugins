import path from 'node:path';
import { readUpstreamPresets } from './preset-baseline.js';
import { createPresetHost } from './preset-runtime.js';
import { openCompactionStore } from './compaction/settings-store.js';
import { migrateLegacySettings, readLegacyPresetRows } from './compaction/legacy.js';
import { createCompactionService } from './compaction/runtime.js';
import { TargetError } from './compaction/domain.js';
import {
  SUBAGENT_MODEL_SELECTION_NAMESPACE,
  createSubagentDefaultsService,
  openSubagentDefaultsStore,
  seedLegacySubagentEffort,
} from './subagent-defaults.js';

export const name = 'agent-control-center';
// configEditor is required for the upstream preset declarations: the plugin
// disables the shipped rows in its bundle patch and re-registers current copies
// through agentPresets at runtime.
export const inject = ['connection', 'agentPresets', 'storageDomain', 'configEditor'];

const ROUTE = '/api/agent-control-center/compaction';
const SUBAGENT_ROUTE = '/api/agent-control-center/subagent-defaults';

function jsonResponse(value, status = 200) {
  return Response.json(value, {
    status,
    headers: { 'cache-control': 'no-store' },
  });
}

function errorResponse(error) {
  if (error instanceof TargetError) {
    return jsonResponse({
      ok: false,
      changed: false,
      error: {
        code: error.code,
        message: error.message,
        details: error.details,
      },
    }, 400);
  }
  return jsonResponse({
    ok: false,
    changed: false,
    error: {
      code: 'agent-control-center/internal',
      message: error instanceof Error ? error.message : String(error),
      details: {},
    },
  }, 500);
}

export async function apply(ctx, config = {}) {
  const pluginConfig = config && typeof config === 'object' && Object.keys(config).length > 0
    ? config
    : (ctx.fiber?.entry?.options?.config ?? {});
  const presetOverrides = pluginConfig.presetOverrides;

  function profilePatchPath() {
    try {
      const editor = ctx.get('configEditor');
      if (editor && typeof editor.documentPath === 'string') return editor.documentPath;
      const profile = ctx.get('profileContext');
      if (profile && typeof profile.patchPath === 'string') return profile.patchPath;
      return undefined;
    } catch {
      return undefined;
    }
  }

  function homePatchPath() {
    try {
      const profile = ctx.get('profileContext');
      if (profile && typeof profile.home === 'string') return path.join(profile.home, 'cordis.patch.yml');
      return undefined;
    } catch {
      return undefined;
    }
  }

  const profilePath = profilePatchPath();
  const homePath = homePatchPath();

  const store = await openCompactionStore(ctx);
  let subagentStore;
  try {
    subagentStore = await openSubagentDefaultsStore(ctx);
  } catch (error) {
    await store.close();
    throw error;
  }
  const presetService = ctx.get('agentPresets');
  let presetHost;
  const subagentDefaults = createSubagentDefaultsService({
    ctx,
    store: subagentStore,
    refresh: async () => {
      await presetHost?.sync(store.get());
    },
  });
  presetHost = createPresetHost({
    agentPresets: presetService,
    upstreamReader: () => readUpstreamPresets(ctx),
    overrides: presetOverrides,
    subagentDefaultsReader: () => subagentDefaults.resolveToolDefaults(),
    logger: ctx.logger,
  });

  try {
    const migration = await migrateLegacySettings(store, {
      profilePatchPath: profilePath,
      homePatchPath: homePath,
    });
    if (migration?.migrated) {
      ctx.logger?.info?.('agent-control-center: imported compaction settings from old generated preset rows');
    }
    if (migration?.rows?.length && !migration.migrated) {
      ctx.logger?.warn?.('agent-control-center: old generated preset rows are still present; remove them after making sure their settings are in plugin storage');
    }
    const effortMigration = await seedLegacySubagentEffort(subagentStore, presetOverrides);
    if (effortMigration.migrated) {
      ctx.logger?.info?.(
        `agent-control-center: imported subagent reasoning effort "${effortMigration.effort}" from presetOverrides`,
      );
    }
    await presetHost.sync(store.get());
    const overrideIds = presetOverrides && typeof presetOverrides === 'object'
      ? Object.keys(presetOverrides)
      : [];
    ctx.logger?.info?.(
      `agent-control-center: registered ${presetHost.registered().length} managed agent preset(s) from the current upstream declarations`
      + (presetHost.errors().size > 0 ? `; ${presetHost.errors().size} registration error(s)` : ''),
    );
    if (overrideIds.length > 0) {
      ctx.logger?.info?.(`agent-control-center: presetOverrides declared for ${overrideIds.join(', ')}`);
    }
  } catch (error) {
    await presetHost.dispose();
    await store.close();
    await subagentStore.close();
    throw error;
  }

  ctx.effect(() => ctx.on('settings/document-updated', (namespace) => {
    if (namespace !== SUBAGENT_MODEL_SELECTION_NAMESPACE) return;
    void presetHost.sync(store.get()).catch((error) => {
      ctx.logger?.warn?.(
        'agent-control-center: failed to re-register presets after the subagent default model changed',
        error,
      );
    });
  }), 'agent-control-center: subagent default model changes');

  const compaction = createCompactionService({
    store,
    presetHost,
    presetService,
    upstreamReader: () => readUpstreamPresets(ctx),
    profilePatchPath: profilePath,
    presetOverrides,
    legacyRowReader: () => readLegacyPresetRows({
      profilePatchPath: profilePath,
      homePatchPath: homePath,
    }),
  });
  ctx.provide('agentControlCenterCompaction', compaction);

  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: ROUTE,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      async fetch(request) {
        try {
          if (request.method === 'GET') {
            return jsonResponse(await compaction.getSnapshot());
          }
          if (request.method === 'POST') {
            let body;
            try {
              body = await request.json();
            } catch {
              return jsonResponse({
                ok: false,
                changed: false,
                error: {
                  code: 'agent-control-center/body',
                  message: 'SAVE 请求体必须是 JSON',
                  details: {},
                },
              }, 400);
            }
            return jsonResponse(await compaction.applyTargets(body));
          }
          return new Response('method not allowed', { status: 405 });
        } catch (error) {
          return errorResponse(error);
        }
      },
    });
    return () => {
      try { void dispose?.(); } catch { /* the Host owns route teardown */ }
    };
  }, 'agent-control-center: /api routes');

  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: SUBAGENT_ROUTE,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      async fetch(request) {
        try {
          if (request.method === 'GET') {
            return jsonResponse({ ok: true, ...(await subagentDefaults.getSnapshot()) });
          }
          if (request.method === 'POST') {
            let body;
            try {
              body = await request.json();
            } catch {
              return jsonResponse({
                ok: false,
                error: {
                  code: 'agent-control-center/subagent-defaults-body',
                  message: 'The save body must be JSON',
                },
              }, 400);
            }
            return jsonResponse({ ok: true, ...(await subagentDefaults.save(body)) });
          }
          return new Response('method not allowed', { status: 405 });
        } catch (error) {
          const status = Number.isInteger(error?.status) ? error.status : 500;
          return jsonResponse({
            ok: false,
            error: {
              code: error?.code || 'agent-control-center/subagent-defaults-failed',
              message: error instanceof Error ? error.message : String(error),
              details: error?.details ?? {},
            },
          }, status);
        }
      },
    });
    return () => {
      try { void dispose?.(); } catch { /* the Host owns route teardown */ }
    };
  }, 'agent-control-center: subagent defaults route');

  ctx.effect(() => async () => {
    await presetHost.dispose();
    await store.close();
    await subagentStore.close();
  }, 'agent-control-center: preset host and storage');
}
