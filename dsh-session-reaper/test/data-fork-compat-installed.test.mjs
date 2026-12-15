import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { lazyEvent, freezeDeep } from '../lazy.mjs';
import { installDataForkCompat, probeDataForkCompat, seedForDataValidation } from '../data-fork-compat.mjs';

const installed = !!process.env.DSH_INSTALL_DIR && !!process.versions.electron;
const options = { skip: installed ? false : 'requires the installed Desktop Electron runtime' };
const require = installed ? createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json')) : null;

function fixture() {
  const { Context } = require('@deepseek-ai/cordis');
  const { PersistedSessionDataService } = require('@deepseek-ai/dsh-session-data-persisted');
  const { Session } = require('@deepseek-ai/dsh-session-store');
  const ctx = new Context();
  const service = new PersistedSessionDataService(ctx);
  return { ctx, service, Session };
}

test('data seed envelopes hydrate once in the core validator and leave source snapshots unchanged', options, async () => {
  const { ctx, service, Session } = fixture();
  const sourceData = await service.create('source');
  const source = Session.fromData(sourceData, { mode: 'create' });
  source.append('user/message', { id: 'm1', role: 'user', source: { kind: 'user' },
    content: [{ type: 'text', text: '完整历史 中文 🙂' }] }, { surfaceOp: 'append' });
  const original = source.eventAt(0);
  let reads = 0;
  const view = Object.freeze(lazyEvent(original, 0, () => { reads++; return original; }));
  source.log[0] = view;
  sourceData.events[0] = view;
  sourceData.eventsSnapshot = undefined;
  const snapshot = await source.readEvents();
  const envelope = seedForDataValidation(snapshot);
  assert.notEqual(envelope, snapshot);
  assert.equal(reads, 0);
  assert.deepEqual(Reflect.ownKeys(envelope[0]), Object.keys(original));
  assert.equal(probeDataForkCompat(service), true);
  await assert.rejects(source.readonlyView().fork('unpatched', { at: 0 }), /losslessly JSON/);
  const handle = installDataForkCompat(service);
  try {
    assert.equal(typeof handle, 'function');
    assert.equal(probeDataForkCompat(service), true);
    const childData = await source.readonlyView().fork('child', { at: 0,
      meta: { parentSession: source.id, origin: 'subagent', delegationDepth: 1 } });
    const child = Session.fromData(childData, { mode: 'create' });
    assert.equal(child.inheritedEventCount, 1);
    assert.equal(child.seq, 2);
    assert.deepEqual(child.eventAt(0), original);
    assert.equal(child.eventAt(1).type, 'session/end-seed');
    assert.equal(child.eventAt(1).data.inherited, true);
    assert.deepEqual(child.deriveMessages(), source.deriveMessages());
    assert.equal(source.eventAt(0), view);
    assert.equal((await source.readEvents())[0], snapshot[0]);
    assert.equal('__lazy' in child.eventAt(0), false);
    assert.ok(Object.isFrozen(child.eventAt(0).data.content));
    handle(); // Existing lazy data still forks after the governor stops.
    const afterRetire = await source.readonlyView().fork('retired', { at: 0 });
    assert.deepEqual((await afterRetire.readEvents())[0], original);
    const next = installDataForkCompat(service);
    handle.dispose(); // Cannot remove the successor.
    assert.equal(probeDataForkCompat(service), true);
    const successor = await source.readonlyView().fork('successor', { at: 0 });
    assert.deepEqual((await successor.readEvents())[0], original);
    next.dispose();
    await Promise.all([childData.close(), afterRetire.close(), successor.close()]);
  } finally {
    handle?.dispose();
    await sourceData.close();
    await ctx.fiber.dispose();
  }
});

test('provider lifetime refusal precedes lazy seed hydration; foreign providers remain untouched', options, async () => {
  const { ctx, service } = fixture();
  const dispose = installDataForkCompat(service);
  let reads = 0;
  const original = freezeDeep({ seq: 0, type: 'session/end-seed', time: 1, data: {} });
  const view = Object.freeze(lazyEvent(original, 0, () => { reads++; return original; }));
  await ctx.fiber.dispose();
  await assert.rejects(service.create('expired', undefined, { seed: [view] }),
    error => error.code === 'SESSION_DATA_SERVICE_UNAVAILABLE');
  assert.equal(reads, 0);
  const foreign = { createData() {} };
  assert.equal(installDataForkCompat(foreign), null);
  assert.deepEqual(Object.keys(foreign), ['createData']);
  dispose.dispose();
});
