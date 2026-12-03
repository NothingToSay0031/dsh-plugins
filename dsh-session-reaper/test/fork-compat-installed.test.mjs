// Installed-runtime proof for the narrow SessionStore.fork seed compatibility wrapper.
// A post-open lazy view must survive a real store.fork without changing ordinary snapshots.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { lazyEvent } from '../lazy.mjs';
import {
  installForkCompat,
  isLazyEvent,
  materializeLazySeed,
  probeForkCompat,
} from '../fork-compat.mjs';
import { resolveLegacySession } from '../residency.mjs';

const installDir = process.env.DSH_INSTALL_DIR;
const needsElectron = !process.versions.electron && /\.asar(?:[\\/]|$)/i.test(installDir ?? '');
const Session = needsElectron ? null : resolveLegacySession();
const installedModule = !installDir || needsElectron ? null : createRequire(path.join(installDir, 'package.json'))('@deepseek-ai/dsh-session');
const SessionStore = installedModule?.SessionStore ?? null;
const installed = { skip: !installDir
  ? 'requires an explicit installed DSH runtime'
  : needsElectron ? 'Desktop ASAR requires Electron-as-Node; run npm run test:installed with the Desktop executable and ASAR paths' : false };

function fakeStoreContext() {
  const ctx = {
    reflect: { provide() {} },
    inject() {},
    events: { dispatch() { return []; } },
    logger: { warn() {}, error() {} },
    effect(factory) {
      const result = factory();
      if (result && typeof result.next === 'function') {
        let step = result.next();
        while (!step.done) step = result.next(step.value);
      }
      return () => {};
    },
  };
  const store = new SessionStore(ctx);
  ctx.sessions = store;
  return { ctx, store };
}

function fixture() {
  const { store } = fakeStoreContext();
  const source = store.create('src');
  for (let index = 0; index < 4; index += 1) {
    source.append('user/message', {
      id: `src-m${index}`,
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: `fork:${index}:` + 'z'.repeat(256) }],
    }, { surfaceOp: 'append' });
  }
  const baseline = source.deriveMessages();
  const original = source.log[0];
  const view = lazyEvent(original, 0, () => original);
  source.log[0] = view;
  return { store, source, original, view, baseline };
}

test('the probe recognizes the exact installed SessionStore routes', installed, async () => {
  assert.equal(typeof SessionStore, 'function');
  const { store } = fakeStoreContext();
  assert.equal(probeForkCompat(store, { Session }), true);
  assert.equal(probeForkCompat(store), false); // Session.create is part of the probe
  assert.equal(probeForkCompat({ fork() {}, create() {} }, { Session }), false);
  assert.equal(probeForkCompat({ fork(source, boundary, child) {}, create(id, options) {} }, { Session }), false);
  assert.equal(probeForkCompat(null, { Session }), false);
  const unknown = { fork(source, boundary, child) {}, create(id, options) {} };
  assert.equal(installForkCompat(unknown, { Session }), null);
  assert.equal(Object.getOwnPropertyDescriptor(unknown, 'prepare'), undefined);
});

test('a real store.fork after lazy replacement is exact once the instance wrapper is installed', installed, async () => {
  const { store, source, original, view, baseline } = fixture();
  assert.equal(source.snapshotEvents()[0], view);
  assert.throws(() => store.fork(source), /losslessly JSON-serializable/);

  const handle = installForkCompat(store, { Session });
  try {
    assert.equal(typeof handle, 'function');
    assert.equal(typeof handle.retire, 'function');
    assert.equal(typeof handle.dispose, 'function');
    assert.equal(store.fork.length, 3);
    const child = store.fork(source);
    assert.deepEqual(child.deriveMessages(), baseline);
    assert.deepEqual(source.deriveMessages(), baseline);
    const borrowed = store.prepare('borrowed', {
      seed: [view], eventState: 'detached', inheritedEventCount: 0,
      meta: { version: 4, id: 'borrowed', createdAt: 1, isSeeded: false, delegationDepth: 0 },
    });
    assert.equal(borrowed.log[0], view); // borrowed eventState path is not materialized
    // Only the fork seed was materialized; the source snapshot and lazy log stay untouched.
    assert.equal(source.snapshotEvents()[0], view);
    assert.equal(Object.getOwnPropertyDescriptor(source, 'snapshotEvents'), undefined);

    const seed = [view, source.log[1]];
    const materialized = materializeLazySeed(seed);
    assert.notEqual(materialized, seed);
    assert.notEqual(materialized[0], view);
    assert.equal(materialized[1], source.log[1]);
    assert.equal(Object.isFrozen(materialized[0]), true);
    assert.equal(materialized[0].__lazy, undefined);
    assert.deepEqual(materialized[0], original);
    const again = materializeLazySeed(seed);
    assert.notEqual(again[0], materialized[0]); // no long-term payload cache
    const plainSeed = [source.log[1]];
    assert.equal(materializeLazySeed(plainSeed), plainSeed);

    // Service-owned retire: the wrapper stays installed after the governor is gone.
    handle.retire();
    assert.equal(typeof Object.getOwnPropertyDescriptor(store, 'prepare')?.value, 'function');
    const retiredChild = store.fork(source);
    assert.deepEqual(retiredChild.deriveMessages(), baseline);
  } finally {
    handle.dispose();
  }
  assert.equal(Object.getOwnPropertyDescriptor(store, 'prepare'), undefined);
  assert.throws(() => store.fork(source), /losslessly JSON-serializable/);
});

