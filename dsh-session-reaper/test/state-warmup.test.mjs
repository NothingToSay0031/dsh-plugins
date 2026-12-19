import test from 'node:test';
import assert from 'node:assert/strict';
import { installed, host, Session } from './installed-fixture.mjs';
import { warmStates, installRestoreWarmup } from '../state-warmup.mjs';
import { lazyEvent, clearHydration } from '../lazy.mjs';

async function fixture(t) {
  const { Context } = host('@deepseek-ai/cordis');
  const { PersistedSessionDataService } = host('@deepseek-ai/dsh-session-data-persisted');
  const ctx = new Context();
  const service = new PersistedSessionDataService(ctx);
  const data = await service.create('warmup-test');
  let reads = 0;
  const events = Array.from({ length: 2048 }, (_, seq) => Object.freeze({ type: 'user/message', time: seq, seq,
    surfaceOp: 'append', data: Object.freeze({ id: `m${seq}` }) }));
  const hydrate = seq => { reads++; return events[seq]; };
  data.append(events.map(event => Object.freeze(lazyEvent(event, event.seq, hydrate))));
  const register = (key, apply = state => state + 1) => service.register({ key, init: () => 0, apply });
  t.after(async () => { clearHydration(); await data.close(); await ctx.fiber.dispose(); });
  return { service, data, register, reads: () => reads };
}

test('resident append marker survives rebind, never invokes payload or old accessors', () => {
  let reads = 0;
  const original = { type: 'user/message', seq: 0, time: 0, data: { id: 'a' }, surfaceOp: 'append' };
  const fail = () => { throw Error('old owner'); };
  const view = Object.freeze(lazyEvent(original, 0, fail));
  const next = lazyEvent(view, 0, () => { reads++; return original; });
  assert.equal(next.surfaceOp, 'append');
  assert.deepEqual(Object.keys(next), Object.keys(original));
  assert.equal(reads, 0);
  assert.deepEqual(structuredClone(next), original);
  assert.equal(reads, 1);
  const old = { ...original, get surfaceOp() { return fail(); } };
  const rebound = lazyEvent(old, 0, () => original);
  assert.equal(typeof Object.getOwnPropertyDescriptor(rebound, 'surfaceOp').get, 'function');
  assert.equal(rebound.surfaceOp, 'append');
  clearHydration();
});

test('installed Session replay reads no append payload, native warmup respects first read and tail', installed, async t => {
  const f = await fixture(t);
  const session = Session.fromData(f.data, { mode: 'create' });
  assert.equal(f.reads(), 0);
  let calls = 0;
  const sum = await f.register('sum', (n, event) => { calls++; return n + (event.data.id ? event.seq : 0); });
  await f.register('total');
  const report = await warmStates(f.service, f.data, { eventsPerSlice: 64 }, () => true);
  assert.equal(report.prepared, 2, JSON.stringify(report));
  assert.ok(report.slices >= 64);
  assert.equal(sum.stateOf(session), 2047 * 1024);
  assert.equal(f.data.getState('total').value, session.seq);
  assert.equal(calls, session.seq);
  session.append('user/message', { id: 'next', role: 'user', source: { kind: 'user' }, content: [] }, { surfaceOp: 'append' });
  // Session.fromData inserts an end-seed marker before the first user append.
  assert.equal(sum.stateOf(session), 2047 * 1024 + session.seq - 1);
  assert.equal(calls, session.seq);
});

test('many state keys share scheduling while keeping exact native results and cancellation points', installed, async t => {
  const f = await fixture(t);
  for (let i = 0; i < 64; i++) await f.register('key' + i, (n, e) => n + i + e.seq);
  let active = true;
  const cancelled = warmStates(f.service, f.data, { eventsPerSlice: 128 }, () => active);
  active = false;
  assert.equal((await cancelled).status, 'interrupted');
  const result = await warmStates(f.service, f.data, { eventsPerSlice: 128, sliceBudgetMs: 1000 }, () => true);
  assert.equal(result.prepared, 64);
  assert.equal(result.slices, 64);
  for (let i = 0; i < 64; i++) assert.equal(f.data.getState('key' + i).value, 2048 * i + 2047 * 1024);
});

test('retirement, existing readers, generation replacement and failed keys never publish a partial state', installed, async t => {
  const f = await fixture(t);
  const first = await f.register('first');
  const old = await f.register('generation');
  await f.register('bad', (n, e) => { if (e.seq === 20) throw Error('deliberate'); return n + 1; });
  const view = f.data.readonlyView();
  const entries = f.service.states.entries;
  let active = true;
  const pending = warmStates(f.service, f.data, {}, () => active);
  active = false;
  assert.equal((await pending).status, 'interrupted');
  assert.ok([...entries.values()].every(entry => !entry.cells.has(view)));
  const again = warmStates(f.service, f.data, {}, () => true);
  assert.equal(first.stateOf(view), 2048);
  const read = entries.get('first').cells.get(view);
  await old.dispose();
  const fresh = await f.register('generation', n => n + 2);
  assert.equal((await again).prepared, 0);
  assert.equal(entries.get('first').cells.get(view), read);
  assert.ok(!entries.get('bad').cells.has(view));
  assert.equal(fresh.stateOf(view), 4096);
  assert.equal(f.data.getState('bad').meta.seq, 19);
  assert.equal((await warmStates({}, f.data, {}, () => true)).status, 'unsupported');
});

test('restore hook accepts only the native writable route and respects later owners', installed, async t => {
  const f = await fixture(t);
  const previous = f.service.openWrite;
  const install = () => installRestoreWarmup(f.service, {}, () => true, () => {});
  const stop = install();
  assert.equal(typeof stop, 'function');
  assert.equal(install(), null);
  stop();
  assert.equal(f.service.openWrite, previous);
  const stop2 = install();
  const replacement = () => {};
  f.service.openWrite = replacement;
  stop2();
  assert.equal(f.service.openWrite, replacement);
  delete f.service.openWrite;
});
