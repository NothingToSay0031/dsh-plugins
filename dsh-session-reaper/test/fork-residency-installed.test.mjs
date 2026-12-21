import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createForkSeedHandler } from '../fork-residency.mjs';
import { installDataForkCompat } from '../data-fork-compat.mjs';
import { installBoundedPersistence } from '../bounded-persistence.mjs';
import { createLogIndexPool } from '../index-pool.mjs';
import { lazyEvent, clearHydration } from '../lazy.mjs';
import { normalizeConfig } from '../config.mjs';
import { installRestoreWarmup } from '../state-warmup.mjs';
import { createHistoryQueue } from '../scheduler.mjs';
import { installHistoryOpens, installLazyOpen } from '../lazy-open.mjs';
import { makeEventGuard } from '../lazy.mjs';

const installDir = process.env.DSH_INSTALL_DIR;
const available = installDir && (process.versions.electron || !/\.asar(?:[\\/]|$)/i.test(installDir));
const installed = { skip: available ? false : 'requires the installed Electron-as-Node runtime' };
const host = available ? createRequire(path.join(installDir, 'package.json')) : null;
const { Context } = host?.('@deepseek-ai/cordis') ?? {};
const { JsonlSessionPersistence } = host?.('@deepseek-ai/dsh-session-persistence-jsonl') ?? {};
const { PersistedSessionDataService } = host?.('@deepseek-ai/dsh-session-data-persisted') ?? {};
const { Session } = host?.('@deepseek-ai/dsh-session-store') ?? {};
const { buildForkCreation } = host?.('@deepseek-ai/dsh-session-data') ?? {};
const MB = 1048576;
const message = (id, text = id) => ({ id, role: 'user', source: { kind: 'user' },
  content: [{ type: 'text', text }] });
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

async function setup(t, overrides = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-fork-residency-'));
  const ctx = new Context();
  const backend = new JsonlSessionPersistence(ctx, { root, compression: 'zstd' });
  const bounded = installBoundedPersistence(backend, { maxBatchBytes: 4096 });
  assert.equal(typeof bounded, 'function');
  const service = new PersistedSessionDataService(ctx);
  const pool = createLogIndexPool({ maxEntries: 4, maxBytes: 4 * MB });
  const live = new Map();
  const sessions = { get: id => live.get(String(id)) };
  const data = await service.create('parent');
  const parent = Session.fromData(data, { mode: 'create' });
  for (let seq = 0; seq < 32; seq++) parent.append('user/message',
    message(`m-${seq}`, seq === 1 ? 'small shared message' : `${seq}: 中文🙂 ` + 'payload '.repeat(256)), { surfaceOp: 'append' });
  await data.flush();
  live.set(parent.id, parent);
  const values = structuredClone(parent.snapshotEvents());
  const original = parent.eventAt(0);
  assert.ok(Object.isFrozen(original) && Object.isFrozen(original.data.content));
  const parentView = Object.freeze(lazyEvent(original, 0, () => original));
  parent.log[0] = parentView;
  data.events[0] = parentView;
  data.eventsSnapshot = undefined;
  const cfg = normalizeConfig({ dryRun: false, forkHeadroomMB: 512 });
  const handler = createForkSeedHandler({ service, sessions, persistence: backend, cfg, pool,
    usage: () => ({ heapUsed: 128 * MB, rss: 192 * MB }), heapLimit: () => 4096 * MB,
    ...overrides });
  assert.ok(handler && typeof handler.run === 'function');
  const compat = installDataForkCompat(service, { seedHandler: handler });
  assert.equal(typeof compat, 'function');
  t.after(async () => {
    compat.dispose();
    for (const handle of [...backend.tracker.openHandles]) await handle.close();
    pool.close();
    clearHydration();
    bounded();
    await ctx.fiber.dispose();
    // This resolved absolute target is exactly the unique directory mkdtemp returned.
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('dsh-fork-residency-'));
    await rm(root, { recursive: true, force: true });
  });
  const fork = id => parent.readonlyView().fork(id, { at: parent.seq - 1,
    meta: { parentSession: parent.id, origin: 'subagent', delegationDepth: 1 } });
  return { root, ctx, backend, service, pool, live, data, parent, parentView, original,
    values, handler, fork };
}

