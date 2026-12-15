import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createLogIndex, createLogIndexSync, makeEventGuard, zstdFrameEnd } from '../lazy.mjs';
import { createLogIndexPool } from '../index-pool.mjs';
import { installLazyOpen } from '../lazy-open.mjs';
import { host, installed } from './installed-fixture.mjs';

const frame = text => zlib.zstdCompressSync(Buffer.from(text), {
  params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 },
});
const event = (seq, text = `${seq}:中文🙂`) => ({
  type: 'user/message', seq, time: seq + 1, surfaceOp: 'append',
  data: { id: `message-${seq}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] },
});
const line = value => `${JSON.stringify(value)}\n`;
function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-zstd-installed-'));
  const cleanups = [];
  t.after(() => {
    for (const cleanup of cleanups.reverse()) cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  t.cleanup = cleanup => cleanups.push(cleanup);
  return dir;
}

test('installed Zstd: exact frame boundaries ignore concatenation, skippable payload magic and torn checksums', installed, t => {
  const dir = scratch(t);
  const first = frame(line(event(0)));
  const last = frame(line(event(1)));
  const skip = Buffer.alloc(16);
  skip.writeUInt32LE(0x184d2a5f);
  skip.writeUInt32LE(8, 4);
  first.copy(skip, 8, 0, 8); // payload contains a real frame's magic; it must never be searched.
  const bytes = Buffer.concat([first, skip, last]);
  assert.equal(zstdFrameEnd(bytes), first.length);
  assert.equal(zstdFrameEnd(bytes, first.length), first.length + skip.length);
  assert.equal(zstdFrameEnd(bytes, first.length + skip.length), bytes.length);
  for (let cut = first.length - 4; cut < first.length; cut += 1) {
    assert.equal(zstdFrameEnd(first.subarray(0, cut)), 0, `checksum cut ${cut}`);
  }
  assert.equal(zstdFrameEnd(skip.subarray(0, -1)), 0);
  assert.equal(zstdFrameEnd(Buffer.from([1, 2, 3, 4])), -1);
  const file = path.join(dir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(file, bytes);
  const index = createLogIndexSync(file);
  t.cleanup(() => index.close(false));
  assert.equal(index.complete, true);
  assert.equal(index.frameCount, 3);
  assert.deepEqual(index.hydrate(0), event(0));
  assert.deepEqual(index.hydrate(1), event(1));
});

test('installed Zstd: bounded multi-frame history keeps one frame per index entry and persists its prefix', installed, t => {
  const dir = scratch(t);
  const events = Array.from({ length: 12 }, (_, seq) => event(seq, crypto.randomBytes(48 * 1024).toString('base64')));
  const frames = events.map(value => frame(line(value)));
  const bytes = Buffer.concat(frames);
  assert.equal(zlib.zstdDecompressSync(bytes).toString('utf8'), events.map(line).join(''),
    'this installed decoder processes concatenated frames, unlike the old bytesWritten assumption');
  const file = path.join(dir, 'session.v4.jsonl.zstd');
  const cacheFile = path.join(dir, 'table.idx');
  fs.writeFileSync(file, bytes);
  const index = createLogIndexSync(file, { cacheFile });
  assert.equal(index.frameCount, frames.length);
  assert.equal(index.events, events.length);
  assert.deepEqual(index.hydrate(5), events[5]);
  assert.ok(index.retainedBytes() < 2 * 1024 * 1024, 'hydration retains one decoded frame, not the whole history');
  assert.equal(index.saveCache(), true);
  index.close(false);
  const reopened = createLogIndex(file, { cacheFile });
  t.cleanup(() => reopened.close(false));
  assert.equal(reopened.adopted, true);
  assert.equal(reopened.frameCount, frames.length - 1, 'the conservative EOF frame is re-read, not persisted');
  reopened.advance(Infinity);
  assert.equal(reopened.frameCount, frames.length);
  assert.deepEqual(reopened.hydrate(11), events[11]);
});

test('installed backend: a small header followed by a frame over 1 MiB opens lazily without truncated-input fallback', installed, async t => {
  const dir = scratch(t);
  const Backend = host('@deepseek-ai/dsh-session-persistence-jsonl').JsonlSessionPersistence;
  const rootContext = { reflect: { provide() {} }, inject() {}, events: { dispatch() { return []; } },
    logger: { warn() {}, error() {} }, effect() { return () => {}; } };
  const backend = new Backend(rootContext, { root: dir, compression: 'zstd' });
  const id = 'zstd-header-regression';
  const meta = { type: 'session', version: 4, id, createdAt: 1, isSeeded: false, delegationDepth: 0 };
  const events = [event(0, crypto.randomBytes(1200 * 1024).toString('base64')), event(1)];
  const header = frame(line(meta));
  const body = frame(line(events[0]));
  assert.ok(body.length > 1024 * 1024);
  const bytes = Buffer.concat([header, body, frame(line(events[1]))]);
  const file = backend.locate({ ...meta, version: 4 }).path;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  const expected = await backend.decodeStoredLog(file, id, bytes, 'revision');
  const guard = { known: host('@deepseek-ai/dsh-session').KNOWN_SESSION_EVENT_TYPES, adopt: null, resolved: true };
  const pool = createLogIndexPool({ maxEntries: 2, maxBytes: 64 * 1024 * 1024 });
  const handles = new Map();
  const rows = [];
  const uninstall = installLazyOpen({ ctx: { get: () => backend },
    cfg: { lazyOpenMinMB: 1, lazyOpenBudgetMs: 8, lazyOpenHeadroomMB: 1e9 }, pool, guard,
    record: value => rows.push(value),
    handleForFile(filename) {
      if (!handles.has(filename)) handles.set(filename, pool.createHandle(filename, { validate: makeEventGuard(guard, filename) }));
      return handles.get(filename);
    },
  });
  assert.equal(typeof uninstall, 'function', 'the current installed backend passes the guarded lazy-open seam');
  t.cleanup(() => { uninstall(); pool.close(); });
  const stored = await backend.decodeStoredLog(file, id, bytes, 'revision');
  assert.equal(stored.events[0].__lazy, true, JSON.stringify(rows));
  assert.ok(rows.some(row => row.event === 'lazy-open'));
  assert.ok(!rows.some(row => row.event === 'lazy-open-error'));
  assert.deepEqual(stored.meta, expected.meta);
  assert.deepEqual(JSON.parse(JSON.stringify(stored.events)), expected.events);
});
