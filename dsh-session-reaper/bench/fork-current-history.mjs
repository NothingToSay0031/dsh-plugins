/** One-shot real-history fork exercise. Only its unique OS-temp directory is writable. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { createZstdDecompress } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { installDataForkCompat } from '../data-fork-compat.mjs';
import { installBoundedPersistence } from '../bounded-persistence.mjs';
import { lazyEvent } from '../lazy.mjs';

const require = createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json'));
const { Context } = require('@deepseek-ai/cordis');
const { JsonlSessionPersistence } = require('@deepseek-ai/dsh-session-persistence-jsonl');
const { PersistedSessionDataService } = require('@deepseek-ai/dsh-session-data-persisted');
const { buildForkCreation } = require('@deepseek-ai/dsh-session-data');
// One-shot benchmark against a real session. Supply paths through the
// environment so no machine-specific path or personal identity is embedded.
const SOURCE_ROOT = process.env.DSH_BENCH_ROOT;
const SOURCE_FILE = process.env.DSH_BENCH_FILE;
const SOURCE_ID = process.env.DSH_BENCH_ID;
const LIMIT = Number(process.env.DSH_BENCH_LIMIT);
for (const [name, value] of [
  ['DSH_BENCH_ROOT', SOURCE_ROOT],
  ['DSH_BENCH_FILE', SOURCE_FILE],
  ['DSH_BENCH_ID', SOURCE_ID],
  ['DSH_BENCH_LIMIT', process.env.DSH_BENCH_LIMIT],
]) {
  if (!value) { console.error(`bench: set ${name} before running`); process.exit(2); }
}
if (!Number.isFinite(LIMIT) || LIMIT <= 0) { console.error('bench: DSH_BENCH_LIMIT must be a positive integer'); process.exit(2); }
const started = performance.now();
const peak = { heapUsed: 0, heapTotal: 0, rss: 0, external: 0, arrayBuffers: 0 };
function sample(stage) {
  const memory = process.memoryUsage();
  for (const key of Object.keys(peak)) peak[key] = Math.max(peak[key], memory[key]);
  if (stage) console.log(JSON.stringify({ stage, elapsedMs: Math.round(performance.now() - started), memory, peak }));
}
const timer = setInterval(() => sample(), 20);
timer.unref();
const ownedRoot = await mkdtemp(path.join(os.tmpdir(), 'dsh-real-fork-bench-'));
console.log(JSON.stringify({ stage: 'start', ownedRoot, heapLimitMiB: require('node:v8').getHeapStatistics().heap_size_limit / 1048576 }));
const sourceCtx = new Context(), targetCtx = new Context();
let source, child, compat, bounded;
let sourceBackend, targetBackend;
async function* lines(file, end) {
  const input = createReadStream(file, end === undefined ? {} : { start: 0, end });
  const decoder = createZstdDecompress();
  input.on('error', error => decoder.destroy(error));
  const reader = createInterface({ input: input.pipe(decoder), crlfDelay: Infinity });
  try { for await (const line of reader) if (line) yield JSON.parse(line); }
  finally { reader.close(); decoder.destroy(); input.destroy(); }
}
try {
  sourceBackend = new JsonlSessionPersistence(sourceCtx, { root: SOURCE_ROOT, compression: 'zstd' });
  const sourceProvider = new PersistedSessionDataService(sourceCtx);
  // Read mode closes its read handle and never obtains a source write lease.
  source = await sourceProvider.open(SOURCE_ID, { mode: 'read' });
  sample('source-open');
  let events = await source.readEvents();
  let at = Math.min(LIMIT - 1, events.length - 1);
  while (at >= 0 && events[at].type !== 'turn/end') at--;
  assert.ok(at >= 0, 'a complete turn/end boundary must exist');
  const childId = `bench-child-${Date.now()}`;
  // This is the core's fork grammar, preserving its closers and lineage metadata.
  const creation = buildForkCreation(source, childId, { at,
    meta: { parentSession: SOURCE_ID, origin: 'subagent', delegationDepth: 1 } });
  assert.equal(creation.options.inheritedEventCount, at + 1);
  const sourceCount = events.length;
  const selectedType = events[at].type;
  const seedLength = creation.options.seed.length;
  // A genuine lazy envelope exercises the compatibility route without copying history payloads.
  const original = creation.options.seed[0];
  creation.options.seed[0] = Object.freeze(lazyEvent(original, 0, () => original));
  events = null;
  targetBackend = new JsonlSessionPersistence(targetCtx, { root: ownedRoot, compression: 'zstd' });
  bounded = installBoundedPersistence(targetBackend);
  assert.equal(typeof bounded, 'function');
  const targetProvider = new PersistedSessionDataService(targetCtx);
  compat = installDataForkCompat(targetProvider);
  assert.equal(typeof compat, 'function');
  sample('before-create');
  child = await targetProvider.create(creation.header, creation.options);
  sample('after-create');
  assert.equal(compat.stats.seeds, 1);
  assert.equal(child.inheritedEventCount, at + 1);
  assert.ok(child.seq >= seedLength && child.seq <= seedLength + 1);
  const childEvents = await child.readEvents();
  const marker = childEvents[child.inheritedEventCount];
  assert.equal(marker.type, 'session/end-seed');
  assert.equal(marker.data.inherited, true);
  const targetFile = targetBackend.locate(child.header).path;
  assert.ok(path.resolve(targetFile).startsWith(path.resolve(ownedRoot) + path.sep));
  const childFileSize = (await stat(targetFile)).size;
  sample('before-stream-compare');
  // Compare every original inherited event, one decoded line at a time, without whole JSONL buffers.
  const targetIterator = lines(targetFile)[Symbol.asyncIterator]();
  const childHeader = (await targetIterator.next()).value;
  assert.ok(childHeader);
  let sourceIndex = -1, compared = 0;
  for await (const stored of lines(SOURCE_FILE)) {
    sourceIndex++;
    if (sourceIndex === 0) continue;
    const seq = sourceIndex - 1;
    if (seq > at) break;
    const actual = await targetIterator.next();
    assert.equal(actual.done, false);
    assert.deepEqual(actual.value, stored, `inherited event ${seq}`);
    compared++;
    if ((compared & 4095) === 0) sample();
  }
  assert.equal(compared, at + 1);
  let trailing = 0;
  for (;;) {
    const next = await targetIterator.next();
    if (next.done) break;
    assert.deepEqual(next.value, targetBackend.generationFormat.encodeEvent(childEvents[compared + trailing]));
    trailing++;
  }
  assert.equal(compared + trailing, child.seq);
  sample('success');
  console.log(JSON.stringify({ result: 'PASS', sourceCount, selectedType, at,
    inheritedEventCount: child.inheritedEventCount, childSeq: child.seq, compared, trailing,
    childFileSize, encoding: bounded.stats, peak, elapsedMs: Math.round(performance.now() - started) }));
} finally {
  clearInterval(timer);
  await child?.close();
  await source?.close();
  compat?.dispose();
  bounded?.();
  for (const backend of [sourceBackend, targetBackend]) {
    for (const handle of [...(backend?.tracker.openHandles ?? [])]) await handle.close();
  }
  await sourceCtx.fiber.dispose();
  await targetCtx.fiber.dispose();
  // This exact resolved absolute directory was returned by mkdtemp above; never delete the source.
  assert.equal(path.dirname(path.resolve(ownedRoot)), path.resolve(os.tmpdir()));
  assert.ok(path.basename(ownedRoot).startsWith('dsh-real-fork-bench-'));
  console.log(JSON.stringify({ stage: 'cleanup', ownedRoot }));
  await rm(ownedRoot, { recursive: true, force: true });
}
