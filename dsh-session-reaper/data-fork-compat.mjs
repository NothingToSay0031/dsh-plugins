/**
 * The SessionData seed seam introduced in DSH 0.3.
 *
 * A seed validator rejects our non-enumerable reader metadata. Expose only the
 * original enumerable envelope to that validator; its normal per-event snapshot
 * then detaches and freezes the payload exactly once. No whole-seed hydration,
 * validation bypass, prototype patch, or replacement of a data's bound service.
 */
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { types } from 'node:util';
import { isLazyEvent } from './fork-compat.mjs';

export const DATA_FORK_COMPAT_SLOT = Symbol.for('dsh-session-reaper.data-fork-compat.v1');
const ORIGINAL = Symbol.for('cordis.original');
const own = (value, key) => Object.getOwnPropertyDescriptor(value, key);
const valueOf = (value, key) => own(value, key)?.value;

function classes() {
  try {
    const anchor = process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, 'package.json')
      : isAbsolute(process.argv[1] ?? '') ? process.argv[1] : null;
    if (!anchor) return null;
    const require = createRequire(anchor);
    return {
      Base: require('@deepseek-ai/dsh-session-data').SessionDataService,
      Provider: require('@deepseek-ai/dsh-session-data-persisted').PersistedSessionDataService,
    };
  } catch { return null; }
}

function concrete(service) {
  if (!service || typeof service !== 'object') return null;
  const target = types.isProxy(service) ? service[ORIGINAL] : service;
  return target && !types.isProxy(target) ? target : null;
}

/** Recognize the installed provider and the post-lifetime-check creation route. */
export function probeDataForkCompat(service) {
  const target = concrete(service), installed = classes();
  if (!target || !installed || Object.getPrototypeOf(target) !== installed.Provider.prototype
    || !Object.isExtensible(target)) return false;
  const { Base, Provider } = installed;
  const create = valueOf(Base.prototype, 'create');
  const createData = valueOf(Provider.prototype, 'createData');
  const previous = valueOf(target, DATA_FORK_COMPAT_SLOT);
  const override = own(target, 'createData');
  if (typeof create !== 'function' || typeof createData !== 'function'
    || types.isProxy(create) || types.isProxy(createData) || own(target, 'create')
    || Provider.prototype.create !== create || own(Provider.prototype, 'create')
    || target.assertLive !== valueOf(Base.prototype, 'assertLive')
    || override && override.value !== previous?.wrapper) return false;
  const route = Function.prototype.toString.call(create);
  const providerRoute = Function.prototype.toString.call(createData);
  return route.indexOf('this.assertLive(') >= 0
    && route.indexOf('this.assertLive(') < route.indexOf('this.createData(')
    && providerRoute.includes('checkSessionLog(')
    && providerRoute.includes('"snapshot"')
    && providerRoute.includes('persistence.create(');
}

/**
 * Strip reader metadata without retaining another materialized copy of the seed.
 * The temporary envelope closes over only a lazy view, not hydrated payloads.
 */
export function seedForDataValidation(seed) {
  if (!Array.isArray(seed) || types.isProxy(seed) || Object.getPrototypeOf(seed) !== Array.prototype) return seed;
  for (const key of Reflect.ownKeys(seed)) {
    if (key !== 'length' && !Object.hasOwn(own(seed, key), 'value')) return seed;
  }
  let result;
  for (let index = 0; index < seed.length; index++) {
    const event = seed[index];
    if (!isLazyEvent(event)) continue;
    const envelope = {};
    for (const key of Object.keys(event)) {
      const descriptor = own(event, key);
      Object.defineProperty(envelope, key, Object.hasOwn(descriptor, 'value')
        ? { value: descriptor.value, enumerable: true }
        : { get: () => event[key], enumerable: true });
    }
    result ??= seed.slice();
    result[index] = Object.freeze(envelope);
  }
  return result ?? seed;
}

function creationArgs(args, stats) {
  const options = args[1];
  if (!options || typeof options !== 'object' || types.isProxy(options) || Array.isArray(options)) return args;
  const prototype = Object.getPrototypeOf(options);
  if (prototype !== Object.prototype && prototype !== null) return args;
  const descriptor = own(options, 'seed');
  if (!descriptor || !Object.hasOwn(descriptor, 'value')) return args;
  const seed = seedForDataValidation(descriptor.value);
  if (seed === descriptor.value) return args;
  const descriptors = Object.getOwnPropertyDescriptors(options);
  descriptors.seed = { ...descriptor, value: seed };
  const nextOptions = Object.create(prototype, descriptors);
  const next = args.slice();
  next[1] = nextOptions;
  stats.seeds += 1;
  return next;
}

/**
 * Install on one concrete provider. Retirement preserves fork for already-lazy
 * Sessions; only explicit service teardown/tests call .dispose(). HMR replaces
 * the wrapper instead of stacking it. The base create still checks service
 * lifetime before this hook can read even one payload getter.
 */
export function installDataForkCompat(service, { seedHandler = null } = {}) {
  if (!probeDataForkCompat(service)) return null;
  const target = concrete(service);
  const original = valueOf(Object.getPrototypeOf(target), 'createData');
  const previous = valueOf(target, DATA_FORK_COMPAT_SLOT);
  previous?.dispose();
  const stats = { seeds: 0 };
  const wrapper = function (...args) {
    const next = input => Reflect.apply(original, this, creationArgs(input, stats));
    return seedHandler ? seedHandler.run(this, args, next) : next(args);
  };
  const record = { wrapper, stats, retired: false, dispose };
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    seedHandler?.retire();
    if (valueOf(target, DATA_FORK_COMPAT_SLOT) !== record) return;
    if (valueOf(target, 'createData') === wrapper) delete target.createData;
    delete target[DATA_FORK_COMPAT_SLOT];
  }
  const retire = () => { record.retired = true; seedHandler?.retire(); seedHandler = null; };
  retire.retire = retire;
  retire.dispose = dispose;
  retire.stats = stats;
  Object.defineProperty(target, 'createData', { value: wrapper, writable: true, configurable: true });
  Object.defineProperty(target, DATA_FORK_COMPAT_SLOT, { value: record, configurable: true });
  return retire;
}
