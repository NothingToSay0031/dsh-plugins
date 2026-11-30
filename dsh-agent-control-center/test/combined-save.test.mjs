import test from 'node:test';
import assert from 'node:assert/strict';
import { createCombinedSaver } from '../combined-save.js';

function fixture(hooks = {}) {
  const calls = [];
  const save = createCombinedSaver({
    router: {
      validate: async raw => { calls.push('routing-preflight'); await hooks.validate?.(); return raw; },
      assertCurrent: () => { calls.push('revision'); },
      save: async () => { calls.push('routing-write'); await hooks.routing?.(); },
    },
    applyCompaction: async (_body, options) => {
      calls.push(options?.validateOnly ? 'compaction-preflight' : 'compaction-write');
      await hooks.compaction?.(options);
      return { ok: true, changed: true };
    },
    snapshotRouting: async () => { await hooks.snapshot?.(); return { settings: { revision: 2 }, models: [], failures: [] }; },
  });
  return { save, calls, input: { compaction: {}, routing: { revision: 1 } } };
}

test('unified save validates both sides before committing and returns both results', async () => {
  const f = fixture();
  const result = await f.save(f.input);
  assert.equal(result.ok, true);
  assert.deepEqual(f.calls, ['routing-preflight', 'compaction-preflight', 'revision', 'compaction-write', 'routing-write']);
  assert.equal(result.routing.settings.revision, 2);
});

test('invalid routing or compaction preflight never writes either setting', async () => {
  for (const phase of ['validate', 'compaction']) {
    const f = fixture({ [phase]: async () => { throw new Error('invalid'); } });
    const result = await f.save(f.input);
    assert.equal(result.ok, false);
    assert.equal(result.partial, undefined);
    assert.equal(f.calls.some(call => call.endsWith('-write')), false);
  }
});

test('storage failure after compaction explicitly reports partial success', async () => {
  const f = fixture({ routing: async () => { throw new Error('storage unavailable'); } });
  const result = await f.save(f.input);
  assert.equal(result.ok, false);
  assert.equal(result.partial.compactionSaved, true);
  assert.equal(result.partial.routingSaved, false);
});

test('readback failure does not misreport saved routing as unsaved', async () => {
  const f = fixture({ snapshot: async () => { throw new Error('catalog unavailable'); } });
  const result = await f.save(f.input);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'REFRESH_FAILED');
  assert.equal(result.partial.routingSaved, true);
});

test('unified saves serialize rather than overlapping writes', async () => {
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  let count = 0;
  const f = fixture({ routing: async () => { if (++count === 1) { enter(); await gate; } } });
  const first = f.save(f.input);
  await entered;
  const second = f.save(f.input);
  assert.equal(f.calls.filter(call => call === 'routing-preflight').length, 1);
  release();
  assert.equal((await first).ok, true);
  assert.equal((await second).ok, true);
});
