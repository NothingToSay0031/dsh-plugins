/** Bound fork's unpublished working set, before the normal governor can see it. */
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { getHeapStatistics } from 'node:v8';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { types } from 'node:util';
import { eventBytes, lazyEvent, makeEventGuard, ownsLazyEvent } from './lazy.mjs';
import { modernSession, persistedDataClass, dataResidencyFor } from './sessiondata-residency.mjs';
import { probeBoundedPersistence, BOUNDED_PERSISTENCE_SLOT } from './bounded-persistence.mjs';

const MB = 1048576;
// A single unusual slot must never turn a large fork into an unbounded detach.
// This limits copies, not the size of a shared history or its durable artifact.
const MAX_DETACH = 32 * MB;
const ORIGINAL = Symbol.for('cordis.original');
const value = (o, k) => o && Object.getOwnPropertyDescriptor(o, k)?.value;
const concrete = o => types.isProxy(o) ? o[ORIGINAL] : o;
const plain = o => o !== null && typeof o === 'object' && !types.isProxy(o)
  && [Object.prototype, null].includes(Object.getPrototypeOf(o));
const array = o => Array.isArray(o) && !types.isProxy(o) && Object.getPrototypeOf(o) === Array.prototype;
const immutable = new WeakSet();

/** Descriptor-only proof: never mistake a frozen envelope with mutable children for a frozen tree. */
function frozenJson(root, cache = false) {
  if (immutable.has(root)) return true;
  const stack = [root];
  const seen = new WeakSet();
  while (stack.length) {
    const item = stack.pop();
    if (item === null || typeof item === 'string' || typeof item === 'boolean') continue;
    if (typeof item === 'number') {
      if (!Number.isFinite(item) || Object.is(item, -0)) return false;
      continue;
    }
    if ((!plain(item) && !array(item)) || !Object.isFrozen(item)) return false;
    // Repeated subtrees need a detached snapshot, not a shared graph.
    if (seen.has(item)) return false;
    seen.add(item);
    const isArray = Array.isArray(item);
    const keys = Reflect.ownKeys(item);
    if (isArray && keys.length !== item.length + 1) return false;
    for (const [index, key] of keys.entries()) {
      if (isArray && key === 'length') continue;
      if (isArray && key !== String(index)) return false;
      const d = Object.getOwnPropertyDescriptor(item, key);
      if (typeof key !== 'string' || !d?.enumerable || !Object.hasOwn(d, 'value')) return false;
      stack.push(d.value);
    }
  }
  // Cache only stable roots, never every descendant of every hydrated event.
  if (cache) immutable.add(root);
  return true;
}

// A mutable seed may have grown since the governor weighed it. Count shared
// subtrees once per *occurrence*, as the native JSON snapshot expands aliases.
// Stop at the budget, reject accessors/cycles, and never invoke a payload getter.
function detachBytes(root, limit) {
  const stack = [], ancestors = new Set();
  let item = root, bytes = 0;
  for (;;) {
    if (item === null || typeof item === 'number' || typeof item === 'boolean') bytes += 8;
    else if (typeof item === 'string') bytes += 16 + item.length * 2;
    else {
      if ((!plain(item) && !array(item)) || ancestors.has(item)) return Infinity;
      const keys = Array.isArray(item) ? null : Object.keys(item);
      const length = keys ? keys.length : item.length;
      bytes += 48 + length * 8;
      stack.push({ item, keys, length, index: 0 });
      ancestors.add(item);
    }
    while (stack.length && stack.at(-1).index === stack.at(-1).length) ancestors.delete(stack.pop().item);
    if (bytes > limit || !stack.length) return bytes;
    const frame = stack.at(-1), index = frame.index++;
    const key = frame.keys ? frame.keys[index] : String(index);
    if (frame.keys) bytes += 16 + key.length * 2;
    item = value(frame.item, key);
  }
}

