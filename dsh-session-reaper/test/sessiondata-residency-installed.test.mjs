import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { modernSession, resolveDataSession, verifyDataSession, dataResidencyFor } from '../sessiondata-residency.mjs';

const installed = process.env.DSH_INSTALL_DIR;
const require = installed ? createRequire(`${installed.replace(/[\\/]$/, '')}/package.json`) : null;
const skip = !require || !modernSession;

async function fixture(persisted = false, projections = []) {
  const { Context } = require('@deepseek-ai/cordis');
  const { Session, SessionStore } = require('@deepseek-ai/dsh-session-store');
  const { ArraySessionData } = require('@deepseek-ai/dsh-session-data');
  const { PersistedSessionDataService } = require('@deepseek-ai/dsh-session-data-persisted');
  const { checkSessionLog, buildSessionHeader } = require('@deepseek-ai/dsh-session');
  const ctx = new Context();
  new SessionStore(ctx);
  const service = new PersistedSessionDataService(ctx);
  await Promise.resolve();
  const id = 'residency-installed-fixture';
  const data = persisted ? await service.create(id)
    : new ArraySessionData(checkSessionLog(id, buildSessionHeader(id), undefined, undefined, 'snapshot'), service);
  const session = Session.fromData(data, { mode: 'create', projections });
  return { ctx, service, data, session, close: async () => { await data.close(); await ctx.fiber.dispose(); } };
}
const message = id => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: id }] });
function lazyView(event, counter) {
  const value = structuredClone(event), view = {};
  for (const key of Object.keys(value)) Object.defineProperty(view, key, ['data', 'surfaceOp', 'sourceEventSeqs'].includes(key)
    ? { enumerable: true, get() { counter.reads++; return value[key]; } }
    : { enumerable: true, value: value[key] });
  return Object.freeze(view);
}

test('installed data residency resolves exact current Session', { skip }, () => {
  assert.equal(resolveDataSession(), modernSession);
  assert.equal(verifyDataSession(modernSession), true);
  assert.equal(verifyDataSession(class Unknown {}), false);
});

for (const persisted of [false, true]) test(`dual-owner replacement preserves snapshots, state, async view and append (${persisted ? 'persisted' : 'array'})`, { skip }, async () => {
  const f = await fixture(persisted);
  try {
    const { session: s, data } = f;
    s.append('user/message', message('first'), { surfaceOp: 'append' });
    const before = s.snapshotEvents(), old = before[0], range = s.snapshotEvents(0, 1);
    const states = data.getStates();
    const history = structuredClone(s.toolHistory()), messages = structuredClone(s.deriveMessages());
    const counter = { reads: 0 }, lazy = lazyView(old, counter), cap = dataResidencyFor(s);
    assert.ok(cap);
    assert.notEqual(s.log, data.events);
    assert.equal(cap.replace(0, old, lazy), true);
    assert.equal(counter.reads, 0);
    assert.equal(s.log[0], lazy);
    assert.equal(data.events[0], lazy);
    assert.equal(s.eventAt(0), lazy);
    assert.equal(s.readonlyView().eventAt(0), lazy);
    assert.equal((await s.readEvents())[0], lazy);
    assert.equal((await s.readonlyView().readEvents())[0], lazy);
    assert.equal(counter.reads, 0);
    assert.notEqual(s.snapshotEvents(), before);
    assert.equal(before[0], old);
    assert.equal(range[0], old);
    assert.deepEqual(structuredClone(lazy), structuredClone(old));
    assert.deepEqual(data.getStates(), states);
    assert.deepEqual(s.toolHistory(), history);
    assert.deepEqual(s.deriveMessages(), messages);
    assert.equal(cap.dropDerived(s.log, s.seq), true);
    assert.equal(cap.cacheInfo().derivedMessages, 0);
    assert.deepEqual(s.deriveMessages(), messages);
    s.append('user/message', message('second'), { surfaceOp: 'append' });
    assert.equal(s.seq, 2);
    assert.equal(s.log[1], data.events[1]);
    assert.equal(s.snapshotEvents()[0], lazy);
    assert.equal(s.deriveMessages().at(-1).id, 'second');
    assert.equal(cap.replace(0, old, lazy), false);
    const unknown = Object.create(s);
    assert.equal(dataResidencyFor(unknown), null);
  } finally { await f.close(); }
});

