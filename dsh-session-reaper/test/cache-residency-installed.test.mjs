// Installed-runtime checks for the verified derived-cache seam. These exercise the real Session,
// its SurfaceManager projected-message map, and the plugin's lazy event views together.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clearHydration, hydrationStats, lazyEvent } from '../lazy.mjs';
import { residencyFor, resolveLegacySession } from '../residency.mjs';

const installDir = process.env.DSH_INSTALL_DIR;
const needsElectron = !process.versions.electron && /\.asar(?:[\\/]|$)/i.test(installDir ?? '');
const Session = needsElectron ? null : resolveLegacySession();
const installed = { skip: !installDir
  ? 'requires an explicit installed DSH runtime'
  : needsElectron ? 'Desktop ASAR requires Electron-as-Node; run npm run test:installed with the Desktop executable and ASAR paths' : false };

const dataOf = (object, key) => {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor : null;
};
const logOf = (session) => dataOf(session, 'log').value;
const user = (id, text) => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
const assistant = (id, text) => ({ message: { id, role: 'assistant', content: [{ type: 'text', text }] } });

test('dropDerived releases Session.derived after lazy substitution without hydrating', installed, (t) => {
  clearHydration();
  t.after(clearHydration);
  const session = Session.create('cache-lazy-drop');
  session.append('user/message', user('m1', 'hello'), { surfaceOp: 'append' });
  session.append('assistant/message', assistant('a1', 'world'), { surfaceOp: 'append' });
  const derivedSnapshot = session.deriveMessages();
  const derivedBefore = dataOf(session, 'derived').value;
  assert.ok(derivedBefore.length > 0);
  const adapter = residencyFor(session, Session);
  assert.equal(typeof adapter.dropDerived, 'function');

  const originals = logOf(session).slice();
  let reads = 0;
  const hydrate = (seq) => {
    reads += 1;
    return originals[seq];
  };
  const log = logOf(session);
  for (let index = 0; index < log.length; index += 1) {
    log[index] = Object.freeze(lazyEvent(originals[index], originals[index].seq, hydrate));
  }
  reads = 0;

  const info = adapter.cacheInfo();
  assert.equal(reads, 0);
  assert.equal(hydrationStats().cached, 0);
  assert.equal(info.derivedMessages, derivedSnapshot.length);
  assert.equal(info.derivedNodes, 2);
  assert.equal(info.projectedMessages, 0);
  assert.equal(info.projectedReclaimable, false);
  assert.equal(info.droppable, true);
  assert.deepEqual([...info.derivedNodeSeqs], [0, 1]);

  assert.equal(adapter.dropDerived(log, log.length), true);
  assert.equal(reads, 0);
  assert.equal(hydrationStats().cached, 0);
  const afterDerived = dataOf(session, 'derived').value;
  assert.notStrictEqual(afterDerived, derivedBefore);
  assert.equal(afterDerived.length, 0);
  assert.equal(dataOf(session, 'derivedNodes').value, 0);
  assert.ok(derivedBefore.length > 0);
  const dropped = adapter.cacheInfo();
  assert.equal(dropped.derivedMessages, 0);
  assert.equal(dropped.derivedNodes, 0);

  const rebuilt = session.deriveMessages();
  assert.ok(reads > 0);
  assert.deepEqual(rebuilt, derivedSnapshot);
  assert.equal(adapter.cacheInfo().derivedMessages, rebuilt.length);
  assert.ok(derivedBefore.length > 0);
});

test('dropDerived leaves old snapshots and tool history intact', installed, () => {
  const session = Session.create('cache-snapshot');
  session.append('user/message', user('m1', 'snapshot'), { surfaceOp: 'append' });
  session.deriveMessages();
  const full = session.snapshotEvents();
  const range = session.snapshotEvents(0, 1);
  const history = session.toolHistory();
  const historyProjection = dataOf(session, 'toolHistoryProjection').value;
  const historySeq = dataOf(session, 'toolHistorySeq').value;
  const adapter = residencyFor(session, Session);
  const log = logOf(session);
  assert.equal(adapter.dropDerived(log, log.length), true);
  assert.strictEqual(session.snapshotEvents(), full);
  assert.strictEqual(full[0], log[0]);
  assert.strictEqual(range[0], log[0]);
  assert.strictEqual(dataOf(session, 'eventsSnapshot').value, full);
  assert.deepEqual(session.toolHistory(), history);
  assert.strictEqual(dataOf(session, 'toolHistoryProjection').value, historyProjection);
  assert.equal(dataOf(session, 'toolHistorySeq').value, historySeq);
  assert.equal(adapter.cacheInfo().derivedMessages, 0);
});

