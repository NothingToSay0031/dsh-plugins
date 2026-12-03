/** Passive, bounded verification of existing telemetry only; never calls Host business APIs. */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const [file, output] = process.argv.slice(2);
assert.ok(file && output, 'Usage: node bench/observe-deployment.mjs <telemetry.jsonl> <summary.json>');
let boot, loaded, watcher, ended = false;
const samples = new Map();
const started = Date.now();
const bytesLimit = 8 * 1048576 + 1048576;
function consume() {
  const stat = fs.statSync(file);
  assert.ok(stat.size <= bytesLimit, 'Telemetry exceeds the bounded read limit');
  const rows = fs.readFileSync(file, 'utf8').split(/\r?\n/).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  for (const row of rows) {
    if (row.version !== '0.10.0') continue;
    if (row.event === 'loaded' && row.config?.configVersion === 1 && row.boot !== boot) {
      boot = row.boot; loaded = row; samples.clear();
    }
    if (row.boot !== boot || !Number.isInteger(row.tick)) continue;
    const per = row.perSession ?? [];
    samples.set(row.tick, {
      at: row.at, tick: row.tick, sessions: row.sessions, heapMB: row.heapMB,
      gc: row.gc, globalBudget: row.globalBudget, scheduler: row.scheduler,
      hydration: row.hydration, indexPool: row.indexPool,
      touched: per.reduce((n, item) => n + (item.touched ?? 0), 0),
      droppedDerived: per.reduce((n, item) => n + (item.droppedDerived ?? 0), 0),
      shortSessions: per.filter(item => item.events < 2000).length,
      shortReaped: per.filter(item => item.events < 2000 && item.touched > 0).length,
      coldReaped: per.filter(item => item.coldBudget && item.touched > 0).length,
      failures: per.reduce((n, item) => n + (item.failures ?? 0), 0),
      errors: per.filter(item => item.mode === 'error').map(item => item.error),
    });
  }
  if ([...samples.values()].some(row => row.shortReaped > 0 && row.droppedDerived > 0)) finish('observed-cold-short-reclamation');
}
function finish(reason) {
  if (ended) return;
  ended = true; watcher?.close(); clearTimeout(timer);
  const result = { generatedAt: new Date().toISOString(), passive: true,
    version: loaded?.version, boot, loadedAt: loaded?.at, config: loaded?.config,
    compatibility: loaded?.compatibility, forcedGc: loaded?.forcedGc,
    reason, observedMs: Date.now() - started, samples: [...samples.values()],
    limits: ['event-tree estimates, not all retained heap', 'no browser rendering or real model workload test',
      'short production observation, not a long-duration soak'] };
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ ...result, config: undefined, samples: result.samples.slice(-3) }, null, 2));
}
const timer = setTimeout(() => finish('observation-deadline'), 420000);
try {
  watcher = fs.watch(file, () => { try { consume(); } catch (error) { console.error(error); finish('read-error'); process.exitCode = 1; } });
  consume();
} catch (error) { finish('read-error'); throw error; }