test('full fork, first state read and writable restore reuse the correct native cells', installed, async t => {
  const rows = [];
  const f = await setup(t, { record: row => rows.push(row) });
  let calls = 0;
  await f.service.register({ key: 'count', init: (_header, cut) => ({ count: 0, cut }),
    apply: (state, event) => { calls++; if (event.type === 'user/message') state.count++; return state; } });
  for (let i = f.parent.seq; i < 2048; i++) f.parent.append('user/message', message(`more-${i}`), { surfaceOp: 'append' });
  await f.data.flush();
  const child = await f.fork('large');
  const done = rows.find(r => r.stage === 'complete');
  assert.equal(done.timing.warmup.prepared, 1, JSON.stringify(done.timing));
  const before = calls;
  assert.deepEqual(child.getState('count').value, { count: 2048, cut: 2048 });
  assert.equal(calls, before);
  await child.close();
  const stop = installRestoreWarmup(f.service, {}, () => true, row => rows.push(row));
  t.after(stop);
  const reader = await f.service.open('large', { mode: 'read' });
  assert.equal(calls, before);
  await reader.close();
  const reopened = await f.service.open('large', { mode: 'write' });
  assert.equal(rows.at(-1).warmup.prepared, 1);
  assert.deepEqual(reopened.getState('count').value, { count: 2048, cut: 2048 });
  assert.equal(calls, before + reopened.seq);
  await reopened.close();
});

test('verified fork shares frozen prefix and rebinds lazy events to its own durable artifact', installed, async t => {
  const f = await setup(t);
  const childData = await f.fork('child');
  const child = Session.fromData(childData, { mode: 'create' });
  f.live.set(child.id, child);
  assert.equal(child.inheritedEventCount, f.values.length);
  assert.deepEqual(structuredClone(child.snapshotEvents(0, f.values.length)), f.values);
  assert.strictEqual(child.eventAt(1), f.parent.eventAt(1), 'ordinary immutable prefix events are shared');
  const childView = child.eventAt(0);
  assert.equal(childView.__lazy, true);
  assert.notStrictEqual(childView, f.parentView, 'a child must not keep a parent-file lazy owner');
  assert.notStrictEqual(childView.__owner, f.parentView.__owner);
  assert.strictEqual(f.parent.eventAt(0), f.parentView);
  assert.strictEqual(f.data.events[0], f.parentView);
  assert.notStrictEqual(childData.events, f.data.events);
  const expectedMessages = structuredClone(child.deriveMessages());
  await f.data.close();
  const parentFile = f.backend.locate(f.parent.header).path;
  assert.equal(path.dirname(path.resolve(parentFile)).startsWith(path.resolve(f.root) + path.sep), true);
  await rm(parentFile);
  clearHydration();
  assert.deepEqual(structuredClone(child.eventAt(0)), f.values[0]);
  assert.deepEqual(child.deriveMessages(), expectedMessages);
  const grandchildData = await child.readonlyView().fork('grandchild', { at: child.seq - 1,
    meta: { parentSession: child.id, origin: 'subagent', delegationDepth: 2 } });
  const grandchild = Session.fromData(grandchildData, { mode: 'create' });
  assert.deepEqual(structuredClone(grandchild.eventAt(0)), f.values[0]);
  assert.deepEqual(grandchild.deriveMessages(), expectedMessages);
  assert.equal(grandchild.eventAt(0).__lazy, true);
  assert.notStrictEqual(grandchild.eventAt(0).__owner, childView.__owner);
  assert.equal(f.handler.stats.sharedForks, 2, 'native readonly view fork resolves its live parent for both generations');
  const parentLength = f.parent.seq;
  child.append('user/message', message('child-only'), { surfaceOp: 'append' });
  assert.equal(f.parent.seq, parentLength);
  assert.equal(f.parent.deriveMessages().some(m => m.id === 'child-only'), false);
  assert.equal(child.deriveMessages().at(-1).id, 'child-only');
  await Promise.all([childData.close(), grandchildData.close()]);
});