test('superseded uninstall never clobbers the next owner and cleanup restores prepare', installed, async () => {
  const { store, source, view } = fixture();
  assert.equal(source.snapshotEvents()[0], view);
  const first = installForkCompat(store, { Session });
  assert.equal(typeof first, 'function');
  const second = installForkCompat(store, { Session });
  assert.equal(typeof second, 'function');
  try {
    first(); // superseded retire: must be a no-op
    const child = store.fork(source);
    assert.equal(child.id.length > 0, true);
    assert.equal(Object.getOwnPropertyDescriptor(store, 'prepare')?.configurable, true);
    second.retire();
    assert.equal(typeof Object.getOwnPropertyDescriptor(store, 'prepare')?.value, 'function');
    assert.equal(store.fork(source).deriveMessages().length, 4);
  } finally {
    second.dispose();
  }
  assert.equal(Object.getOwnPropertyDescriptor(store, 'prepare'), undefined);
  assert.throws(() => store.fork(source), /losslessly JSON-serializable/);
});

test('a failed upgrade restores the previous compatible wrapper', installed, async () => {
  const { store, source, baseline } = fixture();
  const first = installForkCompat(store, { Session });
  assert.equal(typeof first, 'function');
  assert.equal(installForkCompat(store, { Session: class ForeignSession {} }), null);
  // The old service-owned wrapper must still materialize the lazy event for a real fork.
  assert.equal(typeof Object.getOwnPropertyDescriptor(store, 'prepare')?.value, 'function');
  const child = store.fork(source);
  assert.deepEqual(child.deriveMessages(), baseline);
  first.retire();
  assert.deepEqual(store.fork(source).deriveMessages(), baseline);
  first.dispose();
  assert.equal(Object.getOwnPropertyDescriptor(store, 'prepare'), undefined);
});

test('own method overrides are rejected untouched and real probes are read-only', installed, async () => {
  const { store, source, view } = fixture();
  assert.equal(isLazyEvent(view), true);
  const beforeKeys = Reflect.ownKeys(store);
  assert.equal(probeForkCompat(store, { Session }), true);
  assert.deepEqual(Reflect.ownKeys(store), beforeKeys);
  assert.equal(probeForkCompat(new Proxy(store, {}), { Session }), false);
  assert.equal(probeForkCompat(store, { Session: new Proxy(Session, {}) }), false);
  assert.equal(installForkCompat(new Proxy(store, {}), { Session }), null);

  const prototypePrepare = SessionStore.prototype.prepare;
  const foreign = function foreignPrepare(id, options) {
    return prototypePrepare.call(this, id, options);
  };
  Object.defineProperty(store, 'prepare', {
    value: foreign, writable: true, configurable: true, enumerable: false,
  });
  assert.equal(installForkCompat(store, { Session }), null);
  const untouched = Object.getOwnPropertyDescriptor(store, 'prepare');
  assert.equal(untouched.value, foreign);
  assert.equal(untouched.writable, true);
  assert.equal(untouched.configurable, true);
  assert.equal(untouched.enumerable, false);
  delete store.prepare;

  let triggered = 0;
  const spoof = {};
  Object.defineProperty(spoof, '__lazy', {
    get() { triggered += 1; return true; }, enumerable: false, configurable: true,
  });
  const spoofSeed = [spoof];
  assert.equal(materializeLazySeed(spoofSeed), spoofSeed);
  assert.equal(triggered, 0);
  const proxySeed = new Proxy([view], {});
  assert.equal(materializeLazySeed(proxySeed), proxySeed);
  const proxyEventSeed = [new Proxy(view, {})];
  assert.equal(materializeLazySeed(proxyEventSeed), proxyEventSeed);
});
