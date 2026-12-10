import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveLegacySession, residencyFor, verifyDerivedCacheSession, verifyLegacySession, RESIDENCY } from '../residency.mjs';

const installDir = process.env.DSH_INSTALL_DIR;
const needsElectron = !process.versions.electron && /\.asar(?:[\\/]|$)/i.test(installDir ?? '');
const Session = needsElectron ? null : resolveLegacySession();
const installed = { skip: !installDir
  ? 'requires an explicit installed DSH runtime'
  : needsElectron ? 'Desktop ASAR requires Electron-as-Node; run npm run test:installed with the Desktop executable and ASAR paths' : false };

class FixtureSession {
  log = [Object.freeze({ seq: 0, data: Object.freeze({ text: 'original' }) })];
  eventsSnapshot = Object.freeze([...this.log]);
  static create() { const session = new this(); session.log = []; session.eventsSnapshot = undefined; return session; }
  get seq() { return this.log.length; }
  get surface() { return { nodes: this.log.map(event => event.seq) }; }
  eventAt(seq) { return this.log[seq]; }
  snapshotEvents(from = 0, to = this.seq) {
    if (from === 0 && to === this.seq) return this.eventsSnapshot ??= Object.freeze([...this.log]);
    return Object.freeze(this.log.slice(from, to));
  }
  ownEvents() { return this.snapshotEvents(); }
  deriveMessages() { return this.log.filter(event => event.type === 'user/message').map(event => event.data); }
  toolHistory() { return {}; }
  append(type, value, opts) {
    this.log.push(Object.freeze({ type, seq: this.seq, data: Object.freeze(value), ...opts }));
    this.eventsSnapshot = undefined;
  }
}

test('installed legacy implementation passes the detached capability probe', installed, () => {
  assert.equal(typeof Session, 'function');
  assert.equal(Session.prototype[RESIDENCY], undefined);
});

test('Host entry resolves the verified implementation without tool-only environment variables', installed, () => {
  const previousAnchor = process.env.DSH_INSTALL_DIR;
  const previousEntry = process.argv[1];
  try {
    delete process.env.DSH_INSTALL_DIR;
    process.argv[1] = path.join(installDir, 'lib', 'host.js');
    assert.strictEqual(resolveLegacySession(), Session);
    const session = Session.create('host-entry-residency-test');
    assert.equal(residencyFor(session, resolveLegacySession()).mode, 'legacy-verified-capability');
    process.argv[1] = 'X:/does-not-exist/host.js';
    assert.equal(resolveLegacySession(), null);
    delete process.argv[1];
    assert.equal(resolveLegacySession(), null);
    process.argv[1] = './relative-host.js';
    assert.equal(resolveLegacySession(), null);
  } finally {
    if (previousAnchor === undefined) delete process.env.DSH_INSTALL_DIR;
    else process.env.DSH_INSTALL_DIR = previousAnchor;
    process.argv[1] = previousEntry;
  }
});

test('an absent installation cannot enable legacy replacement', () => {
  assert.equal(resolveLegacySession(''), null);
  assert.equal(resolveLegacySession('X:/does-not-exist'), null);
});

