/**
 * Narrow compatibility for `SessionStore.fork` after post-open lazy log substitution.
 *
 * `SessionStore.fork` copies `source.snapshotEvents()`, then passes that array to
 * `this.create(child, { seed })`. A lazy post-open event keeps its internals in non-enumerable
 * `__seq` / `__owner` / `__lazy` keys, so the Session seed validator's lossless-JSON walk
 * (`Reflect.ownKeys` + `propertyIsEnumerable`) rejects it even though the enumerable payload
 * getters are readable.
 *
 * This module wraps only the concrete store instance's `prepare` entry. When `options.eventState`
 * is absent (the Session.create seed path, which `fork` reaches through `create`) and the seed
 * contains a real lazy event, it materializes that event once with `structuredClone` + `freezeDeep`,
 * then delegates to the original method. The borrowed `eventState: detached/shared-frozen` path
 * (`Session.fromRestore`) is left byte-for-byte alone. Fork already copies the whole inherited
 * prefix, so the extra peak is the seed's payloads, not a new full-history cache. Ordinary reads,
 * normal snapshots, and non-seed creates are untouched. No prototype, Session, or runtime code is
 * modified.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { types } from 'node:util';
import { freezeDeep } from './lazy.mjs';

/** One wrapper per store across reloads; a superseded uninstall must not clobber a newer wrapper. */
export const FORK_COMPAT_SLOT = Symbol.for('dsh-session-reaper.fork-compat.v1');

const EVENT_KEYS = new Set([
  'type', 'seq', 'time', 'data', 'surfaceOp', 'sourceEventSeqs', 'ignorable',
  '__seq', '__owner', '__lazy', '__bytes',
]);
const safeObject = value => value !== null
  && (typeof value === 'object' || typeof value === 'function') && !types.isProxy(value);
const safeFunction = value => typeof value === 'function' && !types.isProxy(value);
const ownData = (object, key) => {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor : null;
};

/** Resolve the installed Host package from the same anchor the governor already uses. */
function installedSessionModule() {
  const anchors = [];
  if (process.env.DSH_INSTALL_DIR) anchors.push(path.join(process.env.DSH_INSTALL_DIR, 'package.json'));
  anchors.push(import.meta.url);
  for (const anchor of anchors) {
    try {
      const module = createRequire(anchor)('@deepseek-ai/dsh-session');
      if (module && !types.isProxy(module)) return module;
    } catch { /* try the next anchor; caller fails closed without a verified Host */ }
  }
  return null;
}

/** Whether an event is one of our post-open lazy views, using own descriptors only. */
export function isLazyEvent(event) {
  if (!safeObject(event) || Array.isArray(event)) return false;
  if (Object.getPrototypeOf(event) !== Object.prototype) return false;
  if (!Reflect.ownKeys(event).every(key => typeof key === 'string' && EVENT_KEYS.has(key))) return false;
  const lazy = ownData(event, '__lazy');
  const owner = ownData(event, '__owner');
  const seq = ownData(event, '__seq');
  if (!lazy || lazy.value !== true || lazy.enumerable !== false) return false;
  if (!owner || !safeFunction(owner.value) || owner.enumerable !== false) return false;
  if (!seq || !Number.isSafeInteger(seq.value) || seq.value < 0 || seq.enumerable !== false) return false;
  const bytes = Object.getOwnPropertyDescriptor(event, '__bytes');
  if (bytes && (!Object.hasOwn(bytes, 'value') || typeof bytes.value !== 'number' || bytes.enumerable !== false)) return false;
  return true;
}

/**
 * Convert one real lazy event into a detached, deeply frozen plain event. Non-lazy events, proxy
 * events, and accessor-spoofed `__lazy` objects are returned unchanged.
 * @param event - one seed event.
 * @returns a lossless-JSON-safe event, or the original event.
 */
export function materializeLazyEvent(event) {
  if (!isLazyEvent(event)) return event;
  return freezeDeep(structuredClone(event));
}

/** Whether a seed is a plain data array, with no accessor/symbol entries. */
function isPlainDataArray(value) {
  if (!Array.isArray(value) || types.isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype) return false;
  for (const key of Reflect.ownKeys(value)) {
    if (key === 'length') continue;
    const descriptor = ownData(value, key);
    if (!descriptor) return false;
  }
  return true;
}