test('tail recovery matches native full-history fork at open and closed boundaries and unbinds cleanly', installed, async t => {
  const f = await setup(t);
  const native = f.data.fork;
  assert.equal(f.handler.bind(f.parent), true);
  const parent = f.parent;
  parent.append('turn/start', { turn: 1 });
  parent.append('step/start', { turn: 1, step: 1 });
  parent.append('step/end', { turn: 1, step: 1 });
  parent.append('step/start', { turn: 1, step: 2 });
  parent.append('assistant/message', { turn: 1, step: 2, stream: [], message: { id: 'a1', role: 'assistant',
    source: { kind: 'model', provider: 'test', model: 'test' }, content: [
      { type: 'tool-call', id: 'pending', name: 'test', input: {} }] } }, { surfaceOp: 'append' });
  parent.append('step/end', { turn: 1, step: 2 });
  parent.append('turn/end', { turn: 1, reason: { kind: 'interrupted' } });
  parent.append('user/message', message('next'), { surfaceOp: 'append' });
  for (let at = 32; at < parent.seq; at++) {
    const id = `tail-${at}`, options = { at, meta: { parentSession: parent.id } };
    const expected = buildForkCreation(f.data, id, options).options.seed;
    const child = await parent.readonlyView().fork(id, options);
    assert.deepEqual(structuredClone(child.snapshotEvents()), structuredClone(expected));
    await child.close();
  }
  assert.equal(f.handler.stats.tailScans, parent.seq - 32);
  await assert.rejects(parent.readonlyView().fork('invalid', { at: parent.seq }), /does not exist/);
  f.handler.unbind(parent);
  assert.equal(f.data.fork, native);
  assert.ok(f.handler.bind(parent));
  f.handler.retire();
  assert.equal(f.data.fork, native);
});

test('sliced replay preserves cross-chunk replacements and rejects bad envelopes and cuts before publication', installed, async t => {
  const rows = [];
  const f = await setup(t, { cfg: normalizeConfig({ dryRun: false, eventsPerSlice: 3 }), record: row => rows.push(row) });
  assert.ok(f.handler.stats.sliced);
  f.parent.append('user/message', message('rewrite'), {
    surfaceOp: { op: 'replace', startSeq: 0, endSeq: 1 }, sourceEventSeqs: [0, 1] });
  const child = await f.fork('valid-rewrite');
  assert.deepEqual(Session.fromData(child, { mode: 'create' }).deriveMessages(), f.parent.deriveMessages());
  assert.ok(rows.find(row => row.stage === 'complete').timing.validationSlices > 10);
  await child.close();
  for (const [id, change, expected] of [
    ['bad-envelope', seed => { seed[12] = { ...seed[12], unexpected: 1 }; }, /index 12/],
    ['bad-rewrite', seed => { seed[32] = { ...seed[32], surfaceOp: { op: 'replace', startSeq: 50, endSeq: 50 } }; }, /index 32/],
    ['double-marker', seed => { for (let i = 0; i < 9; i++) seed.push({ ...seed[33], seq: seed.length, data: { inherited: i === 8 } }); }, /final inherited marker/],
  ]) {
    const creation = buildForkCreation(f.data, id, { at: f.parent.seq - 1, meta: { parentSession: f.parent.id } });
    change(creation.options.seed);
    await assert.rejects(f.service.create(creation.header, creation.options), expected);
    assert.equal(await f.backend.hasStoredJsonl(id), false);
  }
});

test('replay borrows the checked event without hydrating source references again', installed, async t => {
  const rows = [];
  const f = await setup(t, { record: row => rows.push(row) });
  f.parent.append('user/message', message('replacement'), {
    surfaceOp: { op: 'replace', startSeq: 0, endSeq: 1 }, sourceEventSeqs: [0, 1],
  });
  await f.data.flush();
  const index = f.parent.seq - 1;
  const event = f.parent.eventAt(index);
  const expected = structuredClone(event);
  const messages = structuredClone(f.parent.deriveMessages());
  let reads = 0;
  const hydrate = () => { reads++; return event; };
  hydrate.cacheAllowed = false;
  const view = Object.freeze(lazyEvent(event, index, hydrate));
  f.parent.log[index] = f.data.events[index] = view;
  f.data.eventsSnapshot = undefined;
  const child = await f.fork('source-reuse');
  const timing = rows.find(r => r.stage === 'complete').timing;
  assert.equal(timing.reusedForReplay, 2);
  assert.equal(reads, 2, 'one read each for validation and persistence, none during replay');
  assert.strictEqual(f.parent.eventAt(index), view);
  assert.deepEqual(Session.fromData(child, { mode: 'create' }).deriveMessages(), messages);
  await child.close();
  const reopened = await f.service.open('source-reuse', { mode: 'read' });
  try { assert.deepEqual(reopened.eventAt(index), expected); }
  finally { await reopened.close(); }
});

