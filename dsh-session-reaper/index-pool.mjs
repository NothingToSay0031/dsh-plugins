/** A count- and byte-bounded owner of heavy log indexes.
 * Lazy events retain a stable lightweight handle, never an index generation.
 * All leases are synchronous; close() releases warm entries but keeps old views readable.
 */
import fs from 'node:fs';
import { clearHydration, createLogIndex } from './lazy.mjs';
import { measureSync } from './diagnostics.mjs';

/** An explicit shared owner for residual reads; the Session service retains it across plugin reloads. */
export function createRetiredIndexCache() { return { entries: new Map() }; }

function trimRetired(cache) {
  const entries = cache.entries;
  let bytes = 0;
  for (const entry of entries.values()) bytes += entry.index.retainedBytes();
  for (const [handle, entry] of entries) {
    if (entries.size <= 1 && bytes <= entry.byteLimit) break;
    if (entry.uses > 0) continue;
    entries.delete(handle);
    bytes -= entry.index.retainedBytes();
    entry.index.close(!entry.discard);
  }
}
function invalidateRetired(cache, handle) {
  const entries = cache.entries;
  const entry = entries.get(handle);
  if (!entry) return;
  entry.discard = true;
  if (entry.uses === 0) {
    entries.delete(handle);
    entry.index.close(false);
  }
}
function useRetired(cache, pool, handle, operation, byteLimit) {
  if (!matchesSource(handle.file, handle.proof)) {
    pool.invalidate(handle);
    throw new Error(`log was rewritten; stale lazy view: ${handle.file}`);
  }
  const entries = cache.entries;
  let entry = entries.get(handle);
  if (!entry) entry = { index: createLogIndex(handle.file, handle.options), uses: 0, discard: false, byteLimit };
  else entries.delete(handle);
  entries.set(handle, entry);
  entry.uses++;
  try {
    const value = operation(entry.index);
    if (value !== null && typeof value === 'object' && typeof value.then === 'function') throw new TypeError('index pool leases must be synchronous');
    return value;
  } finally {
    entry.uses--;
    if (entry.uses === 0 && entry.discard) {
      entries.delete(handle);
      entry.index.close(false);
    }
    if (entry.uses === 0 && entries.get(handle) === entry) {
      // Residual views can outlive this generation. Release OS/I/O resources after each idle
      // lease, retaining the bounded frame/table to avoid re-decompressing every fork seed event.
      entry.index.closeFd();
    }
    trimRetired(cache);
  }
}

/** Preserve a bounded prefix proof across table evictions; append-only writes keep it unchanged. */
function sourceProof(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const head = Buffer.alloc(Math.min(256, stat.size));
    fs.readSync(fd, head, 0, head.length, 0);
    return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, head };
  } finally { fs.closeSync(fd); }
}
function matchesSource(file, proof) {
  const now = sourceProof(file);
  return now.dev === proof.dev && now.ino === proof.ino && now.size >= proof.size
    && now.head.subarray(0, proof.head.length).equals(proof.head);
}

/** Create a handle outside the acquisition scope, so it cannot capture a heavy index. */
function makeHandle(pool, file, options) {
  let handle;
  const proof = sourceProof(file);
  let checked = proof;
  let lastReadAt = 0;
  const validateSource = () => {
    if (pool.isInvalid(handle)) throw new Error(`log index handle is stale: ${file}`);
    const now = fs.statSync(file);
    if (now.dev !== checked.dev || now.ino !== checked.ino || now.size < checked.size
      || (now.size === checked.size && (now.mtimeMs !== checked.mtimeMs || now.ctimeMs !== checked.ctimeMs))) {
      pool.invalidate(handle);
      throw new Error(`log was rewritten; stale lazy view: ${file}`);
    }
    if (now.size > checked.size) {
      if (!matchesSource(file, proof)) {
        pool.invalidate(handle);
        throw new Error(`log was rewritten; stale lazy view: ${file}`);
      }
      checked = { ...checked, size: now.size, mtimeMs: now.mtimeMs, ctimeMs: now.ctimeMs };
    }
  };
  const hydrate = (seq) => {
    lastReadAt = Date.now();
    return measureSync('reaper.hydrate', () => pool.use(handle, (index) => {
    // pool.use just validated this handle synchronously. Reuse that same
    // stat for the cursor check, never across leases or across cache hits.
    if (measureSync('reaper.stat', () => index.scanState(checked.size)) === 'rewound') {
      pool.invalidate(handle);
      throw new Error(`log was rewritten; stale lazy view: ${file}`);
    }
    // Disk caches deliberately hold back the final frame. A cold read may need that frame.
    if (!index.has(seq)) measureSync('reaper.advance', () => index.advance(Infinity));
    const event = index.hydrate(seq);
    // The shared guard (vocabulary refusal + adoption + deep freeze) lives on the handle so the
    // open-time wrapper and the post-open tick hydrate through the SAME function and share an owner.
    return options.validate ? measureSync('reaper.validate', () => options.validate(event)) : event;
    }));
  };
  // Cached hits also count as reads; no observer callback or session reference enters the handle.
  Object.defineProperty(hydrate, 'touch', { value: () => { lastReadAt = Date.now(); } });
  Object.defineProperty(hydrate, 'lastReadAt', { get: () => lastReadAt });
  // A cached payload must validate its source too, before bypassing hydrate().
  Object.defineProperty(hydrate, 'validateSource', { value: validateSource });
  Object.defineProperty(hydrate, 'cacheAllowed', { get: () => !pool.coldOnly });
  handle = Object.freeze({ file, proof, options: Object.freeze({ ...options }), hydrate,
    get lastReadAt() { return lastReadAt; } });
  return handle;
}