/** Whether options is a plain data record; no accessors, symbols, or weird prototypes. */
function isPlainDataRecord(value) {
  if (!safeObject(value) || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !ownData(value, key)) return false;
  }
  return true;
}

/**
 * Materialize only the real lazy entries of a fork seed. Returns the input array itself when no
 * entry changes, or when the seed contains anything this module cannot prove is our event shape.
 * @param seed - candidate seed array.
 * @returns a new array when at least one lazy event was materialized, otherwise `seed`.
 */
export function materializeLazySeed(seed) {
  if (!isPlainDataArray(seed)) return seed;
  const output = [];
  let changed = false;
  for (const event of seed) {
    if (!safeObject(event) || Array.isArray(event)) return seed;
    if (!isLazyEvent(event)) {
      output.push(event);
      continue;
    }
    output.push(materializeLazyEvent(event));
    changed = true;
  }
  return changed ? output : seed;
}

function ownDescriptor(target) {
  if (target === null || (typeof target !== 'object' && typeof target !== 'function') || types.isProxy(target)) return null;
  return Object.getOwnPropertyDescriptors(target);
}

function sameDescriptors(left, right) {
  const leftKeys = Reflect.ownKeys(left);
  const rightKeys = Reflect.ownKeys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (let index = 0; index < leftKeys.length; index += 1) {
    const key = leftKeys[index];
    if (key !== rightKeys[index]) return false;
    const a = left[key];
    const b = right[key];
    if (!a || !b) return false;
    if (a.value !== b.value || a.get !== b.get || a.set !== b.set
      || a.writable !== b.writable || a.enumerable !== b.enumerable || a.configurable !== b.configurable) return false;
  }
  return true;
}

/**
 * Verify the exact installed SessionStore class and the known call routes before installing:
 * - `store` is an instance of the Host-resolved `SessionStore` with its exact prototype;
 * - `Session` is the Host-resolved class and its static `create` is the five-argument seed
 *   constructor;
 * - `fork`/`create`/`prepare` are exact prototype data methods; no own `prepare` override exists
 *   (our own wrapper must be uninstalled first);
 * - behavior probes run `fork` and `create` with `this` bound to throw-only owners, proving the
 *   seed reaches `create`/`prepare`, and verify the real store's own descriptors are unchanged.
 *
 * Proxies anywhere in the verified surface fail closed. The module never touches an unknown store.
 * @param store - candidate `ctx.sessions` store.
 * @param options.Session - installed Session class; must be the Host-resolved class.
 * @returns whether the exact routes this module wraps are present.
 */
export function probeForkCompat(store, { Session } = {}) {
  if (!safeObject(store) || !safeObject(Session)) return false;
  const installed = installedSessionModule();
  if (!installed || installed.Session !== Session) return false;
  const SessionStore = installed.SessionStore;
  if (!safeFunction(SessionStore) || !safeFunction(Session.create)) return false;
  if (Session.create.length !== 5) return false;
  if (store.constructor !== SessionStore || Object.getPrototypeOf(store) !== SessionStore.prototype) return false;

  const prototype = SessionStore.prototype;
  for (const key of ['fork', 'create', 'prepare']) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !safeFunction(descriptor.value)) return false;
    if (!descriptor.writable || descriptor.enumerable || !descriptor.configurable) return false;
  }
  if (!safeFunction(store.fork) || !safeFunction(store.create) || !safeFunction(store.prepare)) return false;
  if (store.fork.length !== 3 || store.create.length !== 2 || store.prepare.length !== 2) return false;
  // Any own method override is an unknown shape. In particular a foreign prepare wrapper must be
  // rejected, never silently delegated to by our wrapper.
  if (store.fork !== prototype.fork || store.create !== prototype.create || store.prepare !== prototype.prepare) return false;
  if (Object.getOwnPropertyDescriptor(store, 'prepare') !== undefined) return false;

  const before = ownDescriptor(store);
  if (!before) return false;

  const probe = new Error('fork-compat probe stop');
  const source = {
    id: '__dsh_fork_compat_probe__',
    header: {},
    snapshotEvents: () => [Object.freeze({
      type: 'user/message', seq: 0, time: 1,
      data: Object.freeze({
        id: 'probe', role: 'user', source: Object.freeze({ kind: 'user' }),
        content: Object.freeze([]),
      }),
      surfaceOp: 'append',
    })],
  };
  const forkOwner = Object.create(store);
  forkOwner.get = id => (String(id) === source.id ? source : undefined);
  forkOwner.create = (...args) => {
    probe.args = args;
    throw probe;
  };
  try {
    prototype.fork.call(forkOwner, source);
    return false;
  } catch (error) {
    if (error !== probe || !Array.isArray(probe.args) || probe.args.length !== 2) return false;
    const [child, options] = probe.args;
    if (child !== undefined || options === null || typeof options !== 'object') return false;
    if (!Array.isArray(options.seed) || options.seed.length !== 2 || options.inheritedEventCount !== 1) return false;
    if (options.meta?.isSeeded !== true) return false;
  }

  const createOwner = Object.create(store);
  const createProbe = new Error('fork-compat create probe stop');
  createOwner.prepare = (...args) => {
    createProbe.args = args;
    throw createProbe;
  };
  try {
    prototype.create.call(createOwner, 'probe', { seed: [] });
    return false;
  } catch (error) {
    if (!(error === createProbe && Array.isArray(createProbe.args)
      && createProbe.args.length === 2 && createProbe.args[0] === 'probe'
      && createProbe.args[1] !== null && typeof createProbe.args[1] === 'object')) return false;
  }

  const after = ownDescriptor(store);
  return !!after && sameDescriptors(before, after);
}