test('abort between validation slices releases the active reservation before storage', installed, async t => {
  const f = await setup(t, { cfg: normalizeConfig({ dryRun: false, eventsPerSlice: 2 }) });
  const controller = new AbortController();
  const creation = buildForkCreation(f.data, 'slice-abort', { at: f.parent.seq - 1, meta: { parentSession: f.parent.id } });
  const run = f.service.create(creation.header, { ...creation.options, signal: controller.signal });
  setImmediate(() => controller.abort(new Error('stop validation')));
  await assert.rejects(run, /stop validation/);
  assert.equal(f.handler.stats.reservedBytes, 0);
  assert.equal(f.backend.tracker.writers.has('slice-abort'), false);
  assert.equal(await f.backend.hasStoredJsonl('slice-abort'), false);
});

test('two verified forks serialize their persistence phase without retaining overlapping seed work', installed, async t => {
  const f = await setup(t);
  const entered = deferred(), release = deferred();
  const originalCreate = f.backend.create;
  let active = 0, peak = 0, calls = 0;
  f.backend.create = async function (...args) {
    active++;
    peak = Math.max(peak, active);
    try {
      if (++calls === 1) { entered.resolve(); await release.promise; }
      return await Reflect.apply(originalCreate, this, args);
    } finally { active--; }
  };
  try {
    const first = f.fork('parallel-one');
    await entered.promise;
    const second = f.fork('parallel-two');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(active, 1);
    assert.equal(calls, 1, 'the queued fork must wait before entering persistence');
    release.resolve();
    const children = await Promise.all([first, second]);
    assert.equal(peak, 1);
    assert.equal(calls, 2);
    for (const child of children) await child.close();
  } finally { release.resolve(); f.backend.create = originalCreate; }
});

test('a failed fork releases its queue slot and the next verified fork succeeds', installed, async t => {
  const f = await setup(t);
  const originalCreate = f.backend.create;
  let calls = 0;
  f.backend.create = async function (...args) {
    if (++calls === 1) throw new Error('injected fork storage failure');
    return Reflect.apply(originalCreate, this, args);
  };
  try {
    const outcomes = await Promise.allSettled([f.fork('failed-child'), f.fork('after-failure')]);
    assert.equal(outcomes[0].status, 'rejected');
    assert.match(String(outcomes[0].reason), /injected fork storage failure/);
    assert.equal(outcomes[1].status, 'fulfilled');
    assert.equal(await f.backend.hasStoredJsonl('failed-child'), false);
    await outcomes[1].value.close();
  } finally { f.backend.create = originalCreate; }
});

test('a canceled queued fork releases its slot and does not create an artifact', installed, async t => {
  const f = await setup(t);
  const entered = deferred(), release = deferred();
  const originalCreate = f.backend.create;
  let calls = 0;
  f.backend.create = async function (...args) {
    if (++calls === 1) { entered.resolve(); await release.promise; }
    return Reflect.apply(originalCreate, this, args);
  };
  try {
    const first = f.fork('before-cancel');
    await entered.promise;
    const controller = new AbortController();
    const creation = buildForkCreation(f.data, 'canceled-child', { at: f.parent.seq - 1,
      meta: { parentSession: f.parent.id } });
    const canceled = f.service.create(creation.header, { ...creation.options, signal: controller.signal });
    const rejected = assert.rejects(canceled, /abort|cancel/i);
    controller.abort();
    release.resolve();
    const firstData = await first;
    await rejected;
    const next = await f.fork('after-cancel');
    assert.equal(await f.backend.hasStoredJsonl('canceled-child'), false);
    await Promise.all([firstData.close(), next.close()]);
  } finally { release.resolve(); f.backend.create = originalCreate; }
});

test('seed materialization failure releases native ownership and the same child id can retry', installed, async t => {
  const f = await setup(t);
  const originalMaterialize = f.backend.materialize;
  let fail = true;
  f.backend.materialize = async function (...args) {
    if (fail) throw new Error('injected seed materialization failure');
    return Reflect.apply(originalMaterialize, this, args);
  };
  try {
    await assert.rejects(f.fork('retry-child'), /injected seed materialization failure/);
    assert.equal(f.backend.tracker.writers.has('retry-child'), false);
    assert.equal(f.backend.tracker.pending.has('retry-child'), false);
    assert.equal([...f.backend.tracker.openHandles].some(h => h.id === 'retry-child'), false);
    assert.equal(await f.backend.hasStoredJsonl('retry-child'), false);
    fail = false;
    const retry = await f.fork('retry-child');
    assert.deepEqual(structuredClone(retry.eventAt(0)), f.values[0]);
    assert.equal(await f.backend.hasStoredJsonl('retry-child'), true);
    await retry.close();
  } finally { f.backend.materialize = originalMaterialize; }
});