test('projected messages are reported un-reclaimable and survive dropDerived', installed, () => {
  let projectCalls = 0;
  const projection = {
    type: 'plugin:cache-residency/rewrite',
    project(event, context) {
      projectCalls += 1;
      const target = context.nodes.find(seq => seq < event.seq);
      if (target === undefined) return new Map();
      const source = context.messages.get(target) ?? context.events[target - context.baseSeq]?.data;
      if (!source || !Array.isArray(source.content)) return new Map();
      return new Map([[target, Object.freeze({
        ...source,
        content: Object.freeze([Object.freeze({ type: 'text', text: `projected:${event.data.marker}` })]),
      })]]);
    },
  };
  const session = Session.create('cache-projection', undefined, undefined, undefined, [projection]);
  session.append('user/message', user('m1', 'projection'), { surfaceOp: 'append' });
  session.append(projection.type, { marker: 'kept' });
  assert.equal(session.deriveMessages()[0].content[0].text, 'projected:kept');
  assert.equal(projectCalls, 1);
  const adapter = residencyFor(session, Session);
  const log = logOf(session);
  const projected = dataOf(dataOf(session, 'surfaceManager').value, '_state').value.projectedMessages;
  const retained = projected.get(0);
  const first = adapter.cacheInfo();
  assert.equal(first.projectedMessages, 1);
  assert.deepEqual([...first.projectedSeqs], [0]);
  assert.equal(first.projectedExact, true);
  assert.equal(first.projectedReclaimable, false);
  assert.equal(adapter.projectedAt(0), true);
  assert.equal(adapter.projectedAt(1), false);

  assert.equal(adapter.dropDerived(log, log.length), true);
  const second = adapter.cacheInfo();
  assert.equal(second.derivedMessages, 0);
  assert.equal(second.projectedMessages, 1);
  assert.equal(second.projectedReclaimable, false);
  assert.deepEqual([...second.projectedSeqs], [0]);
  assert.strictEqual(projected.get(0), retained);
  const rebuilt = session.deriveMessages();
  assert.strictEqual(rebuilt[0], retained);
  assert.equal(rebuilt[0].content[0].text, 'projected:kept');
  assert.equal(projectCalls, 1);
});

test('dropDerived during a pending projection keeps its semantics', installed, () => {
  let projectCalls = 0;
  const projection = {
    type: 'plugin:cache-residency/pending',
    project(event, context) {
      projectCalls += 1;
      const target = context.nodes.find(seq => seq < event.seq);
      if (target === undefined) return new Map();
      const source = context.messages.get(target) ?? context.events[target - context.baseSeq]?.data;
      if (!source || !Array.isArray(source.content)) return new Map();
      return new Map([[target, Object.freeze({
        ...source,
        content: Object.freeze([Object.freeze({ type: 'text', text: `pending:${event.data.marker}` })]),
      })]]);
    },
  };
  const session = Session.create('cache-pending-projection', undefined, undefined, undefined, [projection]);
  session.append('user/message', user('m1', 'pending'), { surfaceOp: 'append' });
  session.deriveMessages();
  const adapter = residencyFor(session, Session);
  const log = logOf(session);
  session.append(projection.type, { marker: 'one' });
  const info = adapter.cacheInfo();
  assert.equal(info.pending, true);
  assert.equal(info.pendingContent, true);
  assert.equal(info.projectedExact, false);
  assert.equal(info.derivedExact, false);
  assert.equal(adapter.dropDerived(log, log.length), true);
  const after = adapter.cacheInfo();
  assert.equal(after.derivedMessages, 0);
  assert.equal(after.projectedMessages, 0);
  assert.equal(after.projectedExact, false);
  assert.equal(session.deriveMessages()[0].content[0].text, 'pending:one');
  const settled = adapter.cacheInfo();
  assert.equal(settled.projectedMessages, 1);
  assert.equal(settled.projectedExact, true);
  assert.equal(settled.derivedExact, true);
  assert.equal(settled.projectedReclaimable, false);
  assert.equal(projectCalls, 1);
});

