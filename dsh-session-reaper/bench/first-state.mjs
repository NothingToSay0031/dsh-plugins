// Offline. Only the synthetic zstd file under a unique temp directory is opened.
import { mkdtempSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { setImmediate as tick } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { host, Session } from '../test/installed-fixture.mjs';
import { warmStates } from '../state-warmup.mjs';
const base = process.argv[2] ? pathToFileURL(resolve(process.argv[2]) + '/') : new URL('../', import.meta.url);
const { createLogIndexPool } = await import(new URL('index-pool.mjs', base));
const { lazyEvent, clearHydration, makeEventGuard } = await import(new URL('lazy.mjs', base));
const { Context } = host('@deepseek-ai/cordis');
const { PersistedSessionDataService } = host('@deepseek-ai/dsh-session-data-persisted');
const { KNOWN_SESSION_EVENT_TYPES, adoptSessionEvent } = host('@deepseek-ai/dsh-session');
const n = 12288, ctx = new Context(), service = new PersistedSessionDataService(ctx);
const root = mkdtempSync(join(tmpdir(), 'dsh-first-state-'));
const file = join(root, 'sample.zstd');
const frame = rows => appendFileSync(file, zstdCompressSync(Buffer.from(rows.map(r => JSON.stringify(r)).join('\n') + '\n')));
const pool = createLogIndexPool({ maxEntries: 64, maxBytes: 64 * 1048576 });
const data = await service.create('offline');
try {
  const item = seq => ({ seq, time: seq, type: 'user/message', surfaceOp: 'append', data: {
    role: 'user', source: { kind: 'user' }, id: 'm' + seq, content: [{ type: 'text', text: 'x'.repeat(1024) }] } });
  frame([{ type: 'session', id: 'offline', createdAt: 1 }]);
  for (let i = 0; i < n; i += 64) frame(Array.from({ length: 64 }, (_, j) => item(i + j)));
  const owner = pool.createHandle(file, { validate: makeEventGuard({known: KNOWN_SESSION_EVENT_TYPES, adopt: adoptSessionEvent}, file) });
  pool.use(owner, index => index.advance(Infinity));
  data.append(Array.from({ length: n }, (_, seq) => Object.freeze(lazyEvent(item(seq), seq, owner.hydrate))));
  for (let i = 0; i < 4; i++) await service.register({ key: 'k' + i, init: () => 0,
    apply: (a, e) => e.type === 'user/message' ? a + e.data.content[0].text.length : a });
  const hits = () => pool.stats().hits;
  await tick();
  const start = performance.now();
  let last = start, worst = 0;
  const beat = () => { const now = performance.now(); worst = Math.max(worst, now - last - 10); last = now; };
  const timer = setInterval(beat, 10);
  try {
    const warmup = process.argv[2] ? null : await warmStates(service, data, { eventsPerSlice: 128, sliceBudgetMs: 8 }, () => true);
    const before = hits(), build = performance.now();
    const session = Session.fromData(data, { mode: 'create' });
    const replay = performance.now(), after = hits();
    const snapshot = session.readonlyView().getStates();
    const end = performance.now(); beat();
    for (let i = 0; i < 4; i++) assert.equal(snapshot.states['k'+i], n * 1024);
    assert.equal(session.seq, n + 1);
    if (warmup) { assert.equal(warmup.prepared, 4); assert.equal(after - before, 0); }
    const queueStart = performance.now();
    for (let i = 0; i < 100; i++) {
      session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: i ? 1 : 0,
        inserted: [{ id: 'q', source: { kind: 'user' }, content: [{ type: 'text', text: 'edit' + i }] }] });
      assert.equal(session.readonlyView().getStates().states.k0, n * 1024);
    }
    console.log(JSON.stringify({ mode: warmup ? 'new' : 'before', n, buildMs: replay-build, buildHydrations: after-before,
      stateReadMs: end-replay, totalMs: end-start, worstDelayMs: worst, poolHits: hits(), queue100Ms: performance.now()-queueStart, warmup }));
  } finally { clearInterval(timer); }
} finally {
  await data.close(); pool.close(); clearHydration(); await ctx.fiber.dispose();
  assert.equal(dirname(resolve(root)), resolve(tmpdir())); assert.ok(basename(root).startsWith('dsh-first-state-'));
  rmSync(root, { recursive: true, force: true });
}