/** Build replacement `prepare` arguments, or null when the original arguments are exact. */
function withMaterializedSeed(args) {
  if (args.length < 2) return null;
  const options = args[1];
  if (!isPlainDataRecord(options)) return null;
  // Only the Session.create seed path. The borrowed restore path must not be hydrated.
  const eventState = Object.getOwnPropertyDescriptor(options, 'eventState');
  if (eventState !== undefined && (!Object.hasOwn(eventState, 'value') || eventState.value !== undefined)) return null;
  const seedDescriptor = Object.getOwnPropertyDescriptor(options, 'seed');
  if (!seedDescriptor || !Object.hasOwn(seedDescriptor, 'value')) return null;
  const seed = materializeLazySeed(seedDescriptor.value);
  if (seed === seedDescriptor.value) return null;

  // Preserve every ordinary option data slot and its descriptor; only the seed descriptor changes.
  const nextOptions = Object.create(Object.getPrototypeOf(options));
  const descriptors = Object.getOwnPropertyDescriptors(options);
  delete descriptors.seed;
  Object.defineProperties(nextOptions, descriptors);
  Object.defineProperty(nextOptions, 'seed', { ...seedDescriptor, value: seed });
  const next = args.slice();
  next[1] = nextOptions;
  return next;
}

/**
 * Install the narrow prepare-seed wrapper on one concrete SessionStore instance.
 *
 * The wrapper always calls the original `prepare` exactly once with the original `this`. When the
 * seed has real lazy events on the non-borrowed path it forwards the same arguments with only
 * `options.seed` replaced. Every option, extra argument, return value, and thrown error is
 * otherwise preserved.
 *
 * The returned callable is the service-owned retire operation: calling it NEVER removes the
 * wrapper, because lazy views may outlive the governor that created them and the store may still
 * be asked to fork them. It only marks this generation retired; the next install replaces the
 * shim in place (old `dispose` first, then one new wrapper, never a stack). Use `.dispose` only
 * for explicit test/teardown cleanup of the store itself.
 *
 * A failed probe returns null and leaves the store untouched; when an earlier compatible wrapper
 * exists, the upgrade probe temporarily lifts it and restores its exact own descriptors on any
 * failure, so a newer Host class that does not pass the probe cannot strand already-lazy views.
 *
 * @param store - `ctx.sessions`, the concrete SessionStore instance.
 * @param options.Session - installed Session class validated by the behavior probe.
 * @returns a callable idempotent retire operation (with `.dispose` for explicit cleanup), or null.
 */