test('cancel after pending handle creation releases native ownership before seed publication', installed, async t => {
  const f = await setup(t);
  const originalCreate = f.backend.create;
  const controller = new AbortController();
  let pendingObserved = false;
  f.backend.create = async function (...args) {
    const handle = await Reflect.apply(originalCreate, this, args);
    if (handle.id === 'cancel-pending') {
      assert.equal(handle.state.materialized, false);
      assert.equal(handle.state.cursor, 0);
      pendingObserved = f.backend.tracker.writers.get(handle.id) === handle;
      controller.abort();
    }
    return handle;
  };
  try {
    const creation = buildForkCreation(f.data, 'cancel-pending', { at: f.parent.seq - 1,
      meta: { parentSession: f.parent.id } });
    await assert.rejects(f.service.create(creation.header,
      { ...creation.options, signal: controller.signal }), /abort|cancel/i);
    assert.equal(pendingObserved, true, 'cancellation must occur after the native writer is registered');
    assert.equal(f.backend.tracker.writers.has('cancel-pending'), false);
    assert.equal(f.backend.tracker.pending.has('cancel-pending'), false);
    assert.equal([...f.backend.tracker.openHandles].some(h => h.id === 'cancel-pending'), false);
    assert.equal(await f.backend.hasStoredJsonl('cancel-pending'), false);
    f.backend.create = originalCreate;
    const retry = await f.fork('cancel-pending');
    assert.deepEqual(structuredClone(retry.eventAt(0)), f.values[0]);
    await retry.close();
  } finally { f.backend.create = originalCreate; }
});

for (const frozen of [false, true]) test(`unverified ${frozen ? 'foreign frozen' : 'mutable'} seed uses detached snapshots`, installed, async t => {
  const f = await setup(t);
  const creation = buildForkCreation(f.data, `foreign-${frozen}`, { at: f.parent.seq - 1,
    meta: { parentSession: f.parent.id } });
  // A value-equal event is not the verified source event. Frozen shape alone cannot authorize sharing.
  const foreign = structuredClone(f.parent.eventAt(1));
  if (frozen) Object.freeze(foreign);
  creation.options.seed[1] = foreign;
  const creating = f.service.create(creation.header, creation.options);
  foreign.data.content[0].text = 'caller changed its borrowed seed';
  const data = await creating;
  const child = Session.fromData(data, { mode: 'create' });
  assert.notStrictEqual(child.eventAt(1), foreign);
  assert.notStrictEqual(child.eventAt(1).data, foreign.data);
  assert.deepEqual(child.eventAt(1), f.values[1]);
  assert.strictEqual(child.eventAt(2), f.parent.eventAt(2));
  assert.equal(f.handler.stats.fallbackForks, 0);
  assert.equal(f.handler.stats.copiedPrefixEvents, 1);
  assert.equal(f.handler.stats.sharedEvents, f.parent.seq - 1);
  await data.close();
});

test('owned lazy views with mutable hydration and unweighed foreign views refuse before storage', installed, async t => {
  const f = await setup(t);
  const originalCreate = f.backend.create;
  let storageCalls = 0;
  f.backend.create = function (...args) {
    storageCalls++;
    return Reflect.apply(originalCreate, this, args);
  };
  try {
    const mutable = structuredClone(f.original);
    const owned = Object.freeze(lazyEvent(f.original, 0, () => mutable));
    f.parent.log[0] = owned;
    f.data.events[0] = owned;
    f.data.eventsSnapshot = undefined;
    await assert.rejects(f.fork('mutable-hydration'), /immutable|frozen/i);
    assert.equal(storageCalls, 0);
    assert.equal(await f.backend.hasStoredJsonl('mutable-hydration'), false);
    assert.equal(Object.isFrozen(mutable.data), false, 'the rejected caller payload is not frozen as a side effect');
    f.parent.log[0] = f.parentView;
    f.data.events[0] = f.parentView;
    f.data.eventsSnapshot = undefined;
    const creation = buildForkCreation(f.data, 'unweighed-view', { at: f.parent.seq - 1,
      meta: { parentSession: f.parent.id } });
    const descriptors = Object.getOwnPropertyDescriptors(f.parentView);
    delete descriptors.__bytes;
    creation.options.seed[0] = Object.freeze(Object.defineProperties({}, descriptors));
    await assert.rejects(f.service.create(creation.header, creation.options),
      error => error.code === 'SESSION_REAPER_FORK_HEADROOM');
    assert.equal(storageCalls, 0);
    assert.equal(await f.backend.hasStoredJsonl('unweighed-view'), false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.handler.stats.active, 0);
    assert.equal(f.handler.stats.reservedBytes, 0);
  } finally { f.backend.create = originalCreate; }
});

