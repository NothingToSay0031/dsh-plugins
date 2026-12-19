// Synthetic compressed headers only. No real session directory is opened.
import { host } from '../test/installed-fixture.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import assert from 'node:assert/strict';
const { JsonlSessionPersistence } = host('@deepseek-ai/dsh-session-persistence-jsonl');
const { Context } = host('@deepseek-ai/cordis');
const contexts = [], root = mkdtempSync(join(tmpdir(), 'dsh-list-bench-'));
const count = Number(process.argv[2] ?? 6305);
const create = () => {
  const ctx = new Context(); contexts.push(ctx);
  return new JsonlSessionPersistence(ctx, { root, compression: 'zstd' });
};
const sample = create();
try {
  for (let i = 0; i < count; i++) {
    const project = i < count * 0.646 ? 0 : 1 + (i % 13);
    const header = { version: 4, id: `sample-${i}`, cwd: `C:/bench-${project}`, createdAt: i + 1,
      delegationDepth: 0, isSeeded: false };
    const file = sample.locate(header).path;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, zstdCompressSync(Buffer.from(JSON.stringify(sample.generationFormat.encodeHeader(header, 0)) + '\n')));
  }
  for (const mode of process.argv.slice(3).length ? process.argv.slice(3) : ['native', 'plugin']) {
    const p = create();
    let stop;
    if (mode === 'plugin' || mode === 'overlap') {
      stop = (await import('../directory.mjs')).installDirectory(p, () => {});
      assert.ok(stop);
    } else if (mode !== 'native') p.listLimit.concurrency = Number(mode);
    const service = contexts.at(-1).get('sessionPersistence');
    const times = [];
    if (mode === 'overlap') {
      void stop.preload();
      // Simulated interval from plugin startup to the renderer's first list pull.
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    for (let i = 0; i < 3; i++) {
      const start = performance.now();
      const list = await service.list();
      times.push(performance.now() - start);
      assert.equal(new Set(list.map(row => row.header.id)).size, count);
    }
    const start = performance.now();
    for (let i = 0; i < 50; i++) assert.equal((await service.stat(`sample-${i}`)).header.id, `sample-${i}`);
    console.log(JSON.stringify({ count, mode, times, stat50: performance.now() - start, stats: stop?.stats }));
    stop?.();
  }
} finally {
  for (const ctx of contexts) await ctx.fiber.dispose();
  assert.equal(dirname(resolve(root)), resolve(tmpdir()));
  assert.ok(basename(root).startsWith('dsh-list-bench-'));
  rmSync(root, { recursive: true, force: true });
}
