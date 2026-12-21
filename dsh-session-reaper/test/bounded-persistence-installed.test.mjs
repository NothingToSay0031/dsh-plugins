import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import os from 'node:os';
import path from 'node:path';
import { createZstdDecompress, zstdDecompressSync } from 'node:zlib';
import { installBoundedPersistence, probeBoundedPersistence } from '../bounded-persistence.mjs';
import { createHistoryQueue } from '../scheduler.mjs';

const installDir = process.env.DSH_INSTALL_DIR;
const available = installDir && (process.versions.electron || !/\.asar(?:[\\/]|$)/i.test(installDir));
const installed = { skip: available ? false : 'requires the installed Electron-as-Node runtime' };
const host = available ? createRequire(path.join(installDir, 'package.json')) : null;
const Backend = host?.('@deepseek-ai/dsh-session-persistence-jsonl').JsonlSessionPersistence;
const { Session } = host?.('@deepseek-ai/dsh-session-store') ?? {};
const { ArraySessionData, buildForkCreation } = host?.('@deepseek-ai/dsh-session-data') ?? {};
const { checkSessionLog, buildSessionHeader } = host?.('@deepseek-ai/dsh-session') ?? {};
const getTraceable = host?.('@deepseek-ai/cordis').getTraceable;
const Context = host?.('@deepseek-ai/cordis').Context;
const CAP = 4096;

function context() {
  return { reflect: { provide() {} }, inject() {}, events: { dispatch() { return []; } },
    logger: { warn() {}, error() {} }, effect() { return () => {}; } };
}

function fixture() {
  const parentData = new ArraySessionData(checkSessionLog('parent', buildSessionHeader('parent'),
    [], 0, 'snapshot'), {});
  const parent = Session.fromData(parentData, { mode: 'create' });
  for (let i = 0; i < 80; i += 1) parent.append('user/message', {
    id: `message-${i}`, role: 'user', source: { kind: 'user' },
    content: [{ type: 'text', text: `${i}:中文🙂:` + 'z'.repeat(450) }],
  }, { surfaceOp: 'append' });
  const fork = buildForkCreation(parentData, 'child', { at: parent.seq - 1,
    meta: { parentSession: 'parent', delegationDepth: 0 } });
  const childData = new ArraySessionData(checkSessionLog('child', fork.header,
    fork.options.seed, fork.options.inheritedEventCount, 'snapshot'), {});
  const child = Session.fromData(childData, { mode: 'create' });
  return { child, seed: child.snapshotEvents(), header: child.header };
}

async function setup(t, compression = 'zstd', maxBatchBytes = CAP) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bounded-persistence-'));
  const backend = new Backend(context(), { root, compression });
  const dispose = installBoundedPersistence(backend, { maxBatchBytes });
  assert.equal(typeof dispose, 'function');
  t.after(async () => {
    for (const handle of [...backend.tracker.openHandles]) await handle.close();
    dispose();
    // root is the absolute directory created above, exclusively owned by this test.
    await rm(root, { recursive: true, force: true });
  });
  return { backend, dispose, ...fixture() };
}

test('history queue lets a nested decoder run and releases the next waiter after failure or abort', async () => {
  const queue = createHistoryQueue(), controller = new AbortController(), order = [];
  const { promise, resolve } = Promise.withResolvers();
  const open = queue.run('open', undefined, async () => {
    await promise;
    await queue.run('decode', undefined, async () => { order.push('nested'); });
  });
  const abort = queue.run('fork', controller.signal, () => order.push('cancelled'));
  const bad = queue.run('decode', undefined, async () => { order.push('bad'); throw Error('data error'); });
  const retry = queue.run('fork', undefined, () => order.push('retry'));
  controller.abort();
  await assert.rejects(abort, { name: 'AbortError' });
  assert.equal(queue.stats.queued, 2);
  resolve();
  await open;
  await assert.rejects(bad, /data error/);
  await retry;
  assert.deepEqual(order, ['nested', 'bad', 'retry']);
  assert.equal(queue.stats.queued, 0);
  assert.equal(queue.stats.active, null);
});

