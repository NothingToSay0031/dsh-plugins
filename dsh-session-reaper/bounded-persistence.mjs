/**
 * Bound the JSONL backend's encoding working set without changing its transactions.
 *
 * Node 24 FileHandle.writeFile accepts AsyncIterable. The installed JSONL backend
 * passes both encoder results straight to it, inside its existing temp/fsync/publish
 * and append/rollback transactions. Yielding bounded frames here keeps a fork's
 * entire first batch atomic; splitting create/append would publish an invalid cut.
 * No create, handle, ownership, cancellation, durability, or replay code is replaced.
 */
import { createRequire } from 'node:module';
import { statSync } from 'node:fs';
import path from 'node:path';
import { types } from 'node:util';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { borrowEnvelope, ownsLazyEvent } from './lazy.mjs';

export const BOUNDED_PERSISTENCE_SLOT = Symbol.for('dsh-session-reaper.bounded-persistence.v1');
export const DEFAULT_ENCODING_BATCH_BYTES = 1024 * 1024;
const ORIGINAL = Symbol.for('cordis.original');
const ENCODERS = ['encodeMaterialization', 'encodeEventBatch'];
const ownValue = (object, key) => Object.getOwnPropertyDescriptor(object, key)?.value;
const nativeMap = value => value && !types.isProxy(value)
  && Object.getPrototypeOf(value) === Map.prototype && types.isMap(value);
const plainObject = value => value && typeof value === 'object' && !types.isProxy(value)
  && Object.getPrototypeOf(value) === Object.prototype;

function installedBackend() {
  const anchors = [];
  if (process.env.DSH_INSTALL_DIR && path.isAbsolute(process.env.DSH_INSTALL_DIR)) {
    anchors.push(path.join(process.env.DSH_INSTALL_DIR, 'package.json'));
  }
  if (process.argv[1] && path.isAbsolute(process.argv[1])) anchors.push(process.argv[1]);
  anchors.push(import.meta.url);
  for (const anchor of anchors) {
    try { return createRequire(anchor)('@deepseek-ai/dsh-session-persistence-jsonl').JsonlSessionPersistence; }
    catch { /* Resolve only from the running Host or this plugin's dependencies. */ }
  }
  return null;
}

function concrete(service) {
  // cordis.original is the installed Cordis service proxy's explicit unwrap seam.
  const target = types.isProxy(service) ? service[ORIGINAL] : service;
  return target && !types.isProxy(target) ? target : null;
}

/** Verify the exact installed backend and the iterable-to-transaction call routes. */
export function probeBoundedPersistence(service) {
  if (!service || typeof service !== 'object') return false;
  const target = concrete(service);
  const Backend = installedBackend();
  if (!target || !Backend || Object.getPrototypeOf(target) !== Backend.prototype) return false;
  if (!Object.isExtensible(target) || !['none', 'zstd'].includes(ownValue(target, 'compression'))) return false;
  const format = ownValue(target, 'generationFormat');
  if (!format || types.isProxy(format) || typeof ownValue(format, 'encodeEvent') !== 'function') return false;
  if (!nativeMap(ownValue(target, 'coldLogMemo'))) return false;
  const routes = {
    materialize: ['this.encodeMaterialization(', 'this.materializeWin32(', 'this.materializePosix('],
    materializeWin32: ['this.writeSyncedTempFile(', 'publishNewFileWin32('],
    materializePosix: ['this.writeSyncedTempFile(', 'await link('],
    writeSyncedTempFile: ['handle.writeFile(content)', 'handle.sync()'],
    appendLines: ['this.encodeEventBatch(', 'handle.writeFile(content)', 'this.rollbackAppend('],
    encodeMaterialization: ['eventLines(events)', 'compressZstdFrame('],
    encodeEventBatch: ['eventLines(events)', 'compressZstdFrame('],
  };
  const previous = ownValue(target, BOUNDED_PERSISTENCE_SLOT);
  for (const [name, fragments] of Object.entries(routes)) {
    const original = ownValue(Backend.prototype, name);
    if (typeof original !== 'function' || types.isProxy(original)) return false;
    if (!fragments.every(fragment => Function.prototype.toString.call(original).includes(fragment))) return false;
    const override = Object.getOwnPropertyDescriptor(target, name);
    if (override && !(ENCODERS.includes(name) && previous?.wrappers?.[name] === override.value)) return false;
  }
  return true;
}

