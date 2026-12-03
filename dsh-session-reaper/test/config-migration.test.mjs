import test from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import assert from 'node:assert/strict';
import { upgradedConfig, normalizeConfig } from '../config.mjs';
import { scheduleConfigUpgrade } from '../migrate-config.mjs';

test('the authorized upgrade preserves paths/types and removes retired intrusive options', () => {
  const types = ['tool/result', 'user/message'];
  const config = upgradedConfig({ keepLastEvents: 2000, keepLastMB: 48, types,
    logFile: 'my-log', hydrationCacheMB: 64, gcEvery: 16, snapshotMinMB: 500, lazyOpen: true });
  assert.equal(config.logFile, 'my-log');
  assert.equal(config.types, types);
  assert.equal(config.keepLastEvents, 2000);
  assert.equal(config.gcEvery, undefined);
  assert.equal(config.snapshotMinMB, undefined);
  assert.equal(config.configVersion, 1);
  assert.equal(config.lazyOpen, false);
  assert.equal(config.indexCacheSize, 64);
  assert.equal(normalizeConfig(config).ignoredKeys, undefined);
});

test('migration calls the ConfigEditor for only its own entry and preserves already-versioned values', async () => {
  const entry = { id: 'include:local-session-reaper' }, calls = [], cleanups = [], errors = [];
  const ctx = { fiber: { entry }, effect: fn => cleanups.push(fn()), get: name => {
    assert.equal(name, 'configEditor');
    return { async edit(target, change) {
      calls.push({ target, result: change({ configVersion: 0, logFile: 'kept' }) });
      assert.deepEqual(change({ configVersion: 1, globalResidentMB: 256 }), { configVersion: 1, globalResidentMB: 256 });
    } };
  } };
  scheduleConfigUpgrade(ctx, { configVersion: 0 }, { onError: error => errors.push(error) });
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(calls.length, 1); assert.equal(calls[0].target, entry);
  assert.equal(calls[0].result.logFile, 'kept'); assert.equal(errors.length, 0);
  for (const cleanup of cleanups) cleanup();
});

test('an HMR activation context defers migration until a fresh session driver event', async () => {
  const executing = new AsyncLocalStorage(), errors = [], cleanups = [], calls = [];
  let notify;
  const entry = { id: 'include:local-session-reaper' };
  const ctx = {
    fiber: { entry },
    get() { return { async edit(target, change) {
      if (executing.getStore()) throw new Error('HMR transactions cannot be nested');
      calls.push({ target, config: change({}) });
    } }; },
    on(name, listener) { assert.equal(name, 'session/event'); notify = listener; return () => {}; },
    effect(fn) { cleanups.push(fn()); },
  };
  executing.run(true, () => scheduleConfigUpgrade(ctx, {}, { onError: error => errors.push(error) }));
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(calls.length, 0); assert.equal(errors.length, 0);
  notify();
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(calls.length, 1); assert.equal(calls[0].target, entry);
  assert.equal(calls[0].config.configVersion, 1);
  for (const cleanup of cleanups) cleanup();
});

test('unload cancels a pending migration and an explicit version opts out', async () => {
  let calls = 0, cleanup;
  const ctx = { effect: fn => { cleanup = fn(); }, get: () => { calls++; } };
  scheduleConfigUpgrade(ctx, { configVersion: 1 });
  assert.equal(cleanup, undefined);
  scheduleConfigUpgrade(ctx, {});
  cleanup();
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(calls, 0);
});