for (const compression of ['none', 'zstd']) test(`fork is atomic, bounded, exact, resumable (${compression})`, installed, async t => {
  const { backend, dispose, header, seed, child } = await setup(t, compression);
  const options = { inheritedEventCount: child.inheritedEventCount,
    parentSource: { sessionId: 'parent', endSeq: seed.length, events: seed } };
  assert.ok(seed.length > 80);
  const rawEncoder = Object.getPrototypeOf(backend).encodeMaterialization;
  const expected = await rawEncoder.call(backend, header, options.inheritedEventCount, seed);
  const handle = await backend.create(header, options);
  assert.equal(handle.inheritedEventCount, child.inheritedEventCount);
  assert.deepEqual((await handle.read()).events, seed);
  assert.ok(dispose.stats.batches > 10);
  assert.ok(dispose.stats.maxBatchBytes <= CAP);
  assert.equal(dispose.stats.oversizedEvents, 0);
  const storedPath = backend.locate(header).path;
  const bytes = await readFile(storedPath);
  const plaintext = compression === 'zstd' ? zstdDecompressSync(bytes) : bytes;
  const expectedPlaintext = compression === 'zstd' ? zstdDecompressSync(expected) : Buffer.from(expected);
  assert.deepEqual(plaintext, expectedPlaintext);
  if (compression === 'zstd') {
    const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
    let count = 0;
    for (let at = bytes.indexOf(magic); at >= 0; at = bytes.indexOf(magic, at + 4)) count += 1;
    assert.ok(count > 10, `expected bounded multi-frame fork, got ${count}`);
  }
  await assert.rejects(backend.create(header, options), /already exists/);
  await assert.rejects(backend.open(header.id, 'write'), /already owned/);
  await handle.close();
  await assert.rejects(handle.append([]), /closed handle/);
  const resumed = await backend.open(header.id, 'write');
  const restored = await resumed.read();
  assert.deepEqual(restored.events, seed);
  assert.equal(resumed.inheritedEventCount, child.inheritedEventCount);
  const session = Session.fromData(new ArraySessionData(checkSessionLog(header.id, header,
    restored.events, resumed.inheritedEventCount, 'snapshot'), {}), { mode: 'restore' });
  assert.deepEqual(session.deriveMessages(), child.deriveMessages());
  const appended = { ...seed[0], seq: seed.length, time: 100,
    data: { ...seed[0].data, id: 'after-resume' } };
  await resumed.append([appended]);
  await resumed.flush();
  assert.deepEqual((await resumed.read()).events, [...seed, appended]);
  await resumed.close();
  assert.deepEqual((await readFile(storedPath)).subarray(0, bytes.length), bytes);
});

test('releaseMemo evicts only the verified handoff cache and preserves public reads', installed, async t => {
  const { backend, dispose, header, seed, child } = await setup(t);
  const writer = await backend.create(header, { inheritedEventCount: child.inheritedEventCount,
    parentSource: { sessionId: 'parent', endSeq: seed.length, events: seed } });
  await writer.close();
  const reader = await backend.open(header.id, 'read');
  const before = await reader.read();
  assert.equal(backend.coldLogMemo.has(header.id), true);
  assert.equal(dispose.releaseMemo(header.id), true);
  assert.equal(backend.coldLogMemo.has(header.id), false);
  assert.equal(dispose.releaseMemo(header.id), false);
  assert.deepEqual(await reader.read(), before);
  assert.equal(backend.coldLogMemo.has(header.id), true);
  const memo = backend.coldLogMemo;
  backend.coldLogMemo = new Proxy(memo, {});
  assert.equal(dispose.releaseMemo(header.id), false);
  assert.equal(memo.has(header.id), true);
  backend.coldLogMemo = memo;
  await reader.close();
  dispose();
  assert.equal(dispose.releaseMemo(header.id), false);
});

test('releaseResidency drops current writer primed and memo without changing reads, append or ownership', installed, async t => {
  const { backend, dispose, header, seed, child } = await setup(t);
  const service = getTraceable(new Context(), backend);
  const created = await service.create(header, { inheritedEventCount: child.inheritedEventCount,
    parentSource: { sessionId: 'parent', endSeq: seed.length, events: seed } });
  await created.close();
  const writer = await service.open(header.id, 'write');
  assert.notEqual(writer.storage, backend, 'real Cordis calls retain the context-wrapped backend');
  assert.equal(writer.state.primed.status, 'current');
  const before = await writer.read();
  assert.deepEqual(dispose.releaseResidency(header.id), {
    memoReleased: true, primedReleased: true, primedRetained: false, reason: 'released',
  });
  assert.equal(writer.state.primed, undefined);
  assert.equal(backend.coldLogMemo.has(header.id), false);
  assert.deepEqual(await writer.read(), before);
  await assert.rejects(backend.open(header.id, 'write'), /already owned/);
  const event = { ...seed[0], seq: seed.length, time: 123,
    data: { ...seed[0].data, id: 'after-primed-release' } };
  await writer.append([event]);
  assert.deepEqual((await writer.read()).events, [...seed, event]);
  await writer.close();
  assert.equal(dispose.releaseResidency(header.id).primedRetained, false);
});