/**
 * Install on ctx.sessionPersistence (Cordis proxy accepted). Returns an idempotent
 * disposer, or null for an unsupported backend. The disposer exposes `.stats`
 * and `.releaseMemo(id)` / `.releaseResidency(id)` to evict parsed handoff owners.
 *
 * maxBatchBytes bounds normal plaintext batches, before compression. A single
 * indivisible JSON event larger than the cap is encoded alone, losslessly; stats
 * report that explicit exception. No whole-log string or compressed concat exists.
 */
export function installBoundedPersistence(service, { maxBatchBytes = DEFAULT_ENCODING_BATCH_BYTES,
  sliceBudgetMs = 8, eventsPerSlice = 128 } = {}) {
  if (!Number.isSafeInteger(maxBatchBytes) || maxBatchBytes < 1024) {
    throw new TypeError('maxBatchBytes must be a safe integer of at least 1024');
  }
  if (!probeBoundedPersistence(service)) return null;
  const target = concrete(service);
  const proto = Object.getPrototypeOf(target);
  const materialization = ownValue(proto, 'encodeMaterialization');
  const eventBatch = ownValue(proto, 'encodeEventBatch');
  const encodeEvent = target.generationFormat.encodeEvent;
  const stats = { batches: 0, maxBatchBytes: 0, oversizedEvents: 0 };

  async function* batches(events) {
    let batch = [], start = performance.now(), n = 0;
    let bytes = 0;
    for (let index = 0; index < events.length; index += 1) {
      // Borrow the payload once for sizing and the native encoder. Otherwise a
      // frame larger than the hydration LRU reads the whole batch twice.
      const source = events[index];
      const event = ownsLazyEvent(source) ? borrowEnvelope(source) : source;
      // Use the backend's own current-format codec, not an approximation of JSON size.
      const size = Buffer.byteLength(JSON.stringify(encodeEvent(event)), 'utf8') + 1;
      if (batch.length && bytes + size > maxBatchBytes) {
        stats.batches += 1;
        stats.maxBatchBytes = Math.max(stats.maxBatchBytes, bytes);
        yield await eventBatch.call(target, batch);
        batch = []; start = performance.now(); n = 0;
        bytes = 0;
      }
      batch.push(event);
      if (size > maxBatchBytes) stats.oversizedEvents += 1;
      bytes += size;
      if (++n >= eventsPerSlice || performance.now() - start >= sliceBudgetMs) {
        await yieldTurn(); start = performance.now(); n = 0;
      }
    }
    if (batch.length) {
      stats.batches += 1;
      stats.maxBatchBytes = Math.max(stats.maxBatchBytes, bytes);
      yield await eventBatch.call(target, batch);
    }
  }

  const wrappers = {
    async encodeMaterialization(meta, inheritedEventCount, events) {
      // Preserve the original header codec and its independent compressed frame.
      const header = await materialization.call(target, meta, inheritedEventCount, []);
      return (async function* () { yield header; yield* batches(events); })();
    },
    async encodeEventBatch(events) { return batches(events); },
  };
  const previous = ownValue(target, BOUNDED_PERSISTENCE_SLOT);
  previous?.dispose();
  let disposed = false;
  const record = { wrappers, dispose, stats, releaseMemo, releaseResidency };
  function releaseMemo(id) {
    if (disposed || ownValue(target, BOUNDED_PERSISTENCE_SLOT) !== record || typeof id !== 'string') return false;
    const memo = ownValue(target, 'coldLogMemo');
    if (!nativeMap(memo)) return false;
    // No event array is inspected or retained. Never touch a handle's primed state.
    return Map.prototype.delete.call(memo, id);
  }
  function releaseResidency(id) {
    const report = { memoReleased: releaseMemo(id), primedReleased: false, primedRetained: true, reason: 'inactive' };
    const stop = reason => { report.reason = reason; return report; };
    if (disposed || ownValue(target, BOUNDED_PERSISTENCE_SLOT) !== record || typeof id !== 'string') return report;
    const tracker = ownValue(target, 'tracker');
    if (!tracker || types.isProxy(tracker)) return stop('tracker');
    const writers = ownValue(tracker, 'writers');
    if (!nativeMap(writers)) return stop('writers-map');
    const handle = Map.prototype.get.call(writers, id);
    if (handle === undefined) { report.primedRetained = false; return stop('no-writer'); }
    if (!handle) return stop('writer-constructing');
    if (types.isProxy(handle)) return stop('writer-proxy');
    if (concrete(ownValue(handle, 'storage')) !== target) return stop('writer-storage');
    if (ownValue(handle, 'id') !== id || ownValue(handle, 'access') !== 'write') return stop('writer-identity');
    if (ownValue(handle, 'closing') !== undefined) return stop('writer-closing');
    const state = ownValue(handle, 'state');
    if (!plainObject(state)) return stop('writer-state');
    const primedSlot = Object.getOwnPropertyDescriptor(state, 'primed');
    if (!primedSlot || (Object.hasOwn(primedSlot, 'value') && primedSlot.value === undefined)) {
      report.primedRetained = false;
      return stop('no-primed');
    }
    const handleProto = Object.getPrototypeOf(handle);
    const routes = {
      read: ['this.readPrimed(', 'this.readCurrent('],
      readPrimed: ['source.events.slice(', 'source.eventState'],
      readCurrent: ['this.storage.readStoredLog(', 'source.events.slice('],
      persistContiguous: ['this.state.primed = void 0', 'this.state.cursor += batch.length'],
    };
    for (const [name, fragments] of Object.entries(routes)) {
      const method = ownValue(handleProto, name);
      if (Object.hasOwn(handle, name) || typeof method !== 'function' || types.isProxy(method)
         || !fragments.every(part => Function.prototype.toString.call(method).includes(part))) return stop(`route-${name}`);
    }
    const primed = primedSlot?.value;
    const events = plainObject(primed) && ownValue(primed, 'events');
    const recovered = state && ownValue(state, 'recoveredTail');
    if (!primedSlot?.writable || !plainObject(primed)) return stop('primed-shape');
    if (ownValue(state, 'materialized') !== true) return stop('not-materialized');
    if (ownValue(primed, 'status') !== 'current') return stop('primed-not-current');
    if (ownValue(primed, 'eventState') !== 'shared-frozen') return stop('primed-not-frozen-state');
    if (!Array.isArray(events) || types.isProxy(events) || !Object.isFrozen(events)) return stop('primed-events');
    if (events.length !== ownValue(state, 'cursor')) return stop('primed-cursor');
    if (ownValue(primed, 'inheritedEventCount') !== ownValue(state, 'inheritedEventCount')) return stop('inherited-cut');
    if (ownValue(state, 'tornTruncateTo') !== undefined
      || ownValue(primed, 'tornTruncateTo') !== undefined
      || (recovered !== undefined && (!Array.isArray(recovered) || types.isProxy(recovered) || recovered.length !== 0))) return stop('repair');
    const lease = ownValue(handle, 'lease');
    const header = ownValue(handle, 'header');
    if (!lease || types.isProxy(lease) || ownValue(lease, 'released') !== false) return stop('lease');
    if (!plainObject(header) || ownValue(header, 'id') !== id) return stop('header');
    if (ownValue(target, 'locate') !== undefined) return stop('locate-override');
    // Compare the exact durable generation identity. A repaired/prepared/stale prefix
    // stays primed; no syscall, callback or await can interleave the final slot change.
    try {
      const location = ownValue(proto, 'locate').call(target, header);
      const identity = statSync(location.path, { bigint: true });
      if (!identity.isFile() || [identity.dev, identity.ino, identity.size,
         identity.mtimeNs, identity.ctimeNs].join(':') !== ownValue(primed, 'revision')) return stop('revision');
    } catch { return stop('physical-stat'); }
    state.primed = undefined;
    report.primedReleased = true;
    report.primedRetained = false;
    return stop('released');
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    if (ownValue(target, BOUNDED_PERSISTENCE_SLOT) !== record) return;
    for (const name of ENCODERS) {
      if (ownValue(target, name) === wrappers[name]) delete target[name];
    }
    delete target[BOUNDED_PERSISTENCE_SLOT];
  }
  for (const name of ENCODERS) Object.defineProperty(target, name, {
    value: wrappers[name], configurable: true, writable: true,
  });
  Object.defineProperty(target, BOUNDED_PERSISTENCE_SLOT, { value: record, configurable: true });
  dispose.stats = stats;
  dispose.releaseMemo = releaseMemo;
  dispose.releaseResidency = releaseResidency;
  return dispose;
}
