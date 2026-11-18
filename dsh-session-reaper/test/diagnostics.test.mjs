/** Optional diagnostics must never change lazy reads; every on-disk log here is synthetic. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { count, measureSync } from '../diagnostics.mjs';
import { createLogIndexPool } from '../index-pool.mjs';
import { clearHydration, lazyOpenEvent } from '../lazy.mjs';

const METRICS = Symbol.for('@local/dsh-load-diagnostics.metrics');
const originalBridge = Object.getOwnPropertyDescriptor(globalThis, METRICS);
const STAGES = new Set([
  'reaper.hydrate', 'reaper.stat', 'reaper.advance', 'reaper.validate',
  'reaper.frame', 'reaper.parse', 'reaper.cache.hit', 'reaper.cache.miss',
]);

function setBridge(value) {
  Object.defineProperty(globalThis, METRICS, { value, configurable: true, writable: true });
}
function restoreBridge() {
  if (originalBridge) Object.defineProperty(globalThis, METRICS, originalBridge);
  else delete globalThis[METRICS];
}
test.beforeEach(() => { delete globalThis[METRICS]; clearHydration(); });
test.afterEach(() => { restoreBridge(); clearHydration(); });

/** Catch even a clock access that the helper might accidentally swallow. */
function withoutClock(operation, { date = false } = {}) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const now = Date.now;
  let clockReads = 0;
  Object.defineProperty(globalThis, 'performance', {
    configurable: true,
    get() { clockReads++; throw new Error('unexpected performance access'); },
  });
  if (date) Date.now = () => { clockReads++; throw new Error('unexpected Date.now access'); };
  try { return operation(); }
  finally {
    if (descriptor) Object.defineProperty(globalThis, 'performance', descriptor);
    else delete globalThis.performance;
    Date.now = now;
    assert.equal(clockReads, 0, 'only the optional bridge may own a diagnostics clock');
  }
}