test('unknown snapshots cannot overlap shared forks and both routes release their reservations', installed, async t => {
  const f = await setup(t);
  const originalCreate = f.backend.create;
  const sharedEntered = deferred(), sharedRelease = deferred();
  const snapshotEntered = deferred(), snapshotRelease = deferred();
  const storageIds = [];
  f.backend.create = async function (...args) {
    storageIds.push(args[0].id);
    if (args[0].id === 'shared-inflight') { sharedEntered.resolve(); await sharedRelease.promise; }
    if (args[0].id === 'snapshot-inflight') { snapshotEntered.resolve(); await snapshotRelease.promise; }
    return Reflect.apply(originalCreate, this, args);
  };
  const unknown = id => {
    const creation = buildForkCreation(f.data, id, { at: f.parent.seq - 1,
      meta: { parentSession: f.parent.id } });
    creation.options.parentSource.sessionId = 'not-live';
    return creation;
  };
  try {
    const shared = f.fork('shared-inflight');
    await sharedEntered.promise;
    assert.equal(f.handler.stats.active, 1);
    assert.ok(f.handler.stats.reservedBytes > 0);
    const waiting = unknown('unknown-overlap');
    const queued = f.service.create(waiting.header, waiting.options);
    waiting.options.seed[1] = {};
    assert.deepEqual(storageIds, ['shared-inflight']);
    assert.equal(await f.backend.hasStoredJsonl('unknown-overlap'), false);
    sharedRelease.resolve();
    const sharedData = await shared;
    await sharedData.close();
    const detached = await queued;
    assert.deepEqual(detached.eventAt(1), f.values[1]);
    await detached.close();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.handler.stats.active, 0);
    assert.equal(f.handler.stats.reservedBytes, 0);
    const creation = unknown('snapshot-inflight');
    const snapshot = f.service.create(creation.header, creation.options);
    await snapshotEntered.promise;
    assert.equal(f.handler.stats.active, 1, 'native fallback snapshot owns the exclusive reservation');
    assert.ok(f.handler.stats.reservedBytes > 0);
    snapshotRelease.resolve();
    const snapshotData = await snapshot;
    await snapshotData.close();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.handler.stats.active, 0);
    assert.equal(f.handler.stats.queued, 0);
    assert.equal(f.handler.stats.reservedBytes, 0);
    assert.equal(f.handler.stats.queuedBytes, 0);
  } finally {
    sharedRelease.resolve(); snapshotRelease.resolve();
    f.backend.create = originalCreate;
  }
});

test('low heap headroom triggers smaller batches without rejecting a verified fork', installed, async t => {
  const f = await setup(t, { usage: () => ({ heapUsed: 1000 * MB, rss: 1100 * MB }),
    heapLimit: () => 1024 * MB });
  const child = await f.fork('no-headroom');
  assert.equal(await f.backend.hasStoredJsonl('no-headroom'), true);
  assert.equal(f.handler.stats.pressureYields, 1);
  assert.equal(f.handler.stats.refused, 0);
  await child.close();
  assert.strictEqual(f.parent.eventAt(0), f.parentView);
  assert.equal(f.parent.seq, f.values.length);
});

test('many simultaneous forks finish with the original cut while earlier children remain open', installed, async t => {
  const f = await setup(t, { usage: () => ({ heapUsed: 2940 * MB }) });
  const work = Array.from({ length: 24 }, (_, i) => f.fork(`child-${i}`));
  f.parent.append('user/message', message('later'), { surfaceOp: 'append' });
  assert.equal(f.handler.stats.queued, 23);
  const children = await Promise.all(work);
  assert.equal(f.handler.stats.refused, 0);
  assert.equal(f.handler.stats.maxActive, 1);
  for (const child of children) {
    assert.equal(child.inheritedEventCount, f.values.length);
    assert.deepEqual(structuredClone(child.snapshotEvents(0, f.values.length)), f.values);
    await child.close();
  }
});