test('compaction boundary and projected pins preserve live messages', { skip }, async () => {
  const projection = Object.freeze({ type: 'plugin:residency/rewrite', project(event, c) {
    const seq = c.nodes.find(n => n < event.seq);
    if (seq === undefined) return new Map();
    const source = c.messages.get(seq) ?? c.events[seq - c.baseSeq]?.data?.message ?? c.events[seq - c.baseSeq]?.data;
    return new Map([[seq, Object.freeze({ ...source, content: Object.freeze([Object.freeze({ type: 'text', text: 'projected' })]) })]]);
  } });
  const f = await fixture(false, [projection]);
  try {
    const { session: s, data } = f, cap = dataResidencyFor(s);
    s.append('system/message', { turn: 0, step: 0, message: { id: 'head', role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'head' }] } }, { surfaceOp: 'append' });
    s.append('user/message', message('old-one'), { surfaceOp: 'append' });
    s.append('user/message', message('old-two'), { surfaceOp: 'append' });
    s.append('user/message', message('summary'), { surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 }, sourceEventSeqs: [1, 2] });
    s.append('user/message', message('tail'), { surfaceOp: 'append' });
    const messages = structuredClone(s.deriveMessages()), state = data.getStates();
    assert.deepEqual(cap.archiveBoundary(s.log, 1), { from: 3, floor: 3, head: 0 });
    const reads = { reads: 0 };
    for (const seq of [1, 2]) assert.equal(cap.replace(seq, s.log[seq], lazyView(s.log[seq], reads)), true);
    assert.equal(reads.reads, 0);
    assert.deepEqual(s.deriveMessages(), messages);
    assert.deepEqual(data.getStates(), state);
    s.append('user/message', message('later'), { surfaceOp: 'append' });
    assert.equal(cap.archiveBoundary(s.log, 1).from, 3);
    s.deriveMessages();
    s.append(projection.type, { marker: 'one' });
    assert.equal(cap.archiveBoundary(s.log, 1), null);
    s.deriveMessages();
    assert.equal(cap.projectedAt(0), true);
    const projected = s.surfaceManager._state.projectedMessages;
    const after = structuredClone(s.deriveMessages());
    assert.equal(cap.dropDerived(s.log, s.seq), true);
    assert.equal(s.surfaceManager._state.projectedMessages, projected);
    assert.equal(cap.cacheInfo().projectedMessages, 1);
    assert.equal(cap.cacheInfo().stateReclaimable, false);
    assert.deepEqual(s.deriveMessages(), after);
    assert.equal(cap.archiveBoundary(s.log, 1).from, 3);
  } finally { await f.close(); }
});

test('unknown overrides and nonwritable slots cannot partially replace either owner', { skip }, async () => {
  for (const drift of ['frozen-events', 'readonly-cache', 'own-reader']) {
    const f = await fixture();
    try {
      const { session: s, data } = f;
      s.append('user/message', message(drift), { surfaceOp: 'append' });
      s.deriveMessages();
      const original = s.log[0], cap = dataResidencyFor(s), counter = { reads: 0 };
      const lazy = lazyView(original, counter);
      if (drift === 'frozen-events') Object.freeze(data.events);
      if (drift === 'readonly-cache') Object.defineProperty(data, 'eventsSnapshot', { writable: false });
      if (drift === 'own-reader') Object.defineProperty(data, 'readEvents', { value: data.readEvents });
      assert.equal(cap.replace(0, original, lazy), false);
      assert.equal(s.log[0], original);
      assert.equal(data.events[0], original);
      assert.equal(counter.reads, 0);
    } finally { await f.close(); }
  }
});