test('an incompatible exported Session is rejected regardless of package version', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reaper-residency-pin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const moduleDir = path.join(root, 'node_modules', '@deepseek-ai', 'dsh-session');
  fs.mkdirSync(moduleDir, { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  fs.writeFileSync(path.join(moduleDir, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh-session', version: '0.2.2-rc.3', main: 'index.cjs',
  }));
  const marker = path.join(root, 'loaded');
  fs.writeFileSync(path.join(moduleDir, 'index.cjs'), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'loaded'); exports.Session = class IncompatibleSession {};`);
  assert.equal(resolveLegacySession(root), null);
  // Behavioral verification must load the trusted Host's package, but never enables an unsupported class.
  assert.equal(fs.existsSync(marker), true);
  // The Host-entry fallback must apply the same behavior gate.
  const previousAnchor = process.env.DSH_INSTALL_DIR;
  const previousEntry = process.argv[1];
  try {
    delete process.env.DSH_INSTALL_DIR;
    process.argv[1] = path.join(root, 'lib', 'host.js');
    assert.equal(resolveLegacySession(), null);
    assert.equal(fs.existsSync(marker), true);
  } finally {
    if (previousAnchor === undefined) delete process.env.DSH_INSTALL_DIR;
    else process.env.DSH_INSTALL_DIR = previousAnchor;
    process.argv[1] = previousEntry;
  }
});

test('compatible packages of different versions are admitted by behavior, not release number', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reaper-residency-versions-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const version of ['0.2.2-rc.3', '99.7.0']) {
    const anchor = path.join(root, version);
    const dir = path.join(anchor, 'node_modules', '@deepseek-ai', 'dsh-session');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(anchor, 'package.json'), '{}');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-session', version, main: 'index.cjs' }));
    fs.writeFileSync(path.join(dir, 'index.cjs'), `exports.Session = ${FixtureSession.toString()};`);
    const Resolved = resolveLegacySession(anchor);
    assert.equal(typeof Resolved, 'function');
    assert.equal(residencyFor(Resolved.create(), Resolved).mode, 'legacy-verified-capability');
  }
});

test('behavior probe is cached and rejects stale read and snapshot implementations', () => {
  let creates = 0;
  class Counted extends FixtureSession { static create() { creates += 1; return super.create(); } }
  assert.equal(verifyLegacySession(Counted), true);
  assert.equal(verifyLegacySession(Counted), true);
  assert.equal(creates, 1);
  class StaleRead extends FixtureSession {
    eventAt(seq) { return (this.stale ??= [...this.log])[seq]; }
  }
  class StaleSnapshot extends FixtureSession {
    snapshotEvents(from = 0, to = this.seq) {
      const stale = this.stale ??= Object.freeze([...this.log]);
      return from === 0 && to === this.seq ? stale : Object.freeze(stale.slice(from, to));
    }
  }
  assert.equal(verifyLegacySession(StaleRead), false);
  assert.equal(verifyLegacySession(StaleSnapshot), false);
});

test('probe rejects a projection that loses messages after replacement', () => {
  class BrokenProjection extends FixtureSession {
    deriveMessages() {
      if (Object.getOwnPropertyDescriptor(this.log[0], 'data').get) return [];
      return super.deriveMessages();
    }
  }
  assert.equal(verifyLegacySession(BrokenProjection), false);
});

test('probe rejects append implementations that retain a stale full snapshot', () => {
  class BrokenAppend extends FixtureSession {
    append(...args) {
      const snapshot = this.eventsSnapshot;
      super.append(...args);
      this.eventsSnapshot = snapshot;
    }
  }
  assert.equal(verifyLegacySession(BrokenAppend), false);
});

test('cache APIs stay absent when only the legacy replace seam is verified', () => {
  assert.equal(verifyDerivedCacheSession(FixtureSession), false);
  const adapter = residencyFor(new FixtureSession(), FixtureSession);
  assert.equal(adapter.mode, 'legacy-verified-capability');
  assert.equal(adapter.cacheInfo, undefined);
  assert.equal(adapter.projectedAt, undefined);
  assert.equal(adapter.dropDerived, undefined);
  assert.equal(adapter.archiveBoundary, undefined, 'replacement alone cannot authorize active archival');
});

test('derived cache adapter reports counts and drops only the rebuilable cache', installed, () => {
  assert.equal(verifyDerivedCacheSession(Session), true);
  assert.equal(Session.prototype.cacheInfo, undefined);
  const session = Session.create('cache-api-test');
  session.append('user/message', {
    id: 'api-one', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'api' }],
  }, { surfaceOp: 'append' });
  const derived = session.deriveMessages();
  const adapter = residencyFor(session, Session);
  const log = Object.getOwnPropertyDescriptor(session, 'log').value;
  const info = adapter.cacheInfo();
  assert.equal(info.derivedMessages, derived.length);
  assert.equal(info.derivedNodes, 1);
  assert.equal(info.surfaceNodes, 1);
  assert.equal(info.projectedMessages, 0);
  assert.equal(info.projectedReclaimable, false);
  assert.equal(info.droppable, true);
  assert.deepEqual([...info.derivedNodeSeqs], [0]);
  assert.deepEqual([...info.projectedSeqs], []);
  assert.equal(adapter.projectedAt(0), false);
  const before = Object.getOwnPropertyDescriptor(session, 'derived').value;
  assert.equal(adapter.dropDerived([], log.length), false);
  assert.equal(adapter.dropDerived(log, log.length + 1), false);
  assert.strictEqual(Object.getOwnPropertyDescriptor(session, 'derived').value, before);
  assert.equal(adapter.dropDerived(log, log.length), true);
  const after = Object.getOwnPropertyDescriptor(session, 'derived').value;
  assert.notStrictEqual(after, before);
  assert.equal(after.length, 0);
  assert.equal(Object.getOwnPropertyDescriptor(session, 'derivedNodes').value, 0);
  assert.equal(adapter.cacheInfo().derivedMessages, 0);
  assert.equal(session.deriveMessages().length, derived.length);
  assert.equal(Session.prototype[RESIDENCY], undefined);
});

test('active archive boundary fails closed on unknown caches and pending content changes', installed, () => {
  const session = Session.create('active-boundary-test');
  const message = id => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: id }] });
  for (let index = 0; index < 4; index++) session.append('user/message', message(`old-${index}`), { surfaceOp: 'append' });
  session.append('user/message', message('summary'), {
    surfaceOp: { op: 'replace', startSeq: 0, endSeq: 3 }, sourceEventSeqs: [0, 1, 2, 3],
  });
  session.deriveMessages();
  const cap = residencyFor(session, Session), log = session.log;
  assert.equal(cap.archiveBoundary(log, 1).from, 4);
  const derived = session.derivedGeneration;
  session.derivedGeneration++;
  assert.equal(cap.archiveBoundary(log, 1), null);
  session.derivedGeneration = derived;
  const nodes = session.surfaceManager._state.nodes;
  session.surfaceManager._state.nodes = [];
  assert.equal(cap.archiveBoundary(log, 1), null);
  session.surfaceManager._state.nodes = nodes;
  session.append('user/message', message('replacement'), {
    surfaceOp: { op: 'replace', startSeq: 4, endSeq: 4 }, sourceEventSeqs: [4],
  });
  assert.equal(cap.archiveBoundary(log, 1), null, 'pending replacement is not mistaken for append');
  session.deriveMessages();
  assert.equal(cap.archiveBoundary(log, 1).from, 5);
  assert.equal(cap.archiveBoundary([], 1), null);
});

test('real legacy replacement invalidates only the owned snapshot and preserves append behavior', installed, () => {
  const session = Session.create('residency-test');
  session.append('session/title', { title: 'original', messageSeqs: [], source: { kind: 'user' } });
  const before = session.snapshotEvents();
  const original = before[0];
  const originalValue = structuredClone(original);
  const adapter = residencyFor(session, Session);
  assert.equal(adapter.mode, 'legacy-verified-capability');
  const replacement = Object.freeze({ ...original });
  assert.equal(adapter.replace(0, original, replacement), true);
  const after = session.snapshotEvents();
  assert.notStrictEqual(before, after);
  assert.strictEqual(before[0], original);
  assert.deepEqual(before[0], originalValue);
  assert.strictEqual(after[0], replacement);
  assert.ok(Object.isFrozen(before));
  assert.ok(Object.isFrozen(after));
  assert.equal(adapter.replace(0, original, replacement), false);
  assert.strictEqual(session.snapshotEvents(), after);
  assert.throws(() => adapter.replace(0, replacement, { ...replacement }), /immutable/);
  assert.throws(() => adapter.replace(0, replacement, Object.freeze({ ...replacement, seq: 10 })), /sequence/);
  assert.strictEqual(session.snapshotEvents(), after);
  session.append('session/title', { title: 'next', messageSeqs: [], source: { kind: 'user' } });
  assert.equal(session.snapshotEvents().length, after.length + 1);
  assert.equal(before.length, after.length);
  assert.equal(Session.prototype[RESIDENCY], undefined);
});

test('unknown implementations are left untouched and the native capability has priority', () => {
  assert.equal(residencyFor({ log: [], eventsSnapshot: undefined }), null);
  const native = { [RESIDENCY](...args) { assert.strictEqual(this, native); return args; } };
  assert.equal(residencyFor(native).mode, 'native');
  assert.deepEqual(residencyFor(native).replace(1, 2, 3), [1, 2, 3]);
  const incompatible = new FixtureSession();
  incompatible[RESIDENCY] = false;
  assert.equal(residencyFor(incompatible, FixtureSession), null);
});

test('lookalike and subclass prototypes cannot enable legacy replacement', () => {
  class OtherSession {
    log = [];
    eventsSnapshot = undefined;
  }
  class DerivedSession extends FixtureSession {}
  assert.equal(residencyFor(new OtherSession(), FixtureSession), null);
  assert.equal(residencyFor(new DerivedSession(), FixtureSession), null);
  // Matching names and storage fields are not authority to mutate a foreign Session.
  assert.equal(residencyFor({ constructor: FixtureSession, log: [], eventsSnapshot: undefined }, FixtureSession), null);
});

test('accessor and proxy-backed session storage cannot enable legacy replacement', () => {
  const fake = Object.create(FixtureSession.prototype);
  Object.defineProperty(fake, 'log', { get() { throw Error('must not call'); } });
  assert.equal(residencyFor(fake, FixtureSession), null);
  const session = new FixtureSession();
  Object.defineProperty(session, 'eventsSnapshot', { writable: false });
  assert.equal(residencyFor(session, FixtureSession), null);
  const proxy = new Proxy(new FixtureSession(), { get() { throw Error('must not call'); } });
  assert.equal(residencyFor(proxy, FixtureSession), null);
  const proxiedLog = new FixtureSession();
  proxiedLog.log = new Proxy(proxiedLog.log, {});
  assert.equal(residencyFor(proxiedLog, FixtureSession), null);
});

test('changed or frozen log slots cannot partially commit or clear snapshots', () => {
  for (const change of [
    session => { Object.freeze(session.log); },
    session => { session.log = [...session.log]; },
    session => { Object.defineProperty(session, 'eventsSnapshot', { writable: false }); },
    session => { session.log[0] = Object.freeze({ seq: 0 }); },
  ]) {
    const session = new FixtureSession();
    const before = session.eventsSnapshot;
    const adapter = residencyFor(session, FixtureSession);
    change(session);
    assert.equal(adapter.replace(0, before[0], Object.freeze({ ...before[0] })), false);
    assert.strictEqual(session.eventsSnapshot, before);
  }
});

test('replacement inspection cannot execute a proxy trap during commit', () => {
  const session = new FixtureSession();
  const before = session.eventsSnapshot;
  const replacement = new Proxy(Object.freeze({ ...before[0] }), {
    getOwnPropertyDescriptor() {
      Object.defineProperty(session, 'eventsSnapshot', { writable: false });
      throw Error('must not call');
    },
  });
  assert.throws(() => residencyFor(session, FixtureSession).replace(0, before[0], replacement), /immutable/);
  assert.strictEqual(session.log[0], before[0]);
  assert.strictEqual(session.eventsSnapshot, before);
  assert.equal(Object.getOwnPropertyDescriptor(session, 'eventsSnapshot').writable, true);
});
