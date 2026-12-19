/** Regression coverage for the stable-handle, bounded heavy-index pool. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { createLogIndexPool as makePool, createRetiredIndexCache } from '../index-pool.mjs';
const retired = createRetiredIndexCache();
const createLogIndexPool = options => makePool({ ...options, retiredCache: retired });
import { clearHydration, hydrationStats, lazyEvent, substituteLog } from '../lazy.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-index-pool-test-'));
test.after(() => {
  clearHydration();
  for (const entry of retired.entries.values()) entry.index.close(false);
  retired.entries.clear();
  assert.equal(path.dirname(root), os.tmpdir());
  assert.ok(path.basename(root).startsWith('dsh-index-pool-test-'));
  fs.rmSync(root, { recursive: true, force: true });
});
let counter = 0;
function fixture(text, count = 10) {
  const dir = path.join(root, String(++counter));
  fs.mkdirSync(dir);
  const file = path.join(dir, 'session.zstd');
  const cacheFile = path.join(dir, 'table.idx');
  const events = Array.from({ length: count }, (_, seq) => ({ type: 'tool/result', seq, time: seq, data: { text: `${text}-${seq}` } }));
  const frame = (obj) => zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(obj)}\n`));
  fs.writeFileSync(file, frame({ type: 'session', id: text, createdAt: 1 }));
  for (const event of events) fs.appendFileSync(file, frame(event));
  return { file, cacheFile, events, frame };
}
function ready(pool, source) {
  const handle = pool.createHandle(source.file, { cacheFile: source.cacheFile });
  pool.use(handle, index => { index.advance(Infinity); index.saveCache(); });
  return handle;
}

test('warm reads bypass pool statistics but check source identity even on payload hits', () => {
  const a = fixture('stat-once');
  const pool = createLogIndexPool({ maxEntries: 4, maxBytes: 2 ** 24 });
  const handle = ready(pool, a);
  const view = lazyEvent(a.events[0], 0, handle.hydrate);
  const stat = fs.statSync;
  let calls = 0;
  try {
    pool.stats = () => { throw Error('unnecessary pool scan'); };
    fs.statSync = function (file, ...args) { if (file === a.file) calls++; return stat(file, ...args); };
    assert.equal(view.data.text, 'stat-once-0');
    assert.equal(calls, 1);
    assert.equal(view.data.text, 'stat-once-0');
    assert.equal(calls, 2);
    fs.truncateSync(a.file, 0);
    assert.throws(() => view.data, /rewritten|stale/);
  } finally { fs.statSync = stat; pool.close(); clearHydration(); }
});

test('ordinary leases weigh one index, nested leases and invalidations report exact live weight', () => {
  const pool = createLogIndexPool({ maxEntries: 32, maxBytes: 2 ** 28 });
  try {
    let calls = 0;
    const handles = Array.from({ length: 20 }, (_, i) => ready(pool, fixture(`pool-${i}`)));
    for (const handle of handles) pool.use(handle, index => {
      const weigh = index.retainedBytes;
      index.retainedBytes = () => { calls++; return weigh(); };
    });
    calls = 0;
    for (let i = 0; i < 100; i++) pool.use(handles[i % handles.length], () => {});
    assert.equal(calls, 100);
    pool.trimIdle();
    const start = pool.stats().bytes;
    pool.use(handles[0], a => {
      const initialA = a.retainedBytes();
      a.hydrate(2);
      pool.use(handles[1], b => {
        const initialB = b.retainedBytes();
        b.hydrate(5);
        assert.equal(pool.stats().bytes, start + a.retainedBytes() - initialA + b.retainedBytes() - initialB);
        pool.invalidate(handles[1]);
        assert.ok(pool.has(handles[1]));
      });
      assert.equal(pool.stats().bytes, start - initialA * 2 + a.retainedBytes());
      pool.use(handles[0], same => { assert.equal(same, a); same.releaseBuffers(); });
      assert.equal(pool.stats().bytes, start - initialA);
    });
  } finally { pool.close(); }
  assert.equal(pool.stats().bytes, 0);
});

test('old lazy views read identical payloads after their heavy index is evicted', () => {
  const a = fixture('A'), b = fixture('B');
  const pool = createLogIndexPool({ maxEntries: 1, maxBytes: 2 ** 24 });
  try {
    const owner = ready(pool, a);
    const view = lazyEvent(a.events[0], 0, owner.hydrate);
    ready(pool, b);
    assert.equal(pool.has(owner), false);
    assert.deepEqual(view.data, a.events[0].data);
    assert.equal(view.__owner, owner.hydrate);
    assert.equal(pool.stats().entries, 1);
  } finally { pool.close(); clearHydration(); }
});

test('each incremental pass keeps the same owner across repeated LRU eviction', () => {
  const a = fixture('growing', 60), b = fixture('other');
  const pool = createLogIndexPool({ maxEntries: 1, maxBytes: 2 ** 24 });
  try {
    const owner = ready(pool, a), other = ready(pool, b);
    const log = a.events.map(e => structuredClone(e));
    let from = 0;
    for (let end = 10; end <= log.length; end += 10) {
      pool.use(owner, index => {
        if (!index.has(end - 1)) index.advance(Infinity);
        substituteLog(log, index, { keepFrom: end, from, types: '*', hydrate: owner.hydrate });
      });
      pool.use(other, () => {});
      from = end;
    }
    assert.equal(new Set(log.map(e => e.__owner)).size, 1);
    assert.equal(log[0].__owner, owner.hydrate);
    assert.equal(log.at(-1).__owner, owner.hydrate);
    assert.deepEqual(log[59].data, a.events[59].data, 'the held-back final frame is acquired on a cold read');
  } finally { pool.close(); clearHydration(); }
});

test('LRU eviction adopts empty-frame scan progress instead of restarting the cold scan', () => {
  const a = fixture('empty-progress', 200), b = fixture('evictor');
  const empty = Buffer.from('28b52ffd240001000099e9d851', 'hex');
  fs.writeFileSync(a.file, Buffer.concat(a.events.flatMap(event => [empty, a.frame(event)])));
  const pool = createLogIndexPool({ maxEntries: 1, maxBytes: 2 ** 24 });
  try {
    const owner = pool.createHandle(a.file, { cacheFile: a.cacheFile });
    const other = ready(pool, b);
    let previous = 0;
    let complete = false;
    for (let round = 0; round < 20 && !complete; round += 1) {
      pool.use(owner, index => {
        assert.equal(index.adopted, round > 0, 'evicted prefix is adopted, never discarded');
        assert.equal(index.scannedTo, previous);
        index.advance(0);
        assert.ok(index.scannedTo > previous);
        complete = index.complete;
        if (complete) {
          assert.equal(index.events, a.events.length);
          assert.deepEqual(index.hydrate(99), a.events[99]);
        } else previous = index.scannedTo;
      });
      pool.use(other, () => {});
      assert.equal(pool.has(owner), false, 'each pass really evicts and saves the index');
    }
    assert.equal(complete, true, 'progress survives LRU churn all the way to EOF');
    assert.deepEqual(owner.hydrate(0), a.events[0]);
    assert.deepEqual(owner.hydrate(199), a.events[199]);
  } finally { pool.close(); clearHydration(); }
});

test('different sessions with the same sequence never share a hydrated payload', () => {
  const a = fixture('alpha'), b = fixture('beta');
  const pool = createLogIndexPool({ maxEntries: 1, maxBytes: 2 ** 24 });
  try {
    const ha = ready(pool, a), hb = ready(pool, b);
    const va = lazyEvent(a.events[3], 3, ha.hydrate), vb = lazyEvent(b.events[3], 3, hb.hydrate);
    assert.equal(va.data.text, 'alpha-3');
    assert.equal(vb.data.text, 'beta-3');
    assert.equal(va.data.text, 'alpha-3');
  } finally { pool.close(); clearHydration(); }
});

test('close releases every warm table but residual lazy views remain readable', () => {
  const a = fixture('unloaded');
  const pool = createLogIndexPool({ maxEntries: 4, maxBytes: 2 ** 24 });
  const handle = ready(pool, a);
  const view = lazyEvent(a.events[8], 8, handle.hydrate);
  pool.close();
  clearHydration();
  assert.deepEqual(view.data, a.events[8].data);
  assert.equal(pool.stats().entries, 0);
  assert.equal(pool.stats().bytes, 0);
  assert.equal(pool.stats().coldOnly, true);
  assert.equal(hydrationStats().cached, 0, 'disposed views cannot repopulate their generation payload cache');
  clearHydration();
});

test('an over-budget table stays warm while it is the active reader, and yields once superseded', () => {
  const a = fixture('oversize'), b = fixture('eviction');
  const pool = createLogIndexPool({ maxEntries: 4, maxBytes: 1 });
  try {
    const handle = ready(pool, a);
    // Evicting the active reader here would force the next read to re-adopt the whole table.
    assert.equal(pool.stats().entries, 1);
    assert.equal(handle.hydrate(7).data.text, 'oversize-7');
    assert.equal(pool.stats().entries, 1);
    ready(pool, b);
    assert.equal(pool.has(handle), false);
    assert.equal(pool.stats().entries, 1);
  } finally { pool.close(); }
});

test('invalidating an owner also removes its already hydrated payload', () => {
  const a = fixture('stale');
  const pool = createLogIndexPool({ maxEntries: 1, maxBytes: 2 ** 24 });
  try {
    const owner = ready(pool, a);
    const view = lazyEvent(a.events[0], 0, owner.hydrate);
    assert.equal(view.data.text, 'stale-0');
    pool.invalidate(owner);
    assert.throws(() => view.data, /stale/);
    assert.equal(pool.stats().entries, 0);
  } finally { pool.close(); clearHydration(); }
});

test('a cold owner rejects a file rewritten in place, even when it is longer', () => {
  const a = fixture('original'), b = fixture('eviction');
  const pool = createLogIndexPool({ maxEntries: 1, maxBytes: 2 ** 24 });
  try {
    const owner = ready(pool, a);
    const view = lazyEvent(a.events[0], 0, owner.hydrate);
    ready(pool, b);
    const altered = fixture('different-file-with-longer-name', 40);
    fs.writeFileSync(a.file, fs.readFileSync(altered.file));
    assert.throws(() => view.data, /rewritten|stale/);
    assert.equal(pool.isInvalid(owner), true);
  } finally { pool.close(); clearHydration(); }
});

test('a cold owner accepts appended frames without changing its identity', () => {
  const a = fixture('append'), b = fixture('eviction');
  const pool = createLogIndexPool({ maxEntries: 1, maxBytes: 2 ** 24 });
  try {
    const owner = ready(pool, a);
    ready(pool, b);
    const next = { type: 'tool/result', seq: a.events.length, time: 100, data: { text: 'new-tail' } };
    fs.appendFileSync(a.file, a.frame(next));
    assert.deepEqual(owner.hydrate(next.seq).data, next.data);
  } finally { pool.close(); clearHydration(); }
});

test('synchronous nested leases pin the outer entry until its callback returns', () => {
  const a = fixture('outer'), b = fixture('inner');
  const pool = createLogIndexPool({ maxEntries: 1, maxBytes: 2 ** 24 });
  try {
    const ha = ready(pool, a), hb = ready(pool, b);
    pool.use(ha, index => {
      pool.use(hb, other => other.hydrate(0));
      assert.equal(pool.has(ha), true);
      assert.equal(index.hydrate(2).data.text, 'outer-2');
    });
    assert.equal(pool.stats().entries, 1);
    assert.throws(() => pool.use(ha, () => Promise.resolve()), /synchronous/);
  } finally { pool.close(); clearHydration(); }
});
