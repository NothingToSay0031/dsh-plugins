// The retired Store.fork shim must fail closed on the modern installed Store.
// Modern data-owned fork behavior is covered by data-fork-compat-installed.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { lazyEvent } from '../lazy.mjs';
import { installForkCompat, isLazyEvent, materializeLazySeed, probeForkCompat } from '../fork-compat.mjs';
import { Session, SessionStore, installed, context, createSession } from './installed-fixture.mjs';

function fixture() {
  const source = createSession('old-shim-source');
  for (let i = 0; i < 4; i++) source.append('user/message', {
    id: `m${i}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: `fork:${i}` }],
  }, { surfaceOp: 'append' });
  const original = source.eventAt(0);
  return { source, original, view: lazyEvent(original, 0, () => original) };
}

test('the legacy probe rejects the exact modern SessionStore routes without modifying them', installed, () => {
  const store = context().sessions;
  const before = Object.getOwnPropertyDescriptors(store);
  assert.equal(store.create, undefined);
  assert.equal(store.fork, undefined);
  assert.equal(typeof store.prepare, 'function');
  assert.equal(Session.create, undefined, 'fixture never adds retired static methods to the real class');
  assert.equal(probeForkCompat(store, { Session }), false);
  assert.equal(probeForkCompat(store), false);
  assert.equal(installForkCompat(store, { Session }), null);
  assert.deepEqual(Object.getOwnPropertyDescriptors(store), before);
});

test('lazy fork seed materialization is exact, deeply immutable, and leaves source readers alone', installed, () => {
  const { source, original, view } = fixture();
  const snapshot = source.snapshotEvents();
  const seed = [view, source.eventAt(1)];
  const output = materializeLazySeed(seed);
  assert.notStrictEqual(output, seed);
  assert.deepEqual(output[0], original);
  assert.notStrictEqual(output[0], view);
  assert.equal(Object.isFrozen(output[0]), true);
  assert.equal(Object.isFrozen(output[0].data), true);
  assert.equal(output[0].__lazy, undefined);
  assert.strictEqual(output[1], seed[1]);
  assert.strictEqual(source.snapshotEvents(), snapshot);
  assert.strictEqual(source.eventAt(0), original);
  assert.equal(Object.getOwnPropertyDescriptor(source, 'snapshotEvents'), undefined);
});

test('materialization keeps no long-term payload cache and leaves ordinary seeds untouched', installed, () => {
  const { source, view } = fixture();
  const seed = [view];
  const first = materializeLazySeed(seed);
  const second = materializeLazySeed(seed);
  assert.notStrictEqual(first[0], second[0]);
  assert.deepEqual(first, second);
  const ordinary = [source.eventAt(1)];
  assert.strictEqual(materializeLazySeed(ordinary), ordinary);
  assert.equal(isLazyEvent(view), true);
});

test('legacy shim rejects foreign overrides and proxies without clobbering modern prepare', installed, () => {
  const store = context().sessions;
  const original = SessionStore.prototype.prepare;
  const foreign = function(data, options) { return original.call(this, data, options); };
  Object.defineProperty(store, 'prepare', { value: foreign, configurable: true, writable: true });
  const before = Object.getOwnPropertyDescriptor(store, 'prepare');
  assert.equal(installForkCompat(store, { Session }), null);
  assert.deepEqual(Object.getOwnPropertyDescriptor(store, 'prepare'), before);
  assert.equal(probeForkCompat(new Proxy(store, {}), { Session }), false);
  assert.equal(probeForkCompat(store, { Session: new Proxy(Session, {}) }), false);
  assert.equal(installForkCompat(new Proxy(store, {}), { Session }), null);
  assert.equal(installForkCompat(store, { Session: class ForeignSession {} }), null);
});

test('spoofed lazy flags and proxy-backed seeds cannot trigger payload getters', installed, () => {
  const { view } = fixture();
  let reads = 0;
  const spoof = {};
  Object.defineProperty(spoof, '__lazy', { get() { reads++; return true; }, enumerable: false });
  const spoofSeed = [spoof];
  assert.strictEqual(materializeLazySeed(spoofSeed), spoofSeed);
  const proxySeed = new Proxy([view], {});
  assert.strictEqual(materializeLazySeed(proxySeed), proxySeed);
  const proxyEventSeed = [new Proxy(view, {})];
  assert.strictEqual(materializeLazySeed(proxyEventSeed), proxyEventSeed);
  assert.equal(reads, 0);
});
