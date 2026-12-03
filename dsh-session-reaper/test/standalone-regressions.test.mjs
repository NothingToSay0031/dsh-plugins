import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  byteWindow,
  clearHydration,
  createLogIndex,
  eventBytes,
  hydrationStats,
  isHydrated,
  lazyEvent,
  setHydrationLimit,
  substituteLog,
} from '../lazy.mjs';
import { createLogIndexPool, createRetiredIndexCache } from '../index-pool.mjs';

function frameOf(records) {
  return zlib.zstdCompressSync(Buffer.from(`${records.map(record => JSON.stringify(record)).join('\n')}\n`));
}

function rawFrameOf(records) {
  const text = Buffer.from(`${records.map(record => JSON.stringify(record)).join('\n')}\n`);
  assert.ok(text.length < 128 * 1024);
  const block = Buffer.alloc(3);
  block.writeUIntLE((text.length << 3) | 1, 0, 3);
  // Raw blocks preserve byte offsets when an equal-length payload is rewritten.
  return Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0, 0x40]), block, text]);
}

function eventsOf(text, count = 3) {
  return Array.from({ length: count }, (_, seq) => ({
    type: 'tool/result', seq, time: seq, data: { text: `${text}-${seq}` },
  }));
}

function environment(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reaper-standalone-regressions-'));
  const retired = createRetiredIndexCache();
  const pools = [];
  const indexes = [];
  const previous = hydrationStats();
  t.after(() => {
    for (const pool of pools) pool.close();
    for (const index of indexes) index.close(false);
    for (const entry of retired.entries.values()) entry.index.close(false);
    retired.entries.clear();
    clearHydration();
    setHydrationLimit(previous.limit, previous.byteLimit);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  clearHydration();
  return {
    retired,
    log(name, events = eventsOf(name), encode = frameOf) {
      const file = path.join(dir, `${name}.zstd`);
      const cacheFile = path.join(dir, `${name}.idx`);
      const header = { type: 'session', id: name, padding: 'h'.repeat(300) };
      const bytes = Buffer.concat([encode([header]), ...events.map(event => encode([event]))]);
      fs.writeFileSync(file, bytes);
      return { file, cacheFile, header, events, bytes };
    },
    index(source) {
      const index = createLogIndex(source.file, { chunkBytes: 64 * 1024 });
      indexes.push(index);
      index.advance(Infinity);
      return index;
    },
    pool(options = {}) {
      const pool = createLogIndexPool({ maxEntries: 2, maxBytes: 1024 * 1024, ...options, retiredCache: retired });
      pools.push(pool);
      return pool;
    },
  };
}

function ready(pool, source, validate) {
  const owner = pool.createHandle(source.file, { cacheFile: source.cacheFile, chunkBytes: 64 * 1024, validate });
  pool.use(owner, index => {
    index.advance(Infinity);
    assert.equal(index.complete, true);
    index.saveCache();
    assert.ok(fs.statSync(source.cacheFile).size > 0);
  });
  return owner;
}

function nestedEvent(depth, leaf) {
  let data = leaf;
  for (let i = 0; i < depth; i++) data = i % 2 === 0 ? { next: data } : [data];
  return { type: 'tool/result', seq: 0, data };
}

function assertNoHydration() {
  assert.equal(hydrationStats().cached, 0);
  assert.equal(hydrationStats().bytes, 0);
}

function assertIdleBound(retired) {
  assert.ok(retired.entries.size <= 1);
  for (const entry of retired.entries.values()) {
    assert.equal(entry.uses, 0);
    assert.ok(entry.index.retainedBytes() <= entry.byteLimit);
  }
}

test('eventBytes reaches a payload beneath 20000 alternating object and array levels', () => {
  const depth = 20_000;
  const small = eventBytes(nestedEvent(depth, 'x'));
  const large = eventBytes(nestedEvent(depth, 'x'.repeat(4096)));
  assert.ok(Number.isFinite(small));
  assert.ok(small >= depth * 32);
  assert.equal(large - small, 2 * (4096 - 1));
});

test('eventBytes terminates on self, mutual and array cycles without double-counting objects', () => {
  const event = { type: 'tool/result', seq: 0, data: { text: 'c'.repeat(2048) } };
  event.data.self = event.data;
  event.data.parent = event;
  event.data.links = [event, event.data];
  event.data.links.push(event.data.links);
  const withoutBackEdges = {
    type: event.type, seq: 0,
    data: { text: event.data.text, self: null, parent: null, links: [null, null, null] },
  };
  const bytes = eventBytes(event);
  assert.ok(Number.isFinite(bytes));
  assert.ok(bytes >= 4096);
  assert.equal(bytes, eventBytes(withoutBackEdges));
});

for (const location of ['data', 'deep descendant']) {
  test(`eventBytes does not invoke a ${location} accessor and budgets it as Infinity`, () => {
    let calls = 0;
    const target = {};
    Object.defineProperty(target, 'data', {
      enumerable: true,
      get() { calls++; throw new Error('payload accessor must not run'); },
    });
    const event = location === 'data' ? target : nestedEvent(20_000, target);
    assert.equal(eventBytes(event), Infinity);
    assert.equal(eventBytes(event), Infinity);
    const newest = eventsOf('newest', 1)[0];
    assert.deepEqual(byteWindow([event, newest], 0, 4096), { from: 1, bytes: eventBytes(newest) });
    assert.deepEqual(byteWindow([event], 0, 4096), { from: 0, bytes: Infinity });
    assert.equal(calls, 0);
  });
}

for (const failure of ['false', 'throw']) {
  test(`substituteLog retries from the first replaceEvent callback that ${failure === 'throw' ? 'throws' : 'returns false'}`, t => {
    const env = environment(t);
    const source = env.log('replace', eventsOf('replace', 4));
    const index = env.index(source);
    const log = [source.header, ...source.events.map(event => structuredClone(event))];
    const originals = [...log];
    const called = [];
    const first = substituteLog(log, index, {
      from: 1, keepFrom: log.length, types: ['tool/result'],
      replaceEvent(position, original, view) {
        called.push(position);
        assert.equal(log[position], original);
        if (position === 2 || position === 4) {
          if (failure === 'throw') throw new Error('replacement rejected');
          return false;
        }
        log[position] = view;
        return true;
      },
    });
    assert.deepEqual(first, { substituted: 2, skipped: 0, pending: 0, failures: 2, decidedThrough: 2, scanned: 4 });
    assert.deepEqual(called, [1, 2, 3, 4]);
    assert.equal(log[2], originals[2]);
    assert.equal(log[4], originals[4]);
    const decided = [log[1], log[3]];
    called.length = 0;
    const retried = substituteLog(log, index, {
      from: first.decidedThrough, keepFrom: log.length, types: ['tool/result'],
      replaceEvent(position, original, view) {
        assert.equal(log[position], original);
        called.push(position);
        log[position] = view;
        return true;
      },
    });
    assert.deepEqual(retried, { substituted: 2, skipped: 1, pending: 0, failures: 0, decidedThrough: 5, scanned: 3 });
    assert.deepEqual(called, [2, 4]);
    assert.equal(log[1], decided[0]);
    assert.equal(log[3], decided[1]);
    assertNoHydration();
    for (let i = 1; i < log.length; i++) {
      assert.equal(Object.isFrozen(log[i]), true);
      assert.deepEqual(log[i].data, source.events[i - 1].data);
    }
  });
}

test('undurable events keep the retry watermark until each appended frame is indexed', t => {
  const env = environment(t);
  const events = eventsOf('pending', 4);
  const source = env.log('pending', events.slice(0, 2));
  const index = env.index(source);
  const log = [source.header, ...events.map(event => structuredClone(event))];
  const first = substituteLog(log, index, { keepFrom: log.length, types: ['tool/result'] });
  assert.deepEqual(first, { substituted: 2, skipped: 0, pending: 2, failures: 0, decidedThrough: 3, scanned: 5 });
  assert.equal(log[3].__lazy, undefined);
  assert.equal(log[4].__lazy, undefined);
  const waiting = substituteLog(log, index, { from: first.decidedThrough, keepFrom: log.length, types: ['tool/result'] });
  assert.deepEqual(waiting, { substituted: 0, skipped: 0, pending: 2, failures: 0, decidedThrough: 3, scanned: 2 });
  let from = waiting.decidedThrough;
  for (const seq of [2, 3]) {
    fs.appendFileSync(source.file, frameOf([events[seq]]));
    index.advance(Infinity);
    const result = substituteLog(log, index, { from, keepFrom: log.length, types: ['tool/result'] });
    assert.deepEqual(result, {
      substituted: 1, skipped: 0, pending: 3 - seq, failures: 0, decidedThrough: seq + 2, scanned: log.length - from,
    });
    assert.equal(log[seq + 1].__lazy, true);
    assert.deepEqual(log[seq + 1].data, events[seq].data);
    from = result.decidedThrough;
  }
  assert.equal(from, log.length);
});

test('oversized hydration reparses on every read without an off-budget retained payload', t => {
  const env = environment(t);
  setHydrationLimit(8, 64 * 1024);
  const events = eventsOf('small', 2);
  events[0].data.text = 'x'.repeat(2048);
  const source = env.log('oversized', events);
  const pool = env.pool();
  const calls = [0, 0];
  const owner = ready(pool, source, event => { calls[event.seq]++; return event; });
  const large = lazyEvent(events[0], 0, owner.hydrate);
  const small = lazyEvent(events[1], 1, owner.hydrate);
  assert.deepEqual(small.data, events[1].data);
  const baseline = hydrationStats();
  assert.equal(baseline.cached, 1);
  const first = large.data;
  const second = large.data;
  assert.deepEqual(first, events[0].data);
  assert.deepEqual(second, first);
  assert.notEqual(second, first);
  assert.deepEqual(calls, [2, 1]);
  assert.equal(isHydrated(0, owner.hydrate), false);
  assert.equal(isHydrated(1, owner.hydrate), true);
  assert.deepEqual(hydrationStats(), baseline);
});

test('residual reads reuse one retired table after close without repopulating hydration', t => {
  const env = environment(t);
  const source = env.log('residual');
  const pool = env.pool();
  let calls = 0;
  const owner = ready(pool, source, event => { calls++; return event; });
  const view = lazyEvent(source.events[0], 0, owner.hydrate);
  const warm = view.data;
  assert.equal(isHydrated(0, owner.hydrate), true);
  pool.close();
  assert.equal(pool.stats().entries, 0);
  assert.equal(pool.stats().bytes, 0);
  assert.equal(pool.stats().coldOnly, true);
  const first = view.data;
  assert.notEqual(first, warm);
  assert.equal(calls, 2);
  const retiredIndex = env.retired.entries.get(owner).index;
  const close = t.mock.method(retiredIndex, 'close');
  const closeFd = t.mock.method(retiredIndex, 'closeFd');
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(view.data, source.events[0].data);
    assert.deepEqual(owner.hydrate(2).data, source.events[2].data);
    assert.equal(env.retired.entries.get(owner).index, retiredIndex);
    assertIdleBound(env.retired);
    assertNoHydration();
  }
  assert.equal(calls, 8);
  // Reuse the same bounded table/frame, releasing only fd and transient I/O per idle read.
  assert.equal(close.mock.callCount(), 0);
  assert.equal(closeFd.mock.callCount(), 6);
  assert.equal(pool.stats().entries, 0);
  // Closing the residual operation also releases the real OS descriptor before store teardown.
  const closes = t.mock.method(fs, 'closeSync');
  assert.deepEqual(view.data, source.events[0].data);
  assert.ok(closes.mock.callCount() > 0);
});

test('closed pool generations share a single idle retired table and close superseded readers', t => {
  const env = environment(t);
  const source = env.log('generations');
  const generations = Array.from({ length: 3 }, () => {
    const pool = env.pool();
    const owner = ready(pool, source);
    pool.close();
    return { pool, owner, view: lazyEvent(source.events[1], 1, owner.hydrate) };
  });
  let previous;
  for (const generation of [...generations, generations[0]]) {
    assert.deepEqual(generation.view.data, source.events[1].data);
    assertIdleBound(env.retired);
    assert.equal(env.retired.entries.size, 1);
    assert.equal(env.retired.entries.has(generation.owner), true);
    const index = env.retired.entries.get(generation.owner).index;
    if (previous) {
      assert.notEqual(index, previous.index);
      assert.equal(previous.close.mock.callCount(), 1);
    }
    previous = { index, close: t.mock.method(index, 'close') };
    assert.equal(generation.pool.stats().entries, 0);
    assertNoHydration();
  }
});

for (const maxBytes of [1024 * 1024, 1]) {
  test(`nested retired leases stay pinned and trim to the ${maxBytes}-byte idle limit on release`, t => {
    const env = environment(t);
    const a = env.log('outer');
    const b = env.log('inner');
    const outerPool = env.pool({ maxBytes });
    const innerPool = env.pool({ maxBytes });
    const outer = ready(outerPool, a);
    const inner = ready(innerPool, b);
    outerPool.close();
    innerPool.close();
    let outerClose;
    outerPool.use(outer, index => {
      index.advance(Infinity);
      assert.deepEqual(index.hydrate(0).data, a.events[0].data);
      outerClose = t.mock.method(index, 'close');
      let innerClose;
      innerPool.use(inner, other => {
        other.advance(Infinity);
        assert.deepEqual(other.hydrate(0).data, b.events[0].data);
        innerClose = t.mock.method(other, 'close');
        assert.equal(env.retired.entries.size, 2);
        outerPool.use(outer, nested => {
          assert.equal(nested, index);
          assert.equal(env.retired.entries.get(outer).uses, 2);
          assert.equal(env.retired.entries.get(inner).uses, 1);
          assert.deepEqual(nested.hydrate(1).data, a.events[1].data);
        });
        assert.equal(outerClose.mock.callCount(), 0);
        assert.equal(innerClose.mock.callCount(), 0);
      });
      assert.equal(innerClose.mock.callCount(), 1);
      assert.equal(outerClose.mock.callCount(), 0);
      assert.equal(env.retired.entries.size, 1);
      assert.equal(env.retired.entries.get(outer).uses, 1);
      const failure = new Error('nested lease failed');
      assert.throws(() => outerPool.use(outer, nested => {
        assert.equal(nested, index);
        throw failure;
      }), error => error === failure);
      assert.equal(env.retired.entries.get(outer).uses, 1);
      assert.deepEqual(index.hydrate(2).data, a.events[2].data);
      assert.equal(outerClose.mock.callCount(), 0);
    });
    assertIdleBound(env.retired);
    assert.equal(env.retired.entries.size, maxBytes === 1 ? 0 : 1);
    assert.equal(outerClose.mock.callCount(), maxBytes === 1 ? 1 : 0);
    assertNoHydration();
  });
}

test('a cached payload hit rejects a same-size rewrite beyond the source prefix', t => {
  const env = environment(t);
  const events = eventsOf('before');
  const source = env.log('rewrite', events, rawFrameOf);
  fs.utimesSync(source.file, new Date('2024-01-01T00:00:00Z'), new Date('2024-01-01T00:00:00Z'));
  const before = fs.statSync(source.file);
  const pool = env.pool();
  const owner = ready(pool, source);
  const view = lazyEvent(events[2], 2, owner.hydrate);
  assert.deepEqual(view.data, events[2].data);
  assert.deepEqual(lazyEvent(events[0], 0, owner.hydrate).data, events[0].data);
  assert.equal(hydrationStats().cached, 2);
  assert.equal(isHydrated(2, owner.hydrate), true);
  const close = pool.use(owner, index => t.mock.method(index, 'close'));
  const changed = { ...events[2], data: { text: 'after!-2' } };
  const rewritten = Buffer.concat([
    rawFrameOf([source.header]), rawFrameOf([events[0]]), rawFrameOf([events[1]]), rawFrameOf([changed]),
  ]);
  assert.equal(rewritten.length, source.bytes.length);
  assert.deepEqual(rewritten.subarray(0, 256), source.bytes.subarray(0, 256));
  assert.notDeepEqual(rewritten, source.bytes);
  fs.writeFileSync(source.file, rewritten);
  fs.utimesSync(source.file, new Date('2024-01-02T00:00:00Z'), new Date('2024-01-02T00:00:00Z'));
  const after = fs.statSync(source.file);
  assert.equal(after.size, before.size);
  assert.notEqual(after.mtimeMs, before.mtimeMs);
  assert.throws(() => view.data, /rewritten|stale/);
  assert.equal(pool.isInvalid(owner), true);
  assert.equal(pool.stats().entries, 0);
  assert.equal(close.mock.callCount(), 1);
  assertNoHydration();
  assert.throws(() => view.data, /stale/);
  const fresh = ready(pool, source);
  assert.deepEqual(fresh.hydrate(2).data, changed.data);
});

for (const state of ['warm', 'evicted']) {
  test(`cached hits accept append-only growth while the table is ${state} and hydrate the new tail`, t => {
    const env = environment(t);
    const source = env.log('append');
    fs.utimesSync(source.file, new Date('2024-01-01T00:00:00Z'), new Date('2024-01-01T00:00:00Z'));
    const pool = env.pool({ maxEntries: 1 });
    let calls = 0;
    const owner = ready(pool, source, event => { calls++; return event; });
    const view = lazyEvent(source.events[0], 0, owner.hydrate);
    const cached = view.data;
    assert.equal(isHydrated(0, owner.hydrate), true);
    if (state === 'evicted') {
      ready(pool, env.log('other'));
      assert.equal(pool.has(owner), false);
    }
    const next = { type: 'tool/result', seq: 3, time: 3, data: { text: 'appended-tail' } };
    fs.appendFileSync(source.file, frameOf([next]));
    fs.utimesSync(source.file, new Date('2024-01-02T00:00:00Z'), new Date('2024-01-02T00:00:00Z'));
    assert.ok(fs.statSync(source.file).size > source.bytes.length);
    assert.equal(view.data, cached);
    assert.equal(calls, 1);
    assert.equal(pool.isInvalid(owner), false);
    assert.deepEqual(owner.hydrate(3), next);
    assert.equal(calls, 2);
    assert.equal(view.data, cached);
    assert.equal(view.__owner, owner.hydrate);
    pool.use(owner, index => {
      assert.equal(index.lastSeq, 3);
      assert.equal(index.scannedTo, fs.statSync(source.file).size);
      assert.equal(index.scanState(), 'idle');
    });
  });
}