function hostApi() {
  try {
    // The tool shell receives DSH_INSTALL_DIR even when the Desktop Host itself
    // has only its absolute entry point. Match the other residency adapters.
    const anchor = process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, 'package.json')
      : isAbsolute(process.argv[1] ?? '') ? process.argv[1] : null;
    if (!anchor) return null;
    const require = createRequire(anchor);
    return { ...require('@deepseek-ai/dsh-session'),
      ...require('@deepseek-ai/dsh-session-store'),
      appendInheritedSeedMarker: require('@deepseek-ai/dsh-session-data').appendInheritedSeedMarker,
      isJson: require('@deepseek-ai/dsh-util-values').isJsonValue,
      snapshot: require('@deepseek-ai/dsh-util-values').snapshotJsonValue,
      freeze: require('@deepseek-ai/dsh-util-values').deepFreeze };
  } catch { return null; }
}

/**
 * Only native, identity-proved fork prefixes can share immutable trees. Ordinary
 * borrowed seeds keep the provider's snapshot/detach behavior. Lazy child views
 * are rebound to the child's independently published artifact before returning.
 */
export function createForkSeedHandler({ service, sessions, persistence, cfg, pool,
  handleForFile, record = () => {}, usage = process.memoryUsage,
  heapLimit = () => getHeapStatistics().heap_size_limit } = {}) {
  const api = hostApi(), target = concrete(service), backend = concrete(persistence);
  const route = value(Object.getPrototypeOf(target ?? {}), 'createData');
  const unavailable = !api ? 'host-api' : !persistedDataClass ? 'native-data-class'
    : !sessions || !pool ? 'residency-services' : !probeBoundedPersistence(backend) ? 'persistence-provider'
    : value(backend, 'compression') !== 'zstd' ? 'compression'
    : !value(backend, BOUNDED_PERSISTENCE_SLOT) ? 'bounded-encoder'
    : typeof route !== 'function' || !['checkSessionLog(', 'appendInheritedSeedMarker(log)',
      'validateSessionLog(', 'new PersistedSessionData(log, this,', 'storedCount: parentSource === void 0 ? 0 : log.events.length']
      .every(fragment => Function.prototype.toString.call(route).includes(fragment)) ? 'native-create-route' : null;
  if (unavailable) {
    record({ event: 'fork-residency', stage: 'unavailable', reason: unavailable });
    return null;
  }
  let liveSessions = sessions, getHandle = handleForFile, emit = record, retired = false;
  const stats = { active: 0, queued: 0, maxActive: 0, sharedForks: 0, sharedEvents: 0,
    reboundEvents: 0, copiedPrefixEvents: 0, fallbackForks: 0, refused: 0, failures: 0,
    reservedBytes: 0, queuedBytes: 0, prefixBytes: 0, detachLimitMB: MAX_DETACH / MB };
  const queue = [];
  const headroom = (cfg.forkHeadroomMB ?? 512) * MB;
  const notify = row => { try { emit({ event: 'fork-residency', ...row }); } catch {} };
  function refuse(needed, reason = 'heap') {
    const used = usage().heapUsed, limit = heapLimit();
    if (Number.isFinite(needed) && used + needed + stats.reservedBytes + stats.queuedBytes + headroom <= limit) return;
    stats.refused++;
    notify({ stage: 'headroom-refused', reason, requiredMB: needed / MB, heapMB: used / MB, limitMB: limit / MB,
      reservedMB: stats.reservedBytes / MB, queuedMB: stats.queuedBytes / MB });
    const detail = reason === 'detach-budget' ? `Cannot verify fork copies within ${MAX_DETACH / MB} MiB`
      : reason === 'busy' ? 'A native snapshot cannot overlap another fork'
      : `Fork needs ${Math.ceil((needed + stats.reservedBytes + stats.queuedBytes) / MB)} MiB of working space plus ${headroom / MB} MiB headroom`;
    const error = new Error(`${detail}; heap is ${Math.ceil(used / MB)} / ${Math.floor(limit / MB)} MiB. `
      + (reason === 'detach-budget' ? 'Use a fresh-context subagent.' : 'Retry later or use a fresh-context subagent.'));
    error.code = 'SESSION_REAPER_FORK_HEADROOM';
    error.reason = reason;
    throw error;
  }
  function pump() {
    if (stats.active || !queue.length) return;
    const job = queue.shift(); stats.queued--; stats.queuedBytes -= job.bytes;
    job.signal?.removeEventListener('abort', job.abort);
    stats.active++; stats.maxActive = Math.max(stats.maxActive, stats.active);
    const settled = () => { stats.active--; stats.reservedBytes = 0; pump(); };
    // Reserve synchronously: another fork can enter before the next microtask.
    stats.reservedBytes = job.needed;
    Promise.resolve().then(job.run).then(result => { settled(); job.resolve(result); }, error => {
      stats.failures++;
      notify({ stage: 'failed', error: String(error?.message ?? error), queued: stats.queued });
      settled();
      job.reject(error);
    });
  }
  function enqueue(run, signal, bytes, needed) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const job = { run, signal, bytes, needed, resolve, reject, abort() {
        const at = queue.indexOf(job);
        if (at < 0) return;
        queue.splice(at, 1); stats.queued--; stats.queuedBytes -= bytes;
        signal.removeEventListener('abort', job.abort);
        reject(signal.reason);
      } };
      queue.push(job); stats.queued++; stats.queuedBytes += bytes;
      signal?.addEventListener('abort', job.abort, { once: true });
      pump();
    });
  }

  function capture(header, options) {
    const decline = (reason, seq) => ({ declined: reason, ...(seq === undefined ? {} : { seq }) });
    if (retired || !plain(header) || !plain(options) || !plain(value(options, 'parentSource'))) return decline('source-shape');
    const seed = value(options, 'seed'), cut = value(options, 'inheritedEventCount');
    const source = value(options, 'parentSource'), parentId = value(source, 'sessionId');
    if (!array(seed) || !Number.isSafeInteger(cut) || cut < 1 || cut > seed.length) return decline('seed-boundary');
    const parent = liveSessions?.get(parentId);
    if (!parent) return decline('parent-not-live');
    if (Object.getPrototypeOf(parent) !== modernSession.prototype || !dataResidencyFor(parent)) return decline('parent-residency');
    const data = value(parent, 'data'), events = value(data, 'events');
    if (Object.getPrototypeOf(data) !== persistedDataClass.prototype || concrete(data.service) !== target
      || cut > events.length || (header.parentSession !== undefined && header.parentSession !== parentId)
      || !Number.isSafeInteger(value(source, 'endSeq')) || value(source, 'endSeq') < 0 || value(source, 'endSeq') > cut) return decline('data-ownership');
    const metadata = seed.length * 32 + 1024;
    refuse(metadata);
    const copied = new Array(seed.length), rebind = [], detach = [];
    let prefixBytes = 0, copiedBytes = 0, copiedPrefix = 0, largest = 0;
    // Capture before the first await. The queue must never borrow caller-mutable
    // arrays/closers while it waits for the previous fork's durable publication.
    for (let i = 0; i < seed.length; i++) {
      const event = value(seed, String(i));
      if (!plain(event) || value(event, 'seq') !== i) return decline('seed-seq', i);
      const same = i < cut && event === value(events, String(i)) && Object.isFrozen(event);
      let bytes;
      if (same && ownsLazyEvent(event)) {
        bytes = value(event, '__bytes');
        if (!Number.isFinite(bytes) || bytes < 0) return decline('unweighed-view', i);
        rebind.push(i);
      } else if (same && frozenJson(event, true)) {
        bytes = eventBytes(event);
      } else {
        // Includes recovery closers, synthetic suffixes and foreign plain slots.
        // All must be detached, but none invalidate proven siblings.
        if (ownsLazyEvent(event) || value(event, '__lazy') === true) return decline('unverified-view', i);
        bytes = detachBytes(event, MAX_DETACH - copiedBytes);
        copiedBytes += bytes;
        if (copiedBytes > MAX_DETACH) refuse(Infinity, 'detach-budget');
        detach.push(i);
        if (i < cut) copiedPrefix++;
      }
      if (!Number.isFinite(bytes)) return decline('event-weight', i);
      if (i < cut) prefixBytes += bytes;
      largest = Math.max(largest, bytes);
      copied[i] = event;
    }
    if (cut < seed.length && (value(copied[cut], 'type') !== 'session/end-seed'
      || value(value(copied[cut], 'data'), 'inherited') !== true)) return decline('seed-marker', cut);
    const queued = metadata + copiedBytes;
    const needed = seed.length * 48 + rebind.length * 384 + copiedBytes
      + (cfg.hydrationCacheMB ?? 64) * MB + Math.max(16 * MB, largest * 4);
    refuse(stats.active ? queued : needed);
    for (const i of detach) {
      const snapshot = api.snapshot(copied[i]);
      if (snapshot === undefined) throw new TypeError(`Fork seed event ${i} is not losslessly JSON-serializable`);
      copied[i] = api.freeze(snapshot);
    }
    const checkedHeader = api.checkSessionLog(header.id, header, [], 0, 'snapshot').header;
    if (!checkedHeader.isSeeded) return decline('unseeded-header');
    return { header: checkedHeader, events: copied, cut, rebind, prefixBytes, copiedBytes, copiedPrefix, queued, needed,
      signal: value(options, 'signal') };
  }

  async function create(owner, plan) {
    const started = Date.now();
    const { header, events, cut, signal } = plan;
    if (retired) throw new Error('Fork residency retired while queued; retry after the plugin reload');
    signal?.throwIfAborted(); owner.assertLive(header.id);
    // Shared trees need only independent array/view metadata and bounded I/O,
    // not another complete decoded history. Count unpublished work separately.
    const needed = plan.needed;
    refuse(0); stats.prefixBytes = plan.prefixBytes;
    notify({ stage: 'start', id: header.id, events: events.length, prefixMB: plan.prefixBytes / MB,
      copiedPrefix: plan.copiedPrefix, copiedMB: plan.copiedBytes / MB,
      reservedMB: needed / MB, heapMB: usage().heapUsed / MB });
    const log = api.checkSessionLog(header.id, header, events, cut, 'shared-frozen');
    api.appendInheritedSeedMarker(log);
    // Prove accessor payloads too, one borrowed event at a time. Keep no decoded
    // event array: the bounded hydration LRU owns these temporary trees.
    for (const seq of plan.rebind) {
      const envelope = { ...log.events[seq] };
      if (!api.isJson(envelope) || !Object.values(envelope).every(item => frozenJson(item))) {
        throw new TypeError('Fork lazy payload must be a lossless deeply immutable JSON event');
      }
    }
    api.validateSessionLog(log.header, log.events, log.inheritedEventCount, 'shared-frozen', owner.ctx.get('sessions')?.messageProjections);
    signal?.throwIfAborted(); owner.assertLive(header.id);
    const store = owner.ctx.get('sessionPersistence');
    if (concrete(store) !== backend) throw new Error('Fork persistence changed while queued; retry with the current provider');
    // The backend retains all original temp/fsync/publish, ownership, rollback
    // and cancellation behavior; no partially seeded child is ever published.
    // create(parentSource) would call handle.append -> snapshotJsonValue on the
    // WHOLE batch again. Create only the pending handle, then feed our proven
    // immutable batch to its exact native serialized durable-append body.
    const handle = await store.create(log.header, { inheritedEventCount: log.inheritedEventCount,
      ...(signal ? { signal } : {}) });
    try {
      const proto = Object.getPrototypeOf(handle);
      for (const [method, fragments] of Object.entries({
        append: ['materializeAppendBatch(events)', 'this.run("append",', 'this.persistContiguous(batch)'],
        run: ['this.assertOpen(operation)', 'this.enqueueChain('],
        assertOpen: ['this.closing', 'SessionHandleClosedError'],
        enqueueChain: ['this.chain.then(op)', 'this.chain = next.catch('],
        ensureLease: ['this.storage.acquireWriteLease(this.header)'],
        persistContiguous: ['assertContiguous(', 'this.storage.persistBatch(', 'this.state.cursor += batch.length'],
      })) {
        const fn = value(proto, method);
        if (Object.hasOwn(handle, method) || typeof fn !== 'function'
          || !fragments.every(fragment => Function.prototype.toString.call(fn).includes(fragment))) {
          throw new Error(`Unsupported fork write handle route: ${method}`);
        }
      }
      if (concrete(handle.storage) !== backend || handle.id !== header.id || handle.access !== 'write'
        || backend.tracker.writers.get(header.id) !== handle || handle.closing !== undefined
        || handle.state.cursor !== 0 || handle.state.materialized !== false
        || handle.state.tornTruncateTo !== undefined || handle.state.recoveredTail !== undefined) {
        throw new Error('Unexpected pending fork handle state');
      }
      await handle.run('append', async () => {
        signal?.throwIfAborted();
        await handle.persistContiguous(log.events);
      });
      // The transaction has committed. Cancellation after this point retains
      // the core's successful complete-commit semantics, not a false rollback.
      if (plan.rebind.length) {
        const file = backend.locate(log.header).path;
        const reader = getHandle ? getHandle(file, header.id) : pool.createHandle(file, {
          validate: makeEventGuard({ known: api.KNOWN_SESSION_EVENT_TYPES, adopt: api.adoptSessionEvent }, file), chunkBytes: 256 * 1024 });
        for (;;) {
          const scan = pool.use(reader, index => {
            if (index.scanState() === 'rewound') throw new Error('Fork artifact changed during index build');
            return index.advance(cfg.indexBudgetMs ?? 8);
          });
          if (scan.complete) break;
          if (scan.blocked || scan.added === 0) throw new Error('Committed fork artifact cannot be indexed completely');
          await yieldTurn();
        }
        // Child events must no longer depend on the parent's file or reader.
        for (const seq of plan.rebind) log.events[seq] = Object.freeze(lazyEvent(log.events[seq], seq, reader.hydrate));
        pool.use(reader, index => index.saveCache());
      }
      const child = new persistedDataClass(log, owner, { handle, storedCount: log.events.length });
      stats.sharedForks++; stats.sharedEvents += cut - plan.copiedPrefix; stats.reboundEvents += plan.rebind.length;
      stats.copiedPrefixEvents += plan.copiedPrefix;
      notify({ stage: 'complete', id: header.id, events: child.seq, rebound: plan.rebind.length,
        shared: cut - plan.copiedPrefix, copiedPrefix: plan.copiedPrefix, sharedForks: stats.sharedForks,
        elapsedMs: Date.now() - started, heapMB: usage().heapUsed / MB });
      return child;
    } catch (error) {
      try { await handle.close(); }
      catch (closeError) { throw new AggregateError([error, closeError], 'Fork creation and handle cleanup failed'); }
      throw error;
    }
  }

  return {
    stats,
    run(owner, args, next) {
      const options = args[1];
      if (!plain(options) || !value(options, 'parentSource') || !array(value(options, 'seed'))) return next(args);
      value(options, 'signal')?.throwIfAborted();
      const plan = capture(args[0], options);
      if (!plan.declined) return enqueue(() => create(owner, plan), plan.signal, plan.queued, plan.needed);
      // Unknown/old-generation seeds preserve native detach semantics. Preflight
      // the ORIGINAL weight, not the much smaller post-reap resident estimate.
      stats.fallbackForks++;
      let bytes = 0;
      const seed = value(options, 'seed');
      for (let i = 0; i < seed.length; i++) {
        const event = value(seed, String(i));
        const weight = value(event, '__lazy') === true ? value(event, '__bytes') : detachBytes(event, MAX_DETACH - bytes);
        bytes += Number.isFinite(weight) && weight > 0 ? weight : Infinity;
        if (bytes > MAX_DETACH) break;
      }
      const needed = bytes * 2.2 + seed.length * 384 + (cfg.hydrationCacheMB ?? 64) * MB + 16 * MB;
      notify({ stage: 'snapshot-fallback', id: args[0]?.id, reason: plan.declined, seq: plan.seq,
        events: value(options, 'seed').length, requiredMB: needed / MB });
      if (bytes > MAX_DETACH) refuse(Infinity, 'detach-budget');
      if (stats.active || stats.queued) refuse(Infinity, 'busy');
      refuse(needed);
      stats.active++; stats.maxActive = Math.max(stats.maxActive, stats.active); stats.reservedBytes = needed;
      const release = () => { stats.active--; stats.reservedBytes = 0; pump(); };
      // Invoke immediately: a borrowed/unknown seed must be detached before its
      // caller can mutate it, not deferred into a queue of mutable input arrays.
      try { return Promise.resolve(next(args)).finally(release); }
      catch (error) { release(); throw error; }
    },
    retire() { retired = true; liveSessions = null; getHandle = null; emit = () => {}; },
  };
}