test('a batch that only appends leaves the cache exact', installed, () => {
  const session = Session.create('cache-batch');
  session.append('user/message', user('m1', 'one'), { surfaceOp: 'append' });
  session.deriveMessages();
  const adapter = residencyFor(session, Session);
  const log = logOf(session);
  session.append([
    ['user/message', user('m2', 'two'), { surfaceOp: 'append' }],
    ['user/message', user('m3', 'three'), { surfaceOp: 'append' }],
  ]);
  const info = adapter.cacheInfo();
  assert.equal(info.pending, false);
  assert.equal(info.pendingContent, false);
  assert.equal(info.derivedExact, true);
  assert.equal(info.projectedExact, true);
  assert.deepEqual([...info.derivedNodeSeqs], [0]);
  assert.equal(adapter.dropDerived(log, log.length), true);
  assert.deepEqual(session.deriveMessages().map(message => message.id), ['m1', 'm2', 'm3']);
  assert.equal(adapter.cacheInfo().pending, false);
});

test('dropDerived rebuilds across append and compaction-style replacement', installed, () => {
  const session = Session.create('cache-append-compaction');
  session.append('user/message', user('m1', 'one'), { surfaceOp: 'append' });
  session.append('assistant/message', assistant('a1', 'two'), { surfaceOp: 'append' });
  session.deriveMessages();
  const adapter = residencyFor(session, Session);
  const log = logOf(session);
  assert.equal(adapter.dropDerived(log, log.length), true);

  session.append('user/message', user('m3', 'three'), { surfaceOp: 'append' });
  assert.deepEqual(session.deriveMessages().map(message => message.id), ['m1', 'a1', 'm3']);
  assert.equal(adapter.cacheInfo().derivedMessages, 3);

  session.append('user/message', user('summary', 'summary'), {
    surfaceOp: { op: 'replace', startSeq: 0, endSeq: 1 },
    sourceEventSeqs: [0, 1],
  });
  const pending = adapter.cacheInfo();
  assert.equal(pending.pending, true);
  assert.equal(pending.pendingContent, true);
  assert.equal(pending.derivedStale, true);
  assert.equal(pending.derivedExact, false);
  assert.equal(adapter.dropDerived(log, log.length), true);
  assert.deepEqual(session.deriveMessages().map(message => message.id), ['summary', 'm3']);
  const settled = adapter.cacheInfo();
  assert.equal(settled.derivedStale, false);
  assert.equal(settled.surfaceNodes, 2);
  assert.equal(settled.derivedMessages, 2);
  // An external derive refills the cache; the next report reflects it and a second drop clears it.
  session.deriveMessages();
  assert.equal(adapter.cacheInfo().derivedMessages, 2);
  assert.equal(adapter.dropDerived(log, log.length), true);
  assert.equal(adapter.cacheInfo().derivedMessages, 0);
});

test('cache methods fail closed on slot drift and bad arguments', installed, () => {
  const session = Session.create('cache-drift');
  session.append('user/message', user('m1', 'drift'), { surfaceOp: 'append' });
  session.deriveMessages();
  const adapter = residencyFor(session, Session);
  const log = logOf(session);
  assert.equal(adapter.dropDerived([], log.length), false);
  assert.equal(adapter.dropDerived(log, log.length + 1), false);
  assert.equal(adapter.dropDerived(log), true);
  assert.equal(adapter.dropDerived(log, log.length), true);
  session.deriveMessages();
  const descriptor = Object.getOwnPropertyDescriptor(session, 'derived');
  try {
    Object.defineProperty(session, 'derived', { ...descriptor, writable: false });
    assert.equal(adapter.cacheInfo(), null);
    assert.equal(adapter.projectedAt(0), null);
    assert.equal(adapter.dropDerived(log, log.length), false);
  } finally {
    Object.defineProperty(session, 'derived', descriptor);
  }
  assert.equal(adapter.dropDerived(log, log.length), true);
});
