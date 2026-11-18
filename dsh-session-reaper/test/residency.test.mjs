import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveLegacySession, residencyFor, RESIDENCY } from '../residency.mjs';

const installDir = process.env.DSH_INSTALL_DIR;
const needsElectron = !process.versions.electron && /\.asar(?:[\\/]|$)/i.test(installDir ?? '');
const Session = needsElectron ? null : resolveLegacySession();
const installed = { skip: !installDir
  ? 'requires an explicit installed DSH runtime'
  : needsElectron ? 'Desktop ASAR requires Electron-as-Node; run npm run test:installed with the Desktop executable and ASAR paths' : false };

class FixtureSession {
  log = [Object.freeze({ seq: 0, data: Object.freeze({ text: 'original' }) })];
  eventsSnapshot = Object.freeze([...this.log]);
}

test('exact installed legacy implementation is fingerprinted', installed, () => {
  assert.equal(typeof Session, 'function');
  assert.equal(Session.prototype[RESIDENCY], undefined);
});

test('an absent installation cannot enable legacy replacement', () => {
  assert.equal(resolveLegacySession(''), null);
  assert.equal(resolveLegacySession('X:/does-not-exist'), null);
});

test('a matching version with different implementation bytes is rejected before loading', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reaper-residency-pin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const moduleDir = path.join(root, 'node_modules', '@deepseek-ai', 'dsh-session');
  fs.mkdirSync(moduleDir, { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  fs.writeFileSync(path.join(moduleDir, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh-session', version: '0.2.2-rc.3', main: 'index.cjs',
  }));
  const marker = path.join(root, 'loaded');
  fs.writeFileSync(path.join(moduleDir, 'index.cjs'), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'loaded');`);
  assert.equal(resolveLegacySession(root), null);
  assert.equal(fs.existsSync(marker), false);
});

test('real legacy replacement invalidates only the owned snapshot and preserves append behavior', installed, () => {
  const session = Session.create('residency-test');
  session.append('session/title', { title: 'original', messageSeqs: [], source: { kind: 'user' } });
  const before = session.snapshotEvents();
  const original = before[0];
  const originalValue = structuredClone(original);
  const adapter = residencyFor(session, Session);
  assert.equal(adapter.mode, 'legacy-exact-build');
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
