/** Bound fork's unpublished working set, before the normal governor can see it. */
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { getHeapStatistics } from 'node:v8';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { types } from 'node:util';
import { borrowEnvelope, eventBytes, lazyEvent, makeEventGuard, ownsLazyEvent } from './lazy.mjs';
import { modernSession, persistedDataClass, dataResidencyFor, forkSurface } from './sessiondata-residency.mjs';
import { probeBoundedPersistence, BOUNDED_PERSISTENCE_SLOT } from './bounded-persistence.mjs';
import { warmStates } from './state-warmup.mjs';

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

// rc.3 accepts [absoluteIndex, event] pairs. Probe the actual positional check
// before using it in chunks. The inherited cut is relative to each returned array.
function entriesAt(offset, batch) {
  return { *entries() {
    for (let i = 0; i < batch.length; i++) yield [offset + i, batch[i]];
  } };
}

function canSlice(api) {
  try {
    const validate = Function.prototype.toString.call(api.validateSessionLog);
    if (!validate.includes('checkSessionLog(') || !validate.includes('replaySurfaceEvents(checked.events, log, new SurfaceManager(')) return false;
    const header = api.buildSessionHeader('__reaper_fork_probe__', { isSeeded: true });
    const marker = Object.freeze({ type: 'session/end-seed', seq: 7, time: 0, data: Object.freeze({ inherited: true }) });
    const check = start => api.checkSessionLog(header.id, header, entriesAt(start, [marker]), 0, 'shared-frozen');
    if (check(7).events[0] !== marker || !forkSurface([])) return false;
    try { check(8); } catch (error) { return /expected 8/.test(error.message); }
  } catch {}
  return false;
}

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
      buildForkCreation: require('@deepseek-ai/dsh-session-data').buildForkCreation,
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
  const sliced = canSlice(api);
  const stats = { sliced, tailScans: 0, active: 0, queued: 0, maxActive: 0, sharedForks: 0, sharedEvents: 0,
    reboundEvents: 0, copiedPrefixEvents: 0, fallbackForks: 0, refused: 0, failures: 0,
    reservedBytes: 0, queuedBytes: 0, prefixBytes: 0, detachLimitMB: MAX_DETACH / MB };
  const queue = [];
  const bound = new Map();
  const nativeFork = persistedDataClass.prototype.fork;
  const canTrim = sliced && typeof nativeFork === 'function' && typeof api.buildForkCreation === 'function'
    && nativeFork.toString().includes('buildForkCreation(this, childId, options)')
    && nativeFork.toString().includes('this.service.create(header, creation)')
    && api.buildForkCreation.toString().includes('seed: buildForkSeed(events, at)')
    && api.buildForkSeed?.toString().includes('prefix.concat(openTurnClosers(prefix,')
    && api.ToolCallRecovery?.prototype.observe?.toString().includes('case "step/end":');

  // Native recovery forgets pending calls at step/end and resets all state at
  // turn boundaries. Replay just that suffix with the original absolute seqs.
  // The child always receives the untouched full prefix. No await before capture.
  function prepare(data, childId, options) {
    const at = value(options, 'at');
    if (!Number.isSafeInteger(at) || at < 1 || at >= data.events.length) return null;
    const events = data.snapshotEvents();
    let stepEnd = -1, turn = -1;
    for (let i = at; i >= 0; i--) {
      const type = value(events[i], 'type');
      if (typeof type !== 'string') return null;
      if (type === 'turn/start' || type === 'turn/end') { turn = i; break; }
      if (type === 'step/end' && stepEnd < 0) stepEnd = i;
    }
    if (turn < 0) return null;
    const closed = events[turn].type === 'turn/end';
    const tail = closed ? [events[turn]] : stepEnd < 0 ? events.slice(turn, at + 1)
      : [events[turn]].concat(events.slice(stepEnd, at + 1));
    // Keep native boundary, header, timestamp, persisted cut and synthetic
    // closer semantics. Only the recovery input to buildForkSeed is shortened.
    const input = { length: events.length, [at]: events[at], slice(start, end) {
      if (start !== 0 || end !== at + 1) throw new Error('Unsupported recovery slice');
      return tail.slice();
    } };
    const creation = api.buildForkCreation({ header: data.header, persistedEventCount: data.persistedEventCount,
      snapshotEvents: () => input }, childId, options);
    const extra = creation.options.seed.slice(tail.length);
    if (extra[0]?.seq !== at + 1 || extra[0].type !== 'session/end-seed' || extra[0].data?.inherited !== true) {
      throw new Error('Unexpected fork recovery marker');
    }
    creation.options.seed = events.slice(0, at + 1).concat(extra);
    stats.tailScans++;
    return creation;
  }
  async function fork(childId, options) {
    const session = !retired && liveSessions?.get(this.header.id);
    if (session && value(session, 'data') === this && dataResidencyFor(session) && plain(options)) {
      const creation = prepare(this, childId, options);
      if (creation) return this.service.create(creation.header, creation.options);
    }
    return nativeFork.call(this, childId, options);
  }
  function unbind(session) {
    const data = value(session, 'data');
    if (data && value(data, 'fork') === fork) delete data.fork;
    if (bound.get(session.id)?.deref() === data) bound.delete(session.id);
  }
  function bind(session) {
    if (!canTrim || retired || !dataResidencyFor(session)) return false;
    const data = value(session, 'data');
    if (Object.getPrototypeOf(data) !== persistedDataClass.prototype || concrete(data.service) !== target
      || !Object.isExtensible(data) || Object.hasOwn(data, 'fork') || data.fork !== nativeFork) return false;
    const previous = bound.get(session.id)?.deref();
    if (previous && value(previous, 'fork') === fork) delete previous.fork;
    Object.defineProperty(data, 'fork', { value: fork, writable: true, configurable: true });
    bound.set(session.id, new WeakRef(data));
    return true;
  }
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

  async function validate(owner, plan, timing) {
    const { header, events, cut, signal } = plan;
    const log = { header, events, inheritedEventCount: cut };
    const budget = cfg.sliceBudgetMs ?? 8, count = cfg.eventsPerSlice ?? 128;
    const resume = async () => {
      await yieldTurn();
      signal?.throwIfAborted();
      if (retired) throw new Error('Fork residency retired during validation; retry after the plugin reload');
      owner.assertLive(header.id);
    };
    const started = performance.now();
    const projections = owner.ctx.get('sessions')?.messageProjections ?? [];
    const accept = sliced && forkSurface(projections);
    if (!accept) {
      const checked = api.checkSessionLog(header.id, header, events, cut, 'shared-frozen');
      api.appendInheritedSeedMarker(checked);
      for (const seq of plan.rebind) prove({ ...checked.events[seq] });
      api.validateSessionLog(header, checked.events, cut, 'shared-frozen', projections);
      timing.validationMs = performance.now() - started;
      return checked;
    }
    function prove(envelope) {
      if (!api.isJson(envelope) || !Object.values(envelope).every(item => frozenJson(item))) {
        throw new TypeError('Fork lazy payload must be a lossless deeply immutable JSON event');
      }
    }
    // Capture already proved the seeded header, contiguous positions and cut.
    // Keep every prefix chunk entirely inherited. Check the real marker at
    // suffix offset 0 and reject duplicates even across subsequent chunks.
    api.appendInheritedSeedMarker(log);
    // Older plugin generations put even the scalar marker behind a getter.
    // Recover it from the envelope already read for validation, with no second
    // read during rebind. The original parent view remains untouched.
    plan.appendMarkers = new Uint8Array(events.length);
    let start = performance.now(), n = 0, replayMs = 0;
    timing.reusedForReplay = 0;
    for (let i = 0; i < events.length;) {
      const offset = i, batch = [];
      const end = Math.min(i + Math.min(count - n, 32), i < cut ? cut : events.length);
      do {
        const event = events[i++];
        if (ownsLazyEvent(event)) {
          const envelope = borrowEnvelope(event);
          prove(envelope);
          if (envelope.surfaceOp === 'append') plan.appendMarkers[i - 1] = 1;
          batch.push(Object.freeze(envelope));
        } else batch.push(event);
      } while (i < end && performance.now() - start < budget);
      const checked = api.checkSessionLog(header.id, header, entriesAt(offset, batch), offset < cut ? batch.length : 0, 'shared-frozen');
      if (checked.events.length !== batch.length) throw new Error('Incomplete fork validation');
      if (offset > cut && batch.some(event => event.type === 'session/end-seed' && event.data.inherited === true)) {
        throw new Error('session inherited event count must identify the final inherited marker');
      }
      // Reuse this bounded batch before its decoded payloads leave memory.
      // A custom projection still receives its original event and prior views.
      let replay = performance.now();
      for (let j = 0; j < batch.length; j++) {
        const original = events[offset + j], event = batch[j];
        if (event !== original && !projections.some(p => p.type === event.type)) {
          accept(event, original);
          timing.reusedForReplay++;
        } else accept(original);
        const now = performance.now();
        if (now - start >= budget && j + 1 < batch.length) {
          replayMs += now - replay;
          timing.maxValidationSliceMs = Math.max(timing.maxValidationSliceMs, now - start);
          timing.validationSlices++;
          await resume(); start = replay = performance.now();
        }
      }
      replayMs += performance.now() - replay;
      n += batch.length;
      const elapsed = performance.now() - start;
      if (elapsed >= budget || n >= count || i === events.length) {
        timing.maxValidationSliceMs = Math.max(timing.maxValidationSliceMs, elapsed);
        timing.validationSlices++;
        await resume(); start = performance.now(); n = 0;
      }
    }
    timing.validationMs = performance.now() - started;
    timing.surfaceMs = replayMs;
    timing.checkAndFreezeMs = timing.validationMs - replayMs;
    return log;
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
    const timing = { captureMs: plan.captureMs, validationSlices: 0, maxValidationSliceMs: 0 };
    const log = await validate(owner, plan, timing);
    signal?.throwIfAborted(); owner.assertLive(header.id);
    const store = owner.ctx.get('sessionPersistence');
    if (concrete(store) !== backend) throw new Error('Fork persistence changed while queued; retry with the current provider');
    // The backend retains all original temp/fsync/publish, ownership, rollback
    // and cancellation behavior; no partially seeded child is ever published.
    // create(parentSource) would call handle.append -> snapshotJsonValue on the
    // WHOLE batch again. Create only the pending handle, then feed our proven
    // immutable batch to its exact native serialized durable-append body.
    const persistStart = performance.now();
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
        if (retired || !value(backend, BOUNDED_PERSISTENCE_SLOT)) throw new Error('Fork encoder retired before publication');
        await handle.persistContiguous(log.events);
      });
      timing.persistMs = performance.now() - persistStart;
      const indexStart = performance.now();
      // The transaction has committed. Cancellation after this point retains
      // the core's successful complete-commit semantics, not a false rollback.
      if (plan.rebind.length) {
        const file = backend.locate(log.header).path;
        const reader = getHandle ? getHandle(file, header.id) : pool.createHandle(file, {
          validate: makeEventGuard({ known: api.KNOWN_SESSION_EVENT_TYPES, adopt: api.adoptSessionEvent }, file), chunkBytes: 256 * 1024 });
        for (;;) {
          const scan = pool.use(reader, index => {
            if (index.scanState() === 'rewound') throw new Error('Fork artifact changed during index build');
            return index.advance(Math.min(cfg.indexBudgetMs ?? 8, cfg.sliceBudgetMs ?? 8));
          });
          if (scan.complete) break;
          if (scan.blocked || scan.added === 0) throw new Error('Committed fork artifact cannot be indexed completely');
          await yieldTurn();
        }
        // Child events must no longer depend on the parent's file or reader.
        let start = performance.now(), n = 0;
        for (const seq of plan.rebind) {
          log.events[seq] = Object.freeze(lazyEvent(log.events[seq], seq, reader.hydrate, plan.appendMarkers?.[seq] === 1));
          if (++n >= (cfg.eventsPerSlice ?? 128) || performance.now() - start >= (cfg.sliceBudgetMs ?? 8)) {
            await yieldTurn(); start = performance.now(); n = 0;
          }
        }
        pool.use(reader, index => index.saveCache());
      }
      timing.indexAndRebindMs = performance.now() - indexStart;
      const child = new persistedDataClass(log, owner, { handle, storedCount: log.events.length });
      if (sliced && plan.rebind.length) {
        timing.warmup = await warmStates(target, child, cfg, () => !retired && !signal?.aborted);
      }
      stats.sharedForks++; stats.sharedEvents += cut - plan.copiedPrefix; stats.reboundEvents += plan.rebind.length;
      stats.copiedPrefixEvents += plan.copiedPrefix;
      notify({ stage: 'complete', id: header.id, events: child.seq, rebound: plan.rebind.length,
        shared: cut - plan.copiedPrefix, copiedPrefix: plan.copiedPrefix, sharedForks: stats.sharedForks,
        timing, elapsedMs: Date.now() - started, heapMB: usage().heapUsed / MB });
      return child;
    } catch (error) {
      try { await handle.close(); }
      catch (closeError) { throw new AggregateError([error, closeError], 'Fork creation and handle cleanup failed'); }
      throw error;
    }
  }

  return {
    stats, bind, unbind,
    run(owner, args, next) {
      const options = args[1];
      if (!plain(options) || !value(options, 'parentSource') || !array(value(options, 'seed'))) return next(args);
      value(options, 'signal')?.throwIfAborted();
      const started = performance.now();
      const plan = capture(args[0], options);
      plan.captureMs = performance.now() - started;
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
    retire() {
      retired = true; liveSessions = null; getHandle = null; emit = () => {};
      for (const ref of bound.values()) {
        const data = ref.deref();
        if (data && value(data, 'fork') === fork) delete data.fork;
      }
      bound.clear();
    },
  };
}