test('releaseResidency retains prepared, repair-bearing and stale-generation primed prefixes', installed, async t => {
  const { backend, dispose, header, seed, child } = await setup(t);
  const created = await backend.create(header, { inheritedEventCount: child.inheritedEventCount,
    parentSource: { sessionId: 'parent', endSeq: seed.length, events: seed } });
  await created.close();
  const writer = await backend.open(header.id, 'write');
  const original = writer.state.primed;
  for (const [altered, reason] of [
    [{ ...original, status: 'prepared' }, 'primed-not-current'],
    [{ ...original, revision: 'stale' }, 'revision'],
    [{ ...original, tornTruncateTo: 10 }, 'repair'],
  ]) {
    writer.state.primed = altered;
    const report = dispose.releaseResidency(header.id);
    assert.equal(report.primedReleased, false);
    assert.equal(report.primedRetained, true);
    assert.equal(report.reason, reason);
    assert.equal(writer.state.primed, altered);
  }
  writer.state.primed = original;
  writer.state.recoveredTail = [seed[0]];
  assert.equal(dispose.releaseResidency(header.id).primedRetained, true);
  assert.equal(writer.state.primed, original);
  writer.state.recoveredTail = [];
  writer.state.tornTruncateTo = 10;
  assert.equal(dispose.releaseResidency(header.id).primedRetained, true);
  writer.state.tornTruncateTo = undefined;
  assert.equal(dispose.releaseResidency(header.id).primedReleased, true);
  assert.equal(dispose.releaseResidency(header.id).primedRetained, false);
  const state = writer.state;
  writer.state = new Proxy(state, {});
  assert.equal(dispose.releaseResidency(header.id).primedRetained, true);
  writer.state = state;
  assert.deepEqual((await writer.read()).events, seed);
  await writer.close();
});

test('aborted create publishes nothing and releases ownership', installed, async t => {
  const { backend, header, seed, child } = await setup(t);
  const controller = new AbortController();
  controller.abort(new Error('cancel fork'));
  await assert.rejects(backend.create(header, { signal: controller.signal,
    inheritedEventCount: child.inheritedEventCount, parentSource: { events: seed } }), /cancel fork/);
  assert.equal(await backend.stat(header.id), undefined);
  const handle = await backend.create(header, { inheritedEventCount: child.inheritedEventCount,
    parentSource: { events: seed } });
  await handle.close();
});

test('abort after the transaction starts retains original complete-commit semantics', installed, async t => {
  const { backend, header, seed, child } = await setup(t);
  const controller = new AbortController();
  const original = backend.generationFormat.encodeEvent;
  let calls = 0;
  backend.generationFormat.encodeEvent = event => {
    assert.equal(existsSync(backend.locate(header).path), false,
      'no final artifact may become visible while bounded seed frames are still encoding');
    if (++calls === 30) controller.abort(new Error('abort during staged write'));
    return original(event);
  };
  const dispose = installBoundedPersistence(backend, { maxBatchBytes: CAP });
  const handle = await backend.create(header, { signal: controller.signal,
    inheritedEventCount: child.inheritedEventCount, parentSource: { events: seed } });
  assert.equal(controller.signal.aborted, true);
  assert.deepEqual((await handle.read()).events, seed);
  await handle.close();
  dispose();
});

test('mid-encoding create failure leaves no published fork; append failure rolls back', installed, async t => {
  const { backend, header, seed, child } = await setup(t);
  const original = backend.generationFormat.encodeEvent;
  const marker = new Error('injected encoder failure');
  // Sizing uses the backend codec; fail after several frames reached the staged file.
  let calls = 0;
  backend.generationFormat.encodeEvent = event => {
    if (++calls === 30) throw marker;
    return original(event);
  };
  // Reinstall captures the selected codec, exactly like initial service activation.
  const failurePatch = installBoundedPersistence(backend, { maxBatchBytes: CAP });
  const options = { inheritedEventCount: child.inheritedEventCount, parentSource: { events: seed } };
  await assert.rejects(backend.create(header, options), error => error === marker);
  assert.equal(await backend.stat(header.id), undefined);
  assert.equal(backend.tracker.writers.has(header.id), false);
  backend.generationFormat.encodeEvent = original;
  failurePatch();
  const healthy = installBoundedPersistence(backend, { maxBatchBytes: CAP });
  const handle = await backend.create(header, options);
  const before = await readFile(backend.locate(header).path);
  backend.generationFormat.encodeEvent = event => {
    if (event.seq === seed.length + 29) throw marker;
    return original(event);
  };
  const appendPatch = installBoundedPersistence(backend, { maxBatchBytes: CAP });
  const tail = Array.from({ length: 40 }, (_, i) => ({ ...seed[0], seq: seed.length + i,
    time: 200 + i, data: { ...seed[0].data, id: `tail-${i}` } }));
  await assert.rejects(handle.append(tail), error => error === marker);
  assert.deepEqual(await readFile(backend.locate(header).path), before);
  assert.deepEqual((await handle.read()).events, seed);
  backend.generationFormat.encodeEvent = original;
  appendPatch();
  const finalPatch = installBoundedPersistence(backend, { maxBatchBytes: CAP });
  await handle.append([tail[0]]);
  await handle.close();
  finalPatch(); healthy();
});

