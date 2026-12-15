import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { apply, name } from '../index.js';
import { findPluginRow } from '../preset-runtime.js';
import {
  PROFILE_PATCH_TEXT,
  createFakePresetService,
  createMemoryStorageDomain,
  editorConfiguration,
  upstreamPresets,
} from './support.mjs';

test('host route reads runtime presets and saves compaction without touching user patch files', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'compaction-route-'));
  const profile = path.join(root, 'profiles', 'desktop');
  const home = path.join(root, 'home');
  await mkdir(profile, { recursive: true });
  await mkdir(home, { recursive: true });
  const patchPath = path.join(profile, 'cordis.patch.yml');
  await writeFile(patchPath, PROFILE_PATCH_TEXT, 'utf8');
  const upstream = upstreamPresets();
  const presetService = createFakePresetService();
  const storage = createMemoryStorageDomain();

  const oldProfile = process.env.DSH_PROFILE_DIR;
  const oldHome = process.env.DSH_HOME;
  assert.equal(name, 'agent-control-center');
  const routeRef = { routes: new Map(), paths: [] };
  try {
    process.env.DSH_PROFILE_DIR = profile;
    process.env.DSH_HOME = home;
    const ctx = {
      storageDomain: storage,
      provide(serviceName, value) { this[serviceName] = value; },
      get(serviceName) {
        if (serviceName === 'configEditor') {
          return {
            documentPath: patchPath,
            configuration: () => editorConfiguration(upstream),
          };
        }
        if (serviceName === 'agentPresets') return presetService;
        if (serviceName === 'profileContext') return { patchPath, home };
        return undefined;
      },
      on() { return () => {}; },
      effect(callback) {
        const cleanup = callback();
        return () => cleanup?.();
      },
      connection: {
        fetch: {
          register(route) {
            routeRef.paths.push(route.path);
            routeRef.routes.set(route.path, route);
            return async () => {};
          },
        },
      },
    };
    await apply(ctx);
    assert.deepEqual(routeRef.paths, [
      '/api/agent-control-center/compaction',
      '/api/agent-control-center/subagent-defaults',
    ]);
    const compactionRoute = routeRef.routes.get('/api/agent-control-center/compaction');
    assert.deepEqual(compactionRoute.methods, ['GET', 'POST']);
    assert.deepEqual(
      routeRef.routes.get('/api/agent-control-center/subagent-defaults').methods,
      ['GET', 'POST'],
    );
    assert.deepEqual([...presetService.definitions.keys()].sort(), ['chat', 'cordis', 'minimal', 'ptc', 'standard']);
    assert.equal(findPluginRow(presetService.definitions.get('standard').plugins, 'tool-result-pruner').disabled, undefined);
    assert.equal(findPluginRow(presetService.definitions.get('standard').plugins, 'tool-subagent').name, '@deepseek-ai/dsh-tool-subagent');
    assert.equal(await readFile(patchPath, 'utf8'), PROFILE_PATCH_TEXT);
    assert.deepEqual(await readdir(home), []);

    const getResponse = await compactionRoute.fetch(new Request('http://127.0.0.1:8155/api/agent-control-center/compaction'));
    assert.equal(getResponse.status, 200);
    const before = await getResponse.json();
    assert.equal(before.models.length, 1);
    assert.equal(before.models[0].model, 'model-a');
    assert.equal(before.presets.length, 5);
    assert.deepEqual(before.selectedPresets, ['standard', 'chat', 'ptc', 'minimal', 'cordis']);
    assert.equal(before.revision, 0);
    assert.equal(await readFile(patchPath, 'utf8'), PROFILE_PATCH_TEXT);
    assert.deepEqual(await readdir(home), []);

    const postResponse = await compactionRoute.fetch(new Request('http://127.0.0.1:8155/api/agent-control-center/compaction', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        models: before.models.map(model => ({
          provider: model.provider,
          model: model.model,
          enabled: true,
          compactAtTokens: model.compactAtTokens,
        })),
        presets: before.selectedPresets,
        retainTokens: before.global.retainTokens,
        headroomTokens: before.global.headroomTokens,
        summarizerMaxTokens: before.global.summarizerMaxTokens,
      }),
    }));
    assert.equal(postResponse.status, 200);
    const saved = await postResponse.json();
    assert.equal(saved.ok, true);
    assert.equal(saved.changed, true);
    assert.deepEqual(saved.presets, ['standard', 'chat', 'ptc', 'minimal', 'cordis']);
    const record = storage.values.get('local_agent_control_center_compaction');
    assert.equal(record.revision, 1);
    assert.equal(record.config.modelPolicies.length, 1);
    assert.equal(record.config.maxTokens, 20000);
    assert.equal(findPluginRow(presetService.definitions.get('standard').plugins, 'tool-result-pruner').disabled, true);
    assert.equal(findPluginRow(presetService.definitions.get('standard').plugins, 'tool-subagent').name, '@deepseek-ai/dsh-tool-subagent');
    assert.equal(await readFile(patchPath, 'utf8'), PROFILE_PATCH_TEXT);
    assert.deepEqual(await readdir(home), []);
  } finally {
    if (oldProfile === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = oldProfile;
    if (oldHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = oldHome;
  }
});