/** A deliberately aggregate-only bridge: it never receives callbacks, seqs, paths or bodies. */
function aggregateBridge() {
  const rows = new Map();
  const rowFor = stage => {
    let row = rows.get(stage);
    if (!row) { row = { calls: 0, bytes: 0, failures: 0, count: 0 }; rows.set(stage, row); }
    return row;
  };
  const bridge = {
    beginMetric(stage, bytes) {
      assert.equal(this, bridge);
      assert.equal(arguments.length, 2);
      assert.ok(STAGES.has(stage));
      assert.equal(typeof bytes, 'number');
      assert.ok(Number.isFinite(bytes) && bytes >= 0);
      return { stage, bytes };
    },
    endMetric(token, failed) {
      assert.equal(this, bridge);
      assert.equal(arguments.length, 2);
      assert.equal(typeof failed, 'boolean');
      const row = rowFor(token.stage);
      row.calls++;
      row.bytes += token.bytes;
      row.failures += Number(failed);
    },
    count(stage, n) {
      assert.equal(this, bridge);
      assert.equal(arguments.length, 2);
      assert.ok(STAGES.has(stage));
      assert.equal(typeof n, 'number');
      assert.ok(Number.isFinite(n));
      rowFor(stage).count += n;
    },
  };
  return { bridge, rows };
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reaper-diagnostics-'));
  t.after(() => {
    assert.equal(path.dirname(root), os.tmpdir());
    assert.ok(path.basename(root).startsWith('reaper-diagnostics-'));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const file = path.join(root, 'synthetic.zstd');
  const events = [0, 1].map(seq => ({
    type: 'tool/result', seq, time: 100 + seq, data: { text: `synthetic-payload-${seq}` },
    surfaceOp: 'append', sourceEventSeqs: [seq],
  }));
  const lines = [{ type: 'session', id: 'synthetic-only', createdAt: 1 }, ...events];
  const compressed = zlib.zstdCompressSync(Buffer.from(`${lines.map(event => JSON.stringify(event)).join('\n')}\n`));
  fs.writeFileSync(file, compressed);
  return { file, events, compressedBytes: compressed.length };
}

function readSpies(t) {
  const read = fs.readSync;
  const decompress = zlib.zstdDecompressSync;
  const calls = { reads: 0, decompresses: 0 };
  t.mock.method(fs, 'readSync', function (...args) { calls.reads++; return read.apply(this, args); });
  t.mock.method(zlib, 'zstdDecompressSync', function (...args) { calls.decompresses++; return decompress.apply(this, args); });
  return calls;
}

test('missing bridge only checks availability and preserves value/error identity without clocks', () => {
  let calls = 0;
  const value = new Proxy({}, { get() { throw new Error('result must stay opaque'); }, ownKeys() { throw new Error('no inspection'); } });
  const failure = { business: true };
  withoutClock(() => {
    assert.equal(measureSync('reaper.parse', () => { calls++; return value; }), value);
    assert.throws(() => measureSync('reaper.parse', () => { calls++; throw failure; }), error => error === failure);
    count('reaper.cache.hit');
  }, { date: true });
  assert.equal(calls, 2);
});

test('throwing global bridge lookup cannot repeat an operation or swallow its error', () => {
  let lookups = 0, calls = 0;
  const failure = new Error('business refusal');
  Object.defineProperty(globalThis, METRICS, {
    configurable: true,
    get() { lookups++; throw new Error('broken lookup'); },
  });
  withoutClock(() => {
    assert.equal(measureSync('reaper.parse', () => { calls++; return 17; }), 17);
    assert.throws(() => measureSync('reaper.parse', () => { calls++; throw failure; }), error => error === failure);
    count('reaper.cache.miss');
  }, { date: true });
  assert.equal(calls, 2);
  assert.equal(lookups, 3);
});

test('throwing or incomplete metric methods cannot repeat business code or replace business errors', () => {
  const broken = () => { throw new Error('metric failure'); };
  const bridges = [
    {}, { beginMetric: broken, endMetric() {} },
    { beginMetric() { return 1; }, endMetric: broken },
    { get beginMetric() { return broken(); }, endMetric() {} },
    { beginMetric() { return 1; }, get endMetric() { return broken(); } },
    { beginMetric: 1, endMetric() { throw new Error('must not end without begin'); } },
    { beginMetric() { throw new Error('must not begin without end'); } },
  ];
  for (const bridge of bridges) {
    setBridge(bridge);
    let calls = 0;
    const failure = new Error('original business failure');
    assert.equal(measureSync('reaper.parse', () => { calls++; return 23; }), 23);
    assert.equal(calls, 1);
    assert.throws(() => measureSync('reaper.parse', () => { calls++; throw failure; }), error => error === failure);
    assert.equal(calls, 2);
    assert.throws(() => measureSync('reaper.parse', () => { throw undefined; }), error => error === undefined);
  }
});

test('begin/end forwards only stage, numeric bytes, token and failure state; counters fail closed', () => {
  const calls = [];
  const token = {};
  const failure = new Error('business');
  const bridge = {
    beginMetric(...args) { assert.equal(this, bridge); calls.push(['begin', ...args]); return token; },
    endMetric(...args) { assert.equal(this, bridge); calls.push(['end', ...args]); },
    count(...args) { assert.equal(this, bridge); calls.push(['count', ...args]); },
  };
  setBridge(bridge);
  assert.equal(measureSync('reaper.frame', () => { calls.push(['operation']); return null; }, 45), null);
  assert.throws(() => measureSync('reaper.parse', () => { throw failure; }), error => error === failure);
  count('reaper.cache.hit');
  count('reaper.cache.miss', 3);
  assert.deepEqual(calls, [
    ['begin', 'reaper.frame', 45], ['operation'], ['end', token, false],
    ['begin', 'reaper.parse', 0], ['end', token, true],
    ['count', 'reaper.cache.hit', 1], ['count', 'reaper.cache.miss', 3],
  ]);
  setBridge({ count() { throw new Error('counter failure'); } });
  assert.doesNotThrow(() => count('reaper.cache.hit'));
  setBridge({ get count() { throw new Error('counter lookup failure'); } });
  assert.doesNotThrow(() => count('reaper.cache.hit'));
});

test('synthetic zstd getter misses/hits aggregate only actual hydrate, advance, frame and parse work', t => {
  const source = fixture(t);
  const { bridge, rows } = aggregateBridge();
  const calls = readSpies(t);
  const pool = createLogIndexPool({ maxEntries: 1, maxBytes: 2 ** 24 });
  let validations = 0;
  setBridge(bridge);
  try {
    const handle = pool.createHandle(source.file, { validate(event) { validations++; return event; } });
    const readsBeforeViews = calls.reads;
    const views = source.events.map(event => lazyOpenEvent(event.seq, handle.hydrate));
    assert.deepEqual(views.map(view => view.seq), [0, 1]);
    assert.equal(rows.size, 0, 'constructing a lazy view records no metric and reads no payload');
    assert.equal(calls.reads, readsBeforeViews);
    assert.equal(calls.decompresses, 0);

    const first = views[0].data;
    assert.deepEqual(first, source.events[0].data);
    assert.equal(views[0].data, first, 'hydration cache returns the same payload');
    assert.deepEqual(views[1].data, source.events[1].data);
    assert.equal(views[1].surfaceOp, source.events[1].surfaceOp);
    assert.equal(validations, 2);
    assert.ok(calls.reads > readsBeforeViews);
    assert.ok(calls.decompresses > 0);
    assert.deepEqual([...rows.keys()].sort(), [...STAGES].sort());
    for (const stage of ['reaper.hydrate', 'reaper.stat', 'reaper.validate', 'reaper.parse']) {
      assert.deepEqual(rows.get(stage), { calls: 2, bytes: 0, failures: 0, count: 0 }, stage);
    }
    assert.deepEqual(rows.get('reaper.advance'), { calls: 1, bytes: 0, failures: 0, count: 0 });
    assert.deepEqual(rows.get('reaper.frame'), { calls: 1, bytes: source.compressedBytes, failures: 0, count: 0 });
    assert.deepEqual(rows.get('reaper.cache.miss'), { calls: 0, bytes: 0, failures: 0, count: 2 });
    assert.deepEqual(rows.get('reaper.cache.hit'), { calls: 0, bytes: 0, failures: 0, count: 2 });
  } finally { pool.close(); }
});

test('absent, disabled and throwing bridges have identical synthetic getter results, reads and cache behavior', t => {
  const source = fixture(t);
  const calls = readSpies(t);
  const broken = () => { throw new Error('metrics unavailable'); };
  const modes = [
    undefined,
    { beginMetric() { return null; }, endMetric() {}, count() {} },
    { beginMetric: broken, endMetric: broken, count: broken },
    { beginMetric() { return null; }, endMetric: broken, count: broken },
  ];
  const results = modes.map(bridge => {
    clearHydration();
    if (bridge === undefined) delete globalThis[METRICS];
    else setBridge(bridge);
    const before = { ...calls };
    const pool = createLogIndexPool({ maxEntries: 1, maxBytes: 2 ** 24 });
    let validations = 0;
    try {
      return withoutClock(() => {
        const handle = pool.createHandle(source.file, { validate(event) { validations++; return event; } });
        const view = lazyOpenEvent(0, handle.hydrate);
        const data = view.data;
        assert.equal(view.data, data);
        return {
          data, sourceEventSeqs: view.sourceEventSeqs, validations,
          reads: calls.reads - before.reads, decompresses: calls.decompresses - before.decompresses,
          pool: pool.stats(),
        };
      });
    } finally { pool.close(); }
  });
  assert.deepEqual(results[0].data, source.events[0].data);
  assert.equal(results[0].validations, 1);
  for (const result of results.slice(1)) assert.deepEqual(result, results[0]);
});

test('synthetic validation errors retain identity and are counted as failed without a second validation', t => {
  const source = fixture(t);
  const { bridge, rows } = aggregateBridge();
  const pool = createLogIndexPool({ maxEntries: 1, maxBytes: 2 ** 24 });
  const failure = new Error('synthetic validation refused');
  let validations = 0;
  setBridge(bridge);
  try {
    const handle = pool.createHandle(source.file, { validate() { validations++; throw failure; } });
    const view = lazyOpenEvent(0, handle.hydrate);
    assert.throws(() => view.data, error => error === failure);
    assert.equal(validations, 1);
    assert.equal(rows.get('reaper.validate').failures, 1);
    assert.equal(rows.get('reaper.hydrate').failures, 1);
    assert.equal(rows.get('reaper.parse').failures, 0);
    assert.equal(rows.get('reaper.cache.miss').count, 1);
    assert.equal(rows.has('reaper.cache.hit'), false);
  } finally { pool.close(); }
});