test('large inherited restores join the fork queue before native read and can fork again', installed, async t => {
  const history = createHistoryQueue(), rows = [];
  const f = await setup(t, { history });
  const cfg = normalizeConfig({ lazyOpenMinMB: 1, dryRun: false });
  const { randomBytes } = await import('node:crypto');
  for (let i = 0; i < 36; i++) f.parent.append('user/message', message(`bulk${i}`, randomBytes(40000).toString('base64')), { surfaceOp: 'append' });
  await f.data.flush();
  const child = await f.fork('large-branch');
  await child.close();
  const api = host('@deepseek-ai/dsh-session');
  const guard = { known: api.KNOWN_SESSION_EVENT_TYPES, adopt: api.adoptSessionEvent, resolved: true,
    validateStoredEvents: host('@deepseek-ai/dsh-session-persistence').validateStoredEvents,
    catalog: host('@deepseek-ai/dsh-session-format-catalog').sessionFormatCatalog };
  const stop = installLazyOpen({ ctx: f.ctx, cfg, guard, pool: f.pool, history, record: row => rows.push(row),
    handleForFile: file => f.pool.createHandle(file, { validate: makeEventGuard(guard, file) }) });
  const stopOpen = installHistoryOpens(f.service, f.backend, cfg, history);
  assert.ok(stop && stopOpen);
  t.after(() => { stopOpen(); stop(); });
  const release = deferred(), queued = deferred();
  const run = history.run;
  history.run = (kind, ...args) => { if (kind === 'open') queued.resolve(); return run(kind, ...args); };
  const blocker = history.run('fork', undefined, () => release.promise);
  const loading = f.service.open('large-branch', { mode: 'write' });
  await Promise.race([queued.promise, loading]);
  assert.equal(history.stats.queued, 1);
  assert.equal(f.backend.tracker.writers.has('large-branch'), false);
  release.resolve(); await blocker;
  const data = await loading;
  assert.equal(rows.find(x => x.event === 'branch-open')?.views, f.parent.seq, JSON.stringify(rows));
  const restored = Session.fromData(data, { mode: 'restore' });
  f.live.set(restored.id, restored);
  assert.deepEqual(restored.deriveMessages(), f.parent.deriveMessages());
  const second = await restored.readonlyView().fork('after-restore', { at: restored.seq - 1, meta: { parentSession: restored.id } });
  assert.deepEqual(structuredClone(second.eventAt(48)), structuredClone(f.parent.eventAt(48)));
  await second.close(); await data.close();
  assert.equal(history.stats.active, null);
});

test('same-turn admission accounts for the active reservation and detached queued seed', installed, async t => {
  const f = await setup(t, { heapLimit: () => 723 * MB }); // 128 used + 512 headroom + 80 active + 3 spare
  const first = f.fork('reserved');
  assert.ok(f.handler.stats.reservedBytes >= 80 * MB);
  const mixed = id => {
    const creation = buildForkCreation(f.data, id, { at: f.parent.seq - 1, meta: { parentSession: f.parent.id } });
    const event = structuredClone(creation.options.seed[1]);
    event.data.content[0].text = 'x'.repeat(MB);
    creation.options.seed[1] = event;
    return f.service.create(creation.header, creation.options);
  };
  const second = mixed('fits-queue');
  assert.ok(f.handler.stats.queuedBytes >= 2 * MB);
  const third = mixed('more-copies');
  const children = await Promise.all([first, second, third]);
  assert.equal(children[1].eventAt(1).data.content[0].text.length, MB);
  assert.equal(await f.backend.hasStoredJsonl('more-copies'), true);
  assert.equal(f.handler.stats.queuedBytes, 0);
  assert.equal(f.handler.stats.reservedBytes, 0);
  await Promise.all(children.map(child => child.close()));
});

test('large detaches and unknown native fallback are bounded even with a generous heap', installed, async t => {
  const f = await setup(t);
  const part = { type: 'text', text: 'x'.repeat(MB) };
  for (const id of ['mixed-large', 'unknown-large']) {
    const creation = buildForkCreation(f.data, id, { at: f.parent.seq - 1, meta: { parentSession: f.parent.id } });
    const borrowed = structuredClone(creation.options.seed[1]);
    borrowed.data.content = new Array(17).fill(part); // JSON expands each occurrence, not just the first
    creation.options.seed[1] = borrowed;
    if (id === 'unknown-large') creation.options.parentSource.sessionId = 'not-live';
    await assert.rejects(f.service.create(creation.header, creation.options), { code: 'SESSION_REAPER_FORK_HEADROOM' });
    assert.equal(await f.backend.hasStoredJsonl(id), false);
    assert.equal(f.backend.tracker.writers.has(id), false);
  }
  assert.equal(f.handler.stats.refused, 2);
  assert.equal(f.handler.stats.active, 0);
  assert.equal(f.handler.stats.queuedBytes, 0);
  assert.equal(Object.isFrozen(part), false);
});