/** Own every warm index, with no references to Sessions or their event arrays.
 * @param options.maxEntries - maximum warm table count.
 * @param options.maxBytes - conservative estimated warm retained-byte limit.
 * @param options.retiredCache - explicit owner shared by plugin generations, or a pool-local cache.
 * @returns synchronous acquire/release operations and stable lightweight handles.
 */
export function createLogIndexPool({ maxEntries, maxBytes, retiredCache = createRetiredIndexCache() }) {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) throw new RangeError('index pool maxEntries must be a positive integer');
  if (!Number.isFinite(maxBytes) || maxBytes < 1) throw new RangeError('index pool maxBytes must be positive');
  const entries = new Map();
  const invalid = new WeakSet();
  let coldOnly = false;
  let hits = 0, misses = 0, evictions = 0;

  // Only a leased index can change size between trims. Resample other
  // outstanding leases on re-entry, including stats() inside a callback.
  let retained = 0, leases = 0;
  function weigh(entry) {
    const weight = entry.index.retainedBytes();
    retained += weight - entry.weight;
    entry.weight = weight;
  }
  function weighActive() {
    if (leases) for (const entry of entries.values()) if (entry.uses) weigh(entry);
  }
  function remove(handle, entry, save = true) {
    entries.delete(handle);
    retained -= entry.weight;
    entry.index.close(save);
    evictions++;
  }
  function trim() {
    weighActive();
    if (!coldOnly && entries.size <= maxEntries && retained <= maxBytes) return;
    let mru = null;
    for (const handle of entries.keys()) mru = handle;
    for (const [handle, entry] of entries) {
      if (!coldOnly && entries.size <= maxEntries && retained <= maxBytes) break;
      if (entry.uses > 0) continue;
      // The MRU entry is the one being read right now. Its single decoded-frame cache can push it
      // over the byte budget; evicting it there only forces the next read to re-adopt the whole
      // table, turning a sequential pass into O(reads × adoption) — the open-time fold of a large
      // log then starves the Host loop for minutes. Keep it warm until LRU order supersedes it.
      if (!coldOnly && handle === mru && entries.size <= maxEntries) {
        if (entry.index.releaseBuffers) {
          entry.index.releaseBuffers();
          weigh(entry);
        }
        // A table that itself exceeds the budget remains the one explicit active-reader exception.
        continue;
      }
      remove(handle, entry);
    }
  }

  const pool = {
    get coldOnly() { return coldOnly; },
    /** One handle per Session incarnation; callers keep it in a WeakMap, never an id history. */
    createHandle(file, options = {}) { return makeHandle(pool, file, options); },
    has(handle) { return entries.has(handle); },
    isInvalid(handle) { return invalid.has(handle); },
    use(handle, operation) {
      if (invalid.has(handle)) throw new Error(`log index handle is stale: ${handle.file}`);
      handle.hydrate.validateSource();
      if (coldOnly) return useRetired(retiredCache, pool, handle, operation, maxBytes);
      let entry = entries.get(handle);
      if (entry === undefined) {
        if (!matchesSource(handle.file, handle.proof)) {
          pool.invalidate(handle);
          throw new Error(`log was rewritten; stale lazy view: ${handle.file}`);
        }
        entry = { index: createLogIndex(handle.file, handle.options), uses: 0, weight: 0, discard: false };
        entries.set(handle, entry);
        misses++;
      } else {
        entries.delete(handle);
        entries.set(handle, entry);
        hits++;
      }
      entry.uses++;
      leases++;
      try {
        const result = operation(entry.index);
        if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
          throw new TypeError('index pool leases must be synchronous');
        }
        return result;
      } finally {
        entry.uses--;
        leases--;
        if (entry.uses === 0 && entry.discard) remove(handle, entry, false);
        else if (!entry.uses) weigh(entry);
        trim();
      }
    },
    /** A rewritten log must never answer an old view with plausible but different data. */
    invalidate(handle) {
      invalid.add(handle);
      invalidateRetired(retiredCache, handle);
      // loadEvent consults the hydration LRU before calling a handle. Purge those hits too.
      clearHydration();
      const entry = entries.get(handle);
      if (entry !== undefined) {
        entry.discard = true;
        if (entry.uses === 0) remove(handle, entry, false);
      }
    },
    /** Shed transient scan/decode buffers first, then idle LRU tables. Leases remain pinned. */
    trimIdle() {
      for (const entry of entries.values()) if (entry.uses === 0) {
        entry.index.releaseBuffers?.();
        weigh(entry);
      }
      trim();
    },
    /** After unload, residual views share one bounded idle reader; active leases remain pinned. */
    close() { coldOnly = true; trim(); },
    stats() {
      weighActive();
      let frames = 0;
      for (const entry of entries.values()) frames += entry.index.frameCount;
      return { entries: entries.size, frames, bytes: retained, limit: maxEntries, byteLimit: maxBytes, hits, misses, evictions, coldOnly,
        oversizedActiveReader: entries.size === 1 && retained > maxBytes };
    },
  };
  return pool;
}