test('unknown backends and foreign overrides are untouched; reinstall and disposal restore methods', installed, async t => {
  const { backend, dispose } = await setup(t);
  assert.equal(probeBoundedPersistence(backend), true);
  const savedInstall = process.env.DSH_INSTALL_DIR;
  const savedEntry = process.argv[1];
  try {
    delete process.env.DSH_INSTALL_DIR;
    process.argv[1] = path.join(installDir, 'package.json');
    assert.equal(probeBoundedPersistence(backend), true,
      'a real absolute Host entry resolves the backend without tool-only environment variables');
  } finally {
    process.env.DSH_INSTALL_DIR = savedInstall;
    process.argv[1] = savedEntry;
  }
  assert.equal(installBoundedPersistence({}), null);
  const proxy = getTraceable(context(), backend);
  assert.notEqual(proxy, backend);
  assert.equal(probeBoundedPersistence(proxy), true);
  const next = installBoundedPersistence(proxy, { maxBatchBytes: CAP });
  dispose();
  assert.equal(Object.hasOwn(backend, 'encodeEventBatch'), true);
  next(); next();
  assert.equal(Object.hasOwn(backend, 'encodeEventBatch'), false);
  const foreign = async () => '';
  backend.encodeEventBatch = foreign;
  assert.equal(installBoundedPersistence(backend), null);
  assert.equal(backend.encodeEventBatch, foreign);
  delete backend.encodeEventBatch;
});

test('one oversized indivisible event is preserved and reported, never truncated', installed, async t => {
  const { backend, dispose, header, seed } = await setup(t);
  const event = { ...seed[0], seq: 0, data: { ...seed[0].data,
    content: [{ type: 'text', text: '中文🙂'.repeat(CAP) }] } };
  const events = [event, { type: 'session/end-seed', seq: 1, time: 1, data: { inherited: true } }];
  const handle = await backend.create(header, { inheritedEventCount: 1,
    parentSource: { sessionId: 'parent', endSeq: 1, events } });
  assert.deepEqual((await handle.read()).events, events);
  assert.equal(dispose.stats.oversizedEvents, 1);
  assert.ok(dispose.stats.maxBatchBytes > CAP);
  await handle.close();
});

test('over 400 MiB Unicode fork persists losslessly in bounded frames with a 256 MiB heap',
  { ...installed, timeout: 60000 }, async t => {
    const cap = 1024 * 1024;
    const { backend, dispose, header, seed } = await setup(t, 'zstd', cap);
    const payload = '中文🙂'.repeat(3000);
    const count = 15000;
    const events = Array.from({ length: count }, (_, seq) => ({
      ...seed[0], seq, data: { ...seed[0].data, id: `large-${seq}`,
        content: [{ type: 'text', text: payload }] },
    }));
    events.push({ type: 'session/end-seed', seq: count, time: 1, data: { inherited: true } });
    let logicalBytes = 0;
    const encode = backend.generationFormat.encodeEvent;
    for (const event of events) logicalBytes += Buffer.byteLength(JSON.stringify(encode(event))) + 1;
    assert.ok(logicalBytes > 400 * 1024 * 1024);
    const started = performance.now();
    const handle = await backend.create(header, { inheritedEventCount: count,
      parentSource: { sessionId: 'parent', endSeq: count, events } });
    await handle.close();
    assert.ok(dispose.stats.maxBatchBytes <= cap);
    assert.equal(dispose.stats.oversizedEvents, 0);
    assert.ok(dispose.stats.batches > 400);
    const source = createReadStream(backend.locate(header).path);
    const decoder = createZstdDecompress();
    source.on('error', error => decoder.destroy(error));
    source.pipe(decoder);
    const lines = createInterface({ input: decoder, crlfDelay: Infinity });
    let row = -1;
    for await (const line of lines) {
      if (row === -1) assert.equal(JSON.parse(line).id, header.id);
      else assert.deepEqual(JSON.parse(line), encode(events[row]));
      row += 1;
    }
    assert.equal(row, events.length);
    t.diagnostic(JSON.stringify({ logicalBytes, encodingBatches: dispose.stats.batches,
      maximumEncodingBatchBytes: dispose.stats.maxBatchBytes,
      elapsedMs: Math.round(performance.now() - started), node: process.version,
      electron: process.versions.electron }));
  });
