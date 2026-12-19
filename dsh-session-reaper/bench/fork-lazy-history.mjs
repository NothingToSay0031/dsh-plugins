/** Read-only real-history regression: lazy parent, concurrent full-history children, bounded heap. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { createZstdDecompress } from 'node:zlib';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import { installBoundedPersistence } from '../bounded-persistence.mjs';
import { installDataForkCompat } from '../data-fork-compat.mjs';
import { createForkSeedHandler } from '../fork-residency.mjs';
import { createLogIndexPool } from '../index-pool.mjs';
import { lazyEvent, makeEventGuard, setHydrationLimit, clearHydration } from '../lazy.mjs';
import { normalizeConfig } from '../config.mjs';

const require = createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json'));
const { Context } = require('@deepseek-ai/cordis');
const { JsonlSessionPersistence } = require('@deepseek-ai/dsh-session-persistence-jsonl');
const { PersistedSessionDataService } = require('@deepseek-ai/dsh-session-data-persisted');
const { Session } = require('@deepseek-ai/dsh-session-store');
const { checkSessionLog, KNOWN_SESSION_EVENT_TYPES, adoptSessionEvent } = require('@deepseek-ai/dsh-session');
const file = process.env.DSH_BENCH_FILE, id = process.env.DSH_BENCH_ID;
assert.ok(file && id, 'Set DSH_BENCH_FILE and DSH_BENCH_ID to the read-only incident artifact');
const beforeFile = await stat(file);
const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-lazy-fork-bench-'));
const ctx = new Context(), pool = createLogIndexPool({ maxEntries: 8, maxBytes: 64 * 1048576 });
const guard = makeEventGuard({ known: KNOWN_SESSION_EVENT_TYPES, adopt: adoptSessionEvent }, file);
const reader = pool.createHandle(file, { validate: guard, chunkBytes: 256 * 1024 });
const peak = { heapUsed: 0, rss: 0 };
const started = performance.now();
const sample = () => { const m = process.memoryUsage(); for (const k of Object.keys(peak)) peak[k] = Math.max(peak[k], m[k]); };
const timer = setInterval(sample, 10); timer.unref();
let bounded, compat, source, children = [];
let baseline;
try {
  let shape;
  for (;;) {
    const scan = pool.use(reader, index => index.advance(8));
    if (scan.complete) {
      shape = pool.use(reader, index => ({ count: index.events, dense: index.dense, markers: index.endSeedMarkers })); break;
    }
    assert.equal(scan.blocked, false); await yieldTurn();
  }
  assert.equal(shape.dense, true);
  let header;
  const input = createReadStream(file), decoder = createZstdDecompress();
  input.on('error', error => decoder.destroy(error));
  const lines = createInterface({ input: input.pipe(decoder), crlfDelay: Infinity });
  try { for await (const line of lines) { if (line) { const { type, ...fields } = JSON.parse(line); header = fields; break; } } }
  finally { lines.close(); decoder.destroy(); input.destroy(); }
  const inherited = shape.markers.filter(marker => marker.inherited).at(-1)?.seq ?? 0;
  setHydrationLimit(128, 16 * 1048576);
  const types = process.env.DSH_BENCH_TYPES ? new Set(process.env.DSH_BENCH_TYPES.split(',')) : null;
  const events = new Array(shape.count);
  for (let seq = 0; seq < shape.count; seq++) {
    const event = reader.hydrate(seq);
    events[seq] = !types || types.has(event.type) ? Object.freeze(lazyEvent(event, seq, reader.hydrate)) : event;
    if ((seq & 511) === 511) { sample(); await yieldTurn(); }
  }
  const backend = new JsonlSessionPersistence(ctx, { root, compression: 'zstd' });
  bounded = installBoundedPersistence(backend);
  const service = new PersistedSessionDataService(ctx);
  source = await service.create('bench-source-shape');
  const nativeData = new source.constructor(checkSessionLog(id, header, events, inherited, 'shared-frozen'), service);
  const parent = Session.fromData(nativeData, { mode: 'restore' });
  const live = new Map([[id, parent]]);
  const cfg = normalizeConfig({ dryRun: false, forkHeadroomMB: 128, hydrationCacheMB: 16 });
  const handler = createForkSeedHandler({ service, sessions: { get: key => live.get(key) }, persistence: backend,
    cfg, pool, record: row => { sample(); console.log(JSON.stringify(row)); } });
  assert.ok(handler);
  compat = installDataForkCompat(service, { seedHandler: handler });
  assert.ok(handler.bind(parent));
  // Keep an unrelated live JS working set to exercise admission with a loaded Host.
  const baselineMB = Number(process.env.DSH_BENCH_BASELINE_MB ?? 256);
  baseline = Array.from({ length: baselineMB }, (_, i) => new Array(131072).fill(i + 0.125));
  sample();
  const beforeFork = process.memoryUsage();
  let at = Math.min(Number(process.env.DSH_BENCH_LIMIT ?? 169934) - 1, parent.seq - 1);
  while (at >= 0 && parent.log[at].type !== 'turn/end') at--;
  assert.ok(at >= 0);
  const forks = Number(process.env.DSH_BENCH_FORKS ?? 2);
  // Isolate admission + fork, excluding parent restore and child verification.
  const delays = [], forkStart = performance.now();
  let last = forkStart;
  function heartbeat() {
    const now = performance.now();
    delays.push(Math.max(0, now - last - 10));
    last = now;
  }
  const pulse = setInterval(heartbeat, 10);
  try {
    children = await Promise.all(Array.from({ length: forks }, (_, i) => parent.readonlyView().fork(`bench-child-${i}`, {
      at, meta: { parentSession: id, origin: 'subagent', delegationDepth: 1 },
    })));
  } finally {
    clearInterval(pulse);
    heartbeat(); // Include a blocked final segment even if its timer never fired.
    delays.sort((a, b) => a - b);
    console.log(JSON.stringify({ phase: 'fork', wallMs: Math.round(last - forkStart), samples: delays.length,
      p99DelayMs: delays[Math.ceil(delays.length * 0.99) - 1], worstDelayMs: delays.at(-1) }));
  }
  assert.equal(handler.stats.sharedForks, forks);
  assert.equal(handler.stats.tailScans, forks);
  assert.equal(handler.stats.fallbackForks, 0);
  const lazyCount = events.slice(0, at + 1).filter(event => event.__lazy === true).length;
  assert.equal(handler.stats.reboundEvents, lazyCount * forks);
  assert.equal(handler.stats.maxActive, 1);
  assert.equal(handler.stats.queuedBytes + handler.stats.reservedBytes, 0);
  // Each child is independently durable. Compare every inherited event without
  // ever loading the parent/child JSONL plaintext as one giant string or tree.
  for (const child of children) {
    const stream = createReadStream(backend.locate(child.header).path), zstd = createZstdDecompress();
    stream.on('error', error => zstd.destroy(error));
    const rows = createInterface({ input: stream.pipe(zstd), crlfDelay: Infinity });
    let n = -1;
    try {
      for await (const line of rows) {
        if (!line) continue;
        if (n++ < 0) continue;
        const seq = n - 1;
        if (seq <= at) assert.deepEqual(JSON.parse(line), backend.generationFormat.encodeEvent(reader.hydrate(seq)), `event ${seq}`);
        if ((seq & 1023) === 1023) sample();
      }
    } finally { rows.close(); zstd.destroy(); stream.destroy(); }
    assert.equal(n, child.seq, 'child artifact must contain the complete inherited log and seed marker');
    assert.equal(child.inheritedEventCount, at + 1);
    const session = Session.fromData(child, { mode: 'create' });
    live.set(session.id, session);
    assert.ok(session.deriveMessages().length > 0);
  }
  sample();
  // The source may still be receiving live events from its real Host. This
  // benchmark never opens it for writing; append growth is not a test failure.
  assert.ok((await stat(file)).size >= beforeFile.size);
  console.log(JSON.stringify({ result: 'PASS', inherited: at + 1, forks, baselineMB, beforeFork,
    peak, handler: handler.stats, encoding: bounded.stats, elapsedMs: Math.round(performance.now() - started), baselineAlive: baseline.length }));
} finally {
  clearInterval(timer);
  await Promise.all(children.map(child => child.close()));
  await source?.close(); compat?.dispose(); bounded?.(); pool.close(); clearHydration();
  await ctx.fiber.dispose(); baseline = null;
  assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith('dsh-lazy-fork-bench-'));
  await rm(root, { recursive: true, force: true });
}
