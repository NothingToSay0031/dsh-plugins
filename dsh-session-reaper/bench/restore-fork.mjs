/** Isolated Desktop regression. Only the temporary copy is opened writable. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installBoundedPersistence } from '../bounded-persistence.mjs';
import { normalizeConfig } from '../config.mjs';
import { installDataForkCompat } from '../data-fork-compat.mjs';
import { createForkSeedHandler } from '../fork-residency.mjs';
import { createLogIndexPool } from '../index-pool.mjs';
import { installHistoryOpens, installLazyOpen } from '../lazy-open.mjs';
import { makeEventGuard, clearHydration } from '../lazy.mjs';
import { createHistoryQueue } from '../scheduler.mjs';

const require = createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json'));
const { Context } = require('@deepseek-ai/cordis');
const { JsonlSessionPersistence } = require('@deepseek-ai/dsh-session-persistence-jsonl');
const { PersistedSessionDataService } = require('@deepseek-ai/dsh-session-data-persisted');
const { Session } = require('@deepseek-ai/dsh-session-store');
const api = require('@deepseek-ai/dsh-session');
const guard = { catalog: require('@deepseek-ai/dsh-session-format-catalog').sessionFormatCatalog,
  validateStoredEvents: require('@deepseek-ai/dsh-session-persistence').validateStoredEvents,
  known: api.KNOWN_SESSION_EVENT_TYPES, adopt: api.adoptSessionEvent, resolved: true };
const file = process.env.DSH_BENCH_FILE;
assert.ok(file && path.isAbsolute(file));
const id = path.basename(path.dirname(file));
const root = await mkdtemp(path.join(tmpdir(), 'reaper-restore-fork-'));
const ctx = new Context(), backend = new JsonlSessionPersistence(ctx, { root, compression: 'zstd' });
const service = new PersistedSessionDataService(ctx), sessions = new Map(), history = createHistoryQueue();
const pool = createLogIndexPool({ maxEntries: 8, maxBytes: 64 * 1048576 });
const cfg = normalizeConfig({ dryRun: false, types: ['tool/result', 'assistant/message', 'user/message', 'tool/call',
  'compaction/summary', 'request/header', 'agent/inbox/spliced', 'job/settled', 'job/registered'] });
const handleForFile = file => pool.createHandle(file, { validate: makeEventGuard(guard, file) });
const opened = [];
const record = row => {
  if (row.event === 'branch-open') opened.push(row);
  console.log(row.event, row.stage, row.events, row.views, row.ms, row.error?.slice(0, 120));
};
const bounded = installBoundedPersistence(backend);
const handler = createForkSeedHandler({ service, sessions, persistence: backend, cfg, pool, record, history, handleForFile });
const compat = installDataForkCompat(service, { seedHandler: handler });
const stop = installLazyOpen({ ctx, cfg, pool, handleForFile, record, guard, history });
const stopOpen = installHistoryOpens(service, backend, cfg, history);
const started = performance.now();
let peak = 0;
const sample = setInterval(() => { peak = Math.max(peak, process.memoryUsage().heapUsed); }, 25);
try {
  const dest = path.join(root, path.basename(path.dirname(path.dirname(file))), id, path.basename(file));
  assert.ok(path.resolve(dest).startsWith(path.resolve(root) + path.sep));
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(file, dest);
  backend.readZstdPrefix = () => { throw Error('unexpected eager fallback'); };
  const data = await service.open(id, { mode: 'write' });
  assert.ok(opened[0]?.views > 0);
  const parent = Session.fromData(data, { mode: 'restore' });
  sessions.set(id, parent);
  handler.bind(parent);
  let at = parent.seq - 1;
  while (at > 0 && parent.eventAt(at).type !== 'turn/end') at--;
  assert.ok(at > 0);
  const count = Number(process.env.DSH_BENCH_FORKS ?? 2);
  const children = await Promise.all(Array.from({ length: count }, (_, i) => parent.readonlyView().fork(`copy-${i}`, {
    at, meta: { parentSession: id, origin: 'subagent', delegationDepth: 2 } })));
  for (const child of children) {
    assert.equal(child.inheritedEventCount, at + 1);
    await child.close();
  }
  const restored = await Promise.all(children.map(child => service.open(child.header.id, { mode: 'write' })));
  for (const child of restored) {
    assert.equal(child.inheritedEventCount, at + 1);
    for (const seq of [0, 19, Math.floor(at / 2), at]) assert.deepEqual(child.eventAt(seq), parent.eventAt(seq));
    await child.close();
  }
  assert.equal(opened.length, count + 1);
  await data.close();
  console.log(JSON.stringify({ result: 'PASS', peakMB: Math.ceil(peak / 1048576), inherited: at + 1,
    forks: count, restored: opened.length, history: history.stats, elapsedMs: Math.round(performance.now() - started) }));
} finally {
  clearInterval(sample);
  for (const handle of [...backend.tracker.openHandles]) await handle.close();
  stopOpen(); stop(); compat.dispose(); bounded(); pool.close(); clearHydration();
  await ctx.fiber.dispose();
  assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
  assert.ok(path.basename(root).startsWith('reaper-restore-fork-'));
  await rm(root, { recursive: true, force: true });
}