test('an invalid inherited suffix cannot bypass native snapshot marker validation', installed, async t => {
  const f = await setup(t);
  const creation = buildForkCreation(f.data, 'bad-marker', { at: f.parent.seq - 1, meta: { parentSession: f.parent.id } });
  creation.options.seed[f.parent.seq] = { ...f.values[1], seq: f.parent.seq };
  await assert.rejects(f.service.create(creation.header, creation.options), /mark its inherited cut/);
  assert.equal(await f.backend.hasStoredJsonl('bad-marker'), false);
});

test('fork residency declines unsupported or absent persistence providers', installed, async t => {
  const f = await setup(t);
  const common = { service: f.service, sessions: { get: id => f.live.get(id) },
    cfg: normalizeConfig({ dryRun: false }), pool: f.pool };
  assert.equal(createForkSeedHandler({ ...common, persistence: undefined }), null);
  assert.equal(createForkSeedHandler({ ...common, persistence: { create() {} } }), null);
});

test('absolute Host argv anchor supports shared forks without DSH_INSTALL_DIR', installed, async t => {
  const previousInstallDir = process.env.DSH_INSTALL_DIR;
  const previousArgv = process.argv[1];
  try {
    delete process.env.DSH_INSTALL_DIR;
    process.argv[1] = path.join(installDir, 'package.json');
    const f = await setup(t);
    const childData = await f.fork('argv-anchor-child');
    assert.equal(f.handler.stats.sharedForks, 1);
    assert.equal(childData.eventAt(0).__lazy, true);
    assert.notStrictEqual(childData.eventAt(0).__owner, f.parentView.__owner);
    assert.deepEqual(structuredClone(childData.eventAt(0)), f.values[0]);
    await childData.close();
  } finally {
    if (previousInstallDir === undefined) delete process.env.DSH_INSTALL_DIR;
    else process.env.DSH_INSTALL_DIR = previousInstallDir;
    process.argv[1] = previousArgv;
  }
});

test('recovered parent shares frozen history and copies only unfrozen interrupted closers', installed, async t => {
  const f = await setup(t);
  // Leave a turn open on disk, close, and reopen through the real provider. Its
  // openWrite() path synthesizes interrupted closers whose outer envelopes stay
  // unfrozen in the live parent's data.events.
  f.parent.append('turn/start', { turn: 1 });
  f.parent.append('step/start', { turn: 1, step: 1 });
  await f.data.flush();
  await f.data.close();
  const reopened = await f.service.open('parent', { mode: 'write' });
  const parent = Session.fromData(reopened, { mode: 'restore' });
  f.live.set(parent.id, parent);
  const values = structuredClone(parent.snapshotEvents());
  const unfrozen = [];
  for (let seq = 0; seq < parent.seq; seq++) if (!Object.isFrozen(parent.eventAt(seq))) unfrozen.push(seq);
  assert.equal(unfrozen.length, 2, 'step/end and turn/end recovery closers are unfrozen');
  assert.equal(values[unfrozen[0]].type, 'step/end');
  assert.equal(values[unfrozen[1]].type, 'turn/end');
  const fallbackBefore = f.handler.stats.fallbackForks;
  const childData = await parent.readonlyView().fork('recovered-child', { at: parent.seq - 1,
    meta: { parentSession: parent.id, origin: 'subagent', delegationDepth: 1 } });
  const child = Session.fromData(childData, { mode: 'create' });
  assert.equal(f.handler.stats.sharedForks, 1);
  assert.equal(f.handler.stats.fallbackForks, fallbackBefore);
  assert.equal(f.handler.stats.copiedPrefixEvents, unfrozen.length);
  assert.equal(child.inheritedEventCount, parent.seq);
  assert.deepEqual(structuredClone(child.snapshotEvents(0, parent.seq)), values);
  assert.strictEqual(child.eventAt(1), parent.eventAt(1), 'ordinary frozen prefix stays shared');
  for (const seq of unfrozen) {
    assert.strictEqual(Object.isFrozen(parent.eventAt(seq)), false, 'the live parent is not mutated');
    assert.strictEqual(Object.isFrozen(child.eventAt(seq)), true, 'the child only receives a frozen copy');
    assert.notStrictEqual(child.eventAt(seq), parent.eventAt(seq), 'unfrozen parent events are never shared');
    assert.deepEqual(child.eventAt(seq), values[seq]);
  }
  await Promise.all([childData.close(), reopened.close()]);
});