export function installForkCompat(store, { Session } = {}) {
  if (!safeObject(store)) return null;

  // HMR/upgrade transaction. Remove the previous wrapper only long enough to probe the clean
  // instance shape, but keep its exact own descriptors so a failed probe can restore it. A failed
  // upgrade must never strand lazy views that the previous generation could still fork.
  const previous = store[FORK_COMPAT_SLOT];
  let previousPrepare = null;
  let previousSlot = null;
  if (previous !== undefined) {
    const slotDescriptor = Object.getOwnPropertyDescriptor(store, FORK_COMPAT_SLOT);
    const prepareDescriptor = Object.getOwnPropertyDescriptor(store, 'prepare');
    if (!previous || typeof previous !== 'object'
      || typeof previous.dispose !== 'function' || !safeFunction(previous.wrapper)
      || !slotDescriptor || !Object.hasOwn(slotDescriptor, 'value') || slotDescriptor.value !== previous
      || !prepareDescriptor || !Object.hasOwn(prepareDescriptor, 'value')
      || prepareDescriptor.value !== previous.wrapper || !prepareDescriptor.configurable) return null;
    previousSlot = slotDescriptor;
    previousPrepare = prepareDescriptor;
    try {
      delete store[FORK_COMPAT_SLOT];
      delete store.prepare;
    } catch {
      // The only own slots we touch are our own configurable wrapper and symbol; a failure here
      // means the store shape changed under us, so leave it alone rather than half-upgrading.
      try {
        if (Object.hasOwn(store, 'prepare') === false) Object.defineProperty(store, 'prepare', previousPrepare);
        if (Object.hasOwn(store, FORK_COMPAT_SLOT) === false) Object.defineProperty(store, FORK_COMPAT_SLOT, previousSlot);
      } catch { /* best effort to restore the old service-owned wrapper */ }
      return null;
    }
  }

  const restorePrevious = () => {
    if (!previousPrepare || !previousSlot) return;
    try {
      // Never overwrite a wrapper that some other owner installed while the probe was running.
      if (Object.hasOwn(store, 'prepare') || Object.hasOwn(store, FORK_COMPAT_SLOT)) return;
      Object.defineProperty(store, 'prepare', previousPrepare);
      Object.defineProperty(store, FORK_COMPAT_SLOT, previousSlot);
    } catch { /* failed restore is still fail-closed for the new generation */ }
  };

  let probed = false;
  try { probed = probeForkCompat(store, { Session }); } catch { probed = false; }
  if (!probed) {
    restorePrevious();
    return null;
  }

  const originalPrepare = store.prepare;
  if (!safeFunction(originalPrepare)) {
    restorePrevious();
    return null;
  }
  const own = Object.getOwnPropertyDescriptor(store, 'prepare');
  if (own !== undefined) {
    restorePrevious();
    return null; // probe rejects it; keep this independent guard
  }
  const wrapper = function forkCompatPrepare(...args) {
    const next = withMaterializedSeed(args);
    return originalPrepare.apply(this, next ?? args);
  };
  try {
    Object.defineProperty(wrapper, 'name', { value: originalPrepare.name, configurable: true });
    Object.defineProperty(wrapper, 'length', { value: originalPrepare.length, configurable: true });
  } catch { /* function metadata is not part of the SessionStore contract */ }

  try {
    Object.defineProperty(store, 'prepare', {
      value: wrapper,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  } catch {
    restorePrevious();
    return null;
  }

  const restore = () => {
    if (store.prepare !== wrapper) return;
    try { delete store.prepare; } catch { /* a foreign non-configurable wrapper owns the slot now */ }
  };

  let active = true;
  const dispose = () => {
    if (!active) return;
    active = false;
    // An older wrapper that was superseded must never restore over the newer owner.
    if (store[FORK_COMPAT_SLOT] !== slot) return;
    delete store[FORK_COMPAT_SLOT];
    restore();
  };
  const retire = () => {
    // Service-owned: leave the wrapper and slot installed. Lazy views can outlive this governor.
    if (store[FORK_COMPAT_SLOT] === slot) slot.retired = true;
  };
  retire.retire = retire;
  retire.dispose = dispose;
  retire.uninstall = dispose;
  const slot = { dispose, retire, wrapper, retired: false };

  try {
    Object.defineProperty(store, FORK_COMPAT_SLOT, { value: slot, configurable: true });
  } catch {
    restore();
    restorePrevious();
    return null;
  }
  // All closures created in this install share a lexical context. Do not let the successful
  // wrapper's context retain the previous descriptor/slot and form a chain across generations.
  previousPrepare = null;
  previousSlot = null;
  return retire;
}
