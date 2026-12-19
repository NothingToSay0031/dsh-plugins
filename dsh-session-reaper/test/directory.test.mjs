import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, rename, appendFile } from 'node:fs/promises';
import { zstdCompressSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve } from 'node:path';
import { installed, host } from './installed-fixture.mjs';
import { installBoundedPersistence } from '../bounded-persistence.mjs';
import { installDirectory } from '../directory.mjs';
import { applyGovernor } from '../runtime.mjs';
import { normalizeConfig } from '../config.mjs';

async function fixture(t, concurrency = 3) {
  const { Context } = host('@deepseek-ai/cordis');
  const { JsonlSessionPersistence } = host('@deepseek-ai/dsh-session-persistence-jsonl');
  const ctx = new Context();
  const root = await mkdtemp(join(tmpdir(), 'dsh-directory-'));
  const p = new JsonlSessionPersistence(ctx, { root, compression: 'zstd', listConcurrency: concurrency });
  const bounded = installBoundedPersistence(p);
  const rows = [], stop = installDirectory(p, row => rows.push(row));
  t.after(async () => {
    stop?.(); bounded?.(); await ctx.fiber.dispose();
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    assert.ok(basename(root).startsWith('dsh-directory-'));
    await rm(root, { recursive: true, force: true });
  });
  assert.ok(stop);
  const create = async (id, project = 1) => {
    const header = { version: 4, id, cwd: `C:/bench-${project}`, createdAt: 1, delegationDepth: 0, isSeeded: false };
    const file = p.locate(header).path;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, zstdCompressSync(Buffer.from(JSON.stringify(p.generationFormat.encodeHeader(header, 0)) + '\n')));
    return file;
  };
  return { p, service: ctx.get('sessionPersistence'), stop, create, rows, ctx, bounded, root };
}

test('only the installed backend is eligible', () => assert.equal(installDirectory({}), null));

test('governor attaches late services and restores native methods on shutdown', installed, async t => {
  const { ctx, p, stop, bounded, create, root } = await fixture(t);
  stop(); bounded();
  await create('cold');
  ctx.provide('sessions', { list: () => [], get: () => undefined });
  ctx.provide('agents', { get: () => undefined });
  const governor = applyGovernor(ctx, normalizeConfig({ dryRun: false, logFile: join(root, 'test.jsonl') }));
  try {
    assert.equal(Object.hasOwn(p, 'list'), true);
    const { SessionQueryEngine } = host('@deepseek-ai/dsh-session-query');
    const query = new SessionQueryEngine(ctx, { preparedSessionCacheSize: 1 });
    ctx.provide('sessionController', {});
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(p.rootEncodingCheck);
    assert.ok(Object.hasOwn(query._observations, 'read'));
    assert.equal((await ctx.get('sessionPersistence').list()).length, 1);
    governor.stop();
    assert.equal(Object.hasOwn(query._observations, 'read'), false);
    assert.equal(Object.hasOwn(p, 'list'), false);
    assert.equal(p.listLimit.concurrency, 3);
  } finally { governor.stop(); await governor.flush(); }
});

test('native list reuses unchanged directories through Cordis, sees writes, removes and additions', installed, async t => {
  const { p, service, stop, create, rows } = await fixture(t);
  const file = await create('a');
  const initial = await service.list();
  assert.equal(initial.length, 1);
  assert.ok(p.rootEncodingCheck);
  assert.deepEqual(await service.list(), initial);
  assert.equal(stop.stats.hits, 1);
  assert.equal(rows[1].reusedDirs, 1);
  await appendFile(file, zstdCompressSync(Buffer.from('\n')));
  assert.notEqual((await service.list())[0].revision, initial[0].revision);
  await create('other', 2);
  assert.equal((await service.list()).length, 2);
  await rename(file, file + '.hidden');
  assert.deepEqual((await service.list()).map(row => row.header.id), ['other']);
  const pending = await service.create({ version: 4, id: 'pending', cwd: 'C:/bench-1', createdAt: 2, delegationDepth: 0, isSeeded: false });
  try { assert.ok((await service.list()).some(row => row.header.id === 'pending')); }
  finally { await pending.close(); }
  const native = Object.getPrototypeOf(p).list;
  assert.deepEqual(await service.list(), await native.call(p));
});

test('format conflicts, duplicates, legacy layout and cancellation still reject', installed, async t => {
  const { service, create, stop } = await fixture(t);
  const a = await create('a/b');
  await service.list(); await service.list();
  assert.equal((await service.stat('a/b')).header.id, 'a/b');
  assert.ok(stop.stats.lookups);
  const signal = AbortSignal.abort(new Error('cancelled'));
  await assert.rejects(service.list({ signal }), /cancelled/);
  await assert.rejects(service.stat('a/b', { signal }), /cancelled/);
  await create('a/b', 2);
  await assert.rejects(service.stat('a/b'), /duplicate/);
  await assert.rejects(service.list(), /duplicate/);
  const conflict = a.slice(0, -5);
  await writeFile(conflict, '');
  await assert.rejects(service.list(), /encoding|compression|configured/);
  await rename(conflict, dirname(a) + '.jsonl');
  await assert.rejects(service.stat('a/b'), /legacy|flat/i);
});

test('reload can reuse a verified listing only on the same live header table', installed, async t => {
  const { p, service, stop, create } = await fixture(t);
  await create('reload');
  const expected = await service.list();
  stop();
  assert.equal(p.listLimit.concurrency, 3);
  assert.equal(p.list, Object.getPrototypeOf(p).list);
  const next = installDirectory(p);
  assert.deepEqual(await service.list(), expected);
  assert.equal(next.stats.hits, 1);
  next();
  await service.list();
  const fresh = installDirectory(p);
  try {
    assert.deepEqual(await service.list(), expected);
    assert.equal(fresh.stats.hits, 0);
  } finally { fresh(); }
});

test('preload overlaps client startup but never serves an obsolete list or delays an abort', installed, async t => {
  const { service, stop, create, rows } = await fixture(t);
  await create('initial');
  const warm = stop.preload();
  assert.ok(warm);
  assert.equal(stop.preload(), undefined);
  const controller = new AbortController();
  const cancelled = service.list({ signal: controller.signal });
  controller.abort(new Error('client closed'));
  await assert.rejects(cancelled, /client closed/);
  await warm;
  assert.equal(rows[0].event, 'directory-warmup');
  await create('new', 2);
  assert.deepEqual((await service.list()).map(r => r.header.id).sort(), ['initial', 'new']);
  assert.equal(rows[1].reusedDirs, 1);
  assert.equal(stop.preload(), undefined);
});

test('non-default limiter and later owners survive disposal', installed, async t => {
  const { p, stop } = await fixture(t, 2);
  assert.equal(p.listLimit.concurrency, 2);
  assert.equal(installDirectory(p), null);
  const other = async () => [];
  p.list = other;
  stop(); stop();
  assert.equal(p.list, other);
  assert.equal(Object.hasOwn(p, 'findLog'), false);
  assert.equal(p.listLimit.concurrency, 2);
});
