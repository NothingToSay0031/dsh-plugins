import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { installed, host } from './installed-fixture.mjs';
import { installSwitchReads } from '../switch-history.mjs';

// Real query service and reader. All persistence and history are synthetic.
function fixture(t) {
  const { Context } = host('@deepseek-ai/cordis');
  const { SessionQueryEngine } = host('@deepseek-ai/dsh-session-query');
  const ctx = new Context();
  const engine = new SessionQueryEngine(ctx, { preparedSessionCacheSize: 1 });
  const sample = { opens: 0, stats: 0, projections: 0, revision: 'r1', live: new Map(), identity: Symbol('p') };
  const cut = id => ({ header: { id, cwd: 'test' }, revision: sample.revision });
  const services = {
    sessions: { get: id => sample.live.get(id) },
    sessionPersistence: { get identity() { return sample.identity; }, async stat(id) {
      sample.stats++; sample.onStat?.(sample.stats); return cut(id);
    } },
    sessionData: { async open(id, options) {
      const { header, revision } = cut(id);
      const call = ++sample.opens;
      if (sample.open) await sample.open(id, call, options.signal);
      const events = Object.freeze(Array.from({ length: sample.size ?? 10 }, (_, seq) => Object.freeze({ seq, revision })));
      return { header, inheritedEventCount: 0, seq: events.length, snapshotEvents: () => events };
    } },
    sessionProjections: { getProjections(data) { sample.projections++; return { asOfSeq: data.seq - 1, values: {} }; } },
  };
  for (const [name, value] of Object.entries(services)) { ctx.reflect.provide(name); ctx.set(name, value); }
  const query = ctx.get('sessionQuery');
  const activate = () => {
    const stop = installSwitchReads(query);
    assert.equal(typeof stop, 'function');
    t.after(stop);
    return stop;
  };
  t.after(() => ctx.fiber.dispose());
  return { query, engine, sample, activate, read: (id = 'a', options) => query.observeSession(id, options) };
}

test('unknown readers remain untouched', () => {
  assert.equal(installSwitchReads(undefined), null);
  assert.equal(installSwitchReads({ _observations: { cache: new Map(), read() {} } }), null);
});

test('parallel page, state and follow use one preparation but native independent leases and projections', installed, async t => {
  const { read, sample, activate, engine } = fixture(t);
  sample.size = 50000;
  const run = async id => {
    const results = await Promise.all(Array.from({ length: 4 }, (_, i) => read(id, { projectionMode: i % 2 ? 'none' : 'all' })));
    assert.equal(new Set(results).size, 4);
    for (let i = 0; i < results.length; i++) {
      const row = results[i];
      assert.equal(row.cursor, sample.size - 1);
      assert.equal(row.projections?.asOfSeq, i % 2 ? undefined : sample.size - 1);
      assert.equal(row.events[0].revision, 'r1');
    }
    const extra = results[0].retain();
    for (const row of results) row[Symbol.dispose]();
    assert.throws(() => results[0].retain(), /disposed/);
    extra[Symbol.dispose]();
    assert.equal(engine._observations.cache.get(id).refs, 0);
  };
  await run('before');
  assert.equal(sample.opens, 4);
  const stop = activate();
  await run('after');
  assert.equal(sample.opens, 5);
  assert.equal(sample.stats, 8);
  assert.equal(sample.projections, 4);
  assert.equal(stop.stats.waited, 3);
});

test('waiting requests recheck revision, persistence identity and live attachment independently', installed, async t => {
  for (const change of ['revision', 'identity', 'live']) {
    const { sample, activate, read } = fixture(t);
    activate();
    // First stat+load must use one stable provider. A replacement identity
    // becomes visible to the next stat, invalidating the prepared entry.
    sample.onStat = count => { if (change === 'identity' && count === 2) sample.identity = Symbol('new'); };
    sample.open = async (_, n) => {
      if (n !== 1) return;
      if (change === 'revision') sample.revision = 'r2';
      if (change === 'live') sample.live.set('a', { seq: 3, header: { id: 'a' }, readonlyView: () => ({}) });
    };
    const [a, b] = await Promise.all([read(), read()]);
    assert.equal(sample.opens, change === 'live' ? 1 : 2, change);
    assert.equal(b.source, change === 'live' ? 'live' : 'prepared');
    if (change === 'revision') assert.equal(b.events[0].revision, 'r2');
    a[Symbol.dispose](); b[Symbol.dispose]();
  }
});

test('a waiting cancellation is immediate and does not block another session or cancel the owner', installed, async t => {
  const { sample, activate, read } = fixture(t);
  const stop = activate(), gate = Promise.withResolvers();
  sample.open = id => id === 'a' ? gate.promise : undefined;
  const owner = read();
  const aborted = new AbortController();
  const waiter = read('a', { signal: aborted.signal });
  aborted.abort();
  await assert.rejects(waiter, { code: 'SESSION_QUERY_ABORTED' });
  const parallel = await read('other');
  parallel[Symbol.dispose]();
  assert.equal(stop.stats.cancelled, 1);
  gate.resolve(); (await owner)[Symbol.dispose]();
  assert.equal(sample.opens, 2);
});

test('a stalled preparation releases all waiters with independent reads at the deadline', installed, async t => {
  const { sample, activate, read } = fixture(t);
  const gate = Promise.withResolvers();
  sample.open = (_, n) => n === 1 ? gate.promise : undefined;
  const stop = activate();
  const owner = read();
  const waiters = [read(), read()];
  const results = await Promise.all(waiters);
  for (const row of results) row[Symbol.dispose]();
  assert.equal(stop.stats.timedOut, 2);
  gate.resolve(); (await owner)[Symbol.dispose]();
});

test('a failed owner never transfers failure to the next read', installed, async t => {
  const { sample, activate, read } = fixture(t);
  activate();
  sample.open = (_, n) => { if (n === 1) throw Error('synthetic failure'); };
  const [owner, waiter] = await Promise.allSettled([read(), read()]);
  assert.equal(owner.status, 'rejected');
  assert.equal(waiter.status, 'fulfilled');
  waiter.value[Symbol.dispose]();
  assert.equal(sample.opens, 2);
});

test('disposal releases waiting callers and preserves a subsequent owner', installed, async t => {
  const { sample, activate, read, query, engine } = fixture(t);
  const gate = Promise.withResolvers();
  sample.open = (_, n) => n === 1 ? gate.promise : undefined;
  const stop = activate();
  assert.equal(installSwitchReads(query), null);
  const owner = read(), waiter = read();
  await tick();
  assert.equal(sample.opens, 1);
  const later = () => {};
  engine._observations.read = later;
  stop();
  (await waiter)[Symbol.dispose]();
  assert.equal(engine._observations.read, later);
  assert.equal(sample.opens, 2);
  gate.resolve(); (await owner)[Symbol.dispose]();
});
