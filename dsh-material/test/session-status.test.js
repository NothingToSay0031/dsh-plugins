import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const install = process.env.DSH_INSTALL_DIR;
const installed = { skip: !install || (!process.versions.electron && install.includes('.asar')) };

async function material(inject) {
  let factory;
  const dispose = [];
  runInNewContext(await readFile(new URL('../client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load(mod) { factory = mod.factory; } } },
    document: { documentElement: { dataset: {} }, head: {} }, navigator: { userAgent: 'test' }, AbortController,
    MutationObserver: class { observe() {} disconnect() {} }, Map,
  });
  factory(() => ({})).apply({
    inject, locale: { register() {}, bind() {} }, slots: { inject() {} },
    effect(fn) { dispose.push(fn()); }, theme: { overrideTokens: () => () => {} },
    connection: { rpc: { call: () => new Promise(() => {}) } },
  });
  return () => { for (const cleanup of dispose.reverse()) cleanup?.(); };
}

test('unknown, sealed or already patched status service is left alone', async () => {
  for (const value of [undefined, Object.freeze({}), new class { reconcileStatus() {} observeRunning() {} }(),
    { reconcileStatus() {}, observeRunning() {} }]) {
    const old = value?.reconcileStatus;
    const dispose = await material((_, apply) => apply({ get: () => value, effect: fn => assert.equal(fn(), undefined) }));
    assert.equal(value?.reconcileStatus, old);
    dispose();
  }
});

// Host-free fixture. Use the shipped factory and Cordis service proxy. Only the
// surrounding stores, bindings, root hook registration and transport are mocks.
async function fixture(t, length) {
  const host = createRequire(join(install, 'package.json'));
  const { Context } = host('@deepseek-ai/cordis');
  const ctx = new Context();
  t.after(async () => ctx.fiber.dispose());
  let factory, service, refresh, live, interact;
  const file = join(install, 'node_modules/@deepseek-ai/dsh-client-ui-session-status/lib/client.js');
  runInNewContext(await readFile(file, 'utf8'), {
    window: { __ModuleLoader__: { load(mod) { factory = mod.factory; } } }, Map,
  });
  const store = {
    createSnapshotStore(value) {
      const subscribers = new Set();
      return { getSnapshot: () => value, subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
        set(next) { value = next; for (const fn of subscribers) fn(); } };
    },
    notifySubscribers(set) { for (const fn of set) fn(); },
  };
  const plugin = factory(id => id.endsWith('gateway/client') ? {} : id.endsWith('client-store') ? store : host(id));
  const pending = new Map();
  const ids = Array.from({ length }, (_, i) => `s-${i}`);
  const list = { ids, byId: Object.fromEntries(ids.map(id => [id, { id, running: false, retainedBy: {} }])), phase: 'ready' };
  ctx.provide('sessions', { list: { subscribe(fn) { refresh = fn; return () => {}; }, getSnapshot: () => list } });
  ctx.provide('remote', { $on(_, fn) { live = fn; return () => {}; }, sessionStatus: {} });
  ctx.provide('remoteAccess', { whenAccess() {} });
  ctx.provide('uiSession', { pendingInteractions: { getSnapshot: () => pending, subscribe(fn) { interact = fn; return () => {}; } } });
  ctx.provide('slots', { provideRoot(value) { service = value.hooks.sessionStatus; } });
  plugin.apply(ctx);
  return { service, ids, list, refresh, live, pending, interact, async enable() {
    let handle;
    const stop = await material((deps, apply) => { handle = ctx.inject(deps, apply); });
    return async () => { stop(); await handle.dispose(); };
  } };
}

test('installed list publishes once, single events stay synchronous and disposal restores native behavior', installed, async t => {
  const f = await fixture(t, 1024);
  const { service, ids, list } = f;
  let notices = 0;
  service.subscribe(() => notices++);
  const change = () => {
    for (const id of ids.slice(0, 128)) list.byId[id].running = !list.byId[id].running;
    notices = 0;
    const start = performance.now();
    f.refresh();
    const elapsed = performance.now() - start;
    for (const id of ids) assert.equal(service.getSnapshot().get(id).running, list.byId[id].running);
    return elapsed;
  };
  const before = Array.from({ length: 5 }, change);
  assert.equal(notices, 128);
  const stop = await f.enable();
  assert.ok(Object.hasOwn(service, 'reconcileStatus'));
  const after = Array.from({ length: 5 }, change);
  assert.equal(notices, 1);
  t.diagnostic(JSON.stringify({ beforeMs: before.sort((a,b) => a-b)[2], afterMs: after.sort((a,b) => a-b)[2] }));
  const id = ids[0];
  f.live(id, true);
  assert.equal(service.getSnapshot().get(id).running, true);
  const request = { kind: 'approval' };
  f.pending.set(id, request); f.interact();
  assert.equal(service.getSnapshot().get(id).pendingInteraction, request);
  service.reading.replace([{ sessionId: id, completedTurn: 1, readTurn: 0, failed: true }]);
  assert.equal(service.getSnapshot().get(id).completionFailed, true);
  assert.equal(notices, 4);
  delete list.byId[ids.pop()]; f.refresh();
  assert.equal(service.getSnapshot().size, 1023);
  assert.equal(service.getSnapshot().get(id).pendingInteraction, request);
  await stop();
  assert.equal(Object.hasOwn(service, 'reconcileStatus'), false);
  change(); assert.equal(notices, 128);
});

test('installed service keeps a replacement installed by a later owner', installed, async t => {
  const f = await fixture(t, 8);
  const stop = await f.enable();
  const later = () => {};
  f.service.reconcileStatus = later;
  await stop();
  assert.equal(f.service.reconcileStatus, later);
});

test('a changed native method is not patched and a later observer gets all calls', installed, async t => {
  const f = await fixture(t, 16);
  const { service, list, ids } = f;
  const proto = Object.getPrototypeOf(service);
  const original = proto.observeRunning;
  let calls = 0;
  proto.observeRunning = function (id, running) { calls++; original.call(this, id, running); };
  const skip = await f.enable();
  assert.equal(Object.hasOwn(service, 'reconcileStatus'), false);
  await skip();
  const later = proto.observeRunning;
  proto.observeRunning = original;
  const stop = await f.enable();
  service.observeRunning = later;
  for (const id of ids) list.byId[id].running = true;
  f.refresh();
  assert.equal(calls, 16);
  await stop();
  assert.equal(service.observeRunning, later);
});
