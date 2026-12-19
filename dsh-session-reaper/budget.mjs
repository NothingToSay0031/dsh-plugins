/** Conservative event-tree soft accounting. This is not a whole-process V8 retained-heap meter. */
import { measureEventBytes } from './lazy.mjs';

export const VIEW_BYTES = 384;
export const DEFAULT_TYPES = ['tool/result', 'assistant/message', 'assistant/attempt', 'user/message',
  'developer/message', 'system/message', 'tool/call', 'request/header', 'agent/inbox/spliced', 'job/settled', 'job/registered'];

/** No Session or event strong references live in this ledger between work slices/cycles. */
export function createLedger(session, now, opened = true) {
  return {
    id: String(session.id), ref: new WeakRef(session), logRef: new WeakRef(session.log),
    weights: [], prefix: [0], measuredTo: 0, unknownEvents: 0, eventTypes: [], projectedPins: new Set(),
    originalBytes: 0, residentBytes: 0, lazyEvents: 0, pinnedBytes: 0,
    baseBytes: 0, baseRevision: null, coldEstimate: null,
    lastActivity: now, openedAt: opened ? now : 0, revision: 0, decidedThrough: 0,
    measuredEvents: 0, substitutedEvents: 0, cacheStateKnown: false, pinned: new Set(),
  };
}

/** Initial backlog and new appended events are weighed incrementally, never inside an append hook. */
export function* updateLedger(record, session, valid = () => true) {
  const log = session.log;
  if (record.logRef.deref() !== log || log.length < record.measuredTo) {
    record.logRef = new WeakRef(log);
    record.weights = [];
    record.eventTypes = [];
    record.prefix = [0];
    record.measuredTo = record.unknownEvents = record.originalBytes = record.residentBytes = record.lazyEvents = 0;
    record.decidedThrough = 0;
    record.cacheSignature = null;
    record.baseBytes = 0;
    record.baseRevision = null;
    record.coldEstimate = null;
    record.cacheStateKnown = record.coldCacheKnown = false;
    record.residencyRevision = (record.residencyRevision ?? 0) + 1;
  }
  const limit = log.length;
  if (!valid()) return false;
  for (let at = record.measuredTo; at < limit; at++) {
    const event = log[at];
    const measurement = measureEventBytes(event);
    let part = measurement.next();
    while (!part.done) {
      yield 'measure';
      if (!valid() || session.log !== log || log.length < limit) { measurement.return?.(); return false; }
      part = measurement.next();
    }
    const measured = event?.__lazy === true && typeof event.__bytes !== 'number' ? Infinity : part.value;
    if (session.log !== log || log[at] !== event || log.length < limit) return false;
    // Unknown accessor payloads are never called. A separate counter prevents false budget success.
    const bytes = Number.isFinite(measured) ? measured : 0;
    if (!Number.isFinite(measured)) record.unknownEvents++;
    record.weights.push(bytes);
    // Open-time views may put identity behind getters too: do not read them while accounting.
    record.eventTypes.push(Object.getOwnPropertyDescriptor(event ?? {}, 'type')?.value ?? null);
    record.prefix.push(record.prefix[at] + bytes);
    record.measuredTo = at + 1;
    record.originalBytes += bytes;
    const resident = event?.__lazy === true ? VIEW_BYTES : bytes;
    record.residentBytes += resident;
    record.baseBytes += resident;
    record.lazyEvents += event?.__lazy === true ? 1 : 0;
    record.measuredEvents++;
    if ((at & 63) === 63) {
      yield 'measure';
      if (!valid() || session.log !== log || log.length < limit) return false;
    }
  }
  return true;
}

/** Called immediately after the adapter committed both references to a lazy view. */
export function noteSubstitution(record, seq, previous) {
  if (previous.__lazy === true) return;
  const revision = record.residencyRevision ?? 0;
  record.residencyRevision = revision + 1;
  if (record.baseRevision !== revision || seq >= record.measuredTo) return;
  record.baseBytes += VIEW_BYTES - record.weights[seq];
  record.lazyEvents++;
  record.baseRevision = revision + 1;
}

/** Refresh only lightweight residency/pin identities. Never walk or add derived payloads twice. */
export function* refreshResidency(record, session, capability, valid = () => true) {
  const log = session.log;
  if (!valid() || record.logRef.deref() !== log || log.length < record.measuredTo) return false;
  const state = capability?.cacheInfo?.();
  const info = state?.derivedExact === true && state?.projectedExact === true ? state : null;
  const signature = info ? `${info.derivedMessages}:${info.derivedNodes}:${info.derivedGeneration}:${info.contentGeneration}:${info.projectedMessages}:${record.measuredTo}:${record.residencyRevision ?? 0}` : null;
  if (signature !== null && record.cacheSignature === signature && record.unknownEvents === 0) return true;
  const revision = record.residencyRevision ?? 0;
  const length = record.measuredTo;
  // The log is append-only except for our verified substitutions. Reconcile
  // once on first use (including HMR) or on an unaccounted residency change.
  let base = record.baseBytes, lazy = record.lazyEvents;
  if (record.baseRevision !== revision) {
    base = 0; lazy = 0;
    for (let at = 0; at < length; at++) {
      if (log[at]?.__lazy === true) { base += VIEW_BYTES; lazy++; }
      else base += record.weights[at];
      if ((at & 255) === 255) {
        yield 'residency';
        if (!valid() || session.log !== log) return false;
      }
    }
  }
  const pinned = new Set(), projected = new Set();
  let steps = 0;
  if (state?.projectedExact === true) {
    for (const seq of state.projectedSeqs) {
      pinned.add(seq); projected.add(seq);
      if ((++steps & 127) === 0) { yield 'pins'; if (!valid()) return false; }
    }
  }
  if (info) {
    for (const seq of info.derivedNodeSeqs) {
      pinned.add(seq);
      if ((++steps & 127) === 0) { yield 'pins'; if (!valid()) return false; }
    }
  }
  let resident = base, pinnedBytes = 0;
  // When a cache cannot be verified, conservatively charge every lazy payload.
  const candidates = info ? pinned : record.weights.keys();
  for (const at of candidates) {
    if (Number.isSafeInteger(at) && at >= 0 && at < length && log[at]?.__lazy === true) {
      const bytes = record.weights[at];
      resident += Math.max(0, bytes - VIEW_BYTES);
      pinnedBytes += bytes;
    }
    if ((++steps & 255) === 0) { yield 'pins'; if (!valid()) return false; }
  }
  if (!valid() || session.log !== log || log.length < length || length !== record.measuredTo || (record.residencyRevision ?? 0) !== revision) return false;
  record.baseBytes = base;
  record.baseRevision = revision;
  record.coldEstimate = null;
  const after = capability?.cacheInfo?.();
  const projectionChanged = state?.projectedExact && (!after?.projectedExact || after.contentGeneration !== state.contentGeneration
    || after.projectedMessages !== state.projectedMessages);
  if (projectionChanged || (info && (!after || after.derivedMessages !== info.derivedMessages || after.derivedNodes !== info.derivedNodes
    || after.derivedGeneration !== info.derivedGeneration || after.contentGeneration !== info.contentGeneration
    || !after.derivedExact))) {
    record.residentBytes = record.originalBytes + lazy * VIEW_BYTES;
    record.cacheStateKnown = false;
    record.coldCacheKnown = false;
    record.cacheSignature = null;
    record.lazyEvents = lazy;
    return true;
  }
  record.residentBytes = resident;
  record.lazyEvents = lazy;
  record.pinnedBytes = pinnedBytes;
  record.cacheStateKnown = !!info && record.unknownEvents === 0;
  record.coldCacheKnown = !!state && state.projectedExact === true && record.unknownEvents === 0;
  record.pinned = pinned;
  record.projectedPins = projected;
  record.cacheSignature = signature;
  return true;
}

/** Find a byte-bounded tail in O(log events); keep the newest event even if it is oversize. */
export function tailWindow(record, count, maxBytes, from = 0) {
  const length = record.measuredTo;
  let start = Math.max(from, length - count, 0);
  const total = record.prefix[length];
  if (maxBytes > 0 && total - record.prefix[start] > maxBytes) {
    let low = start, high = length;
    const threshold = total - maxBytes;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (record.prefix[middle] < threshold) low = middle + 1;
      else high = middle;
    }
    start = Math.min(low, Math.max(0, length - 1));
  }
  return { from: start, bytes: total - record.prefix[start] };
}

/** Predict actual retained event trees after a cold cut; excluded types/projected pins stay resident. */
export function* coldResidency(record, from, types, dropDerived, valid = () => true) {
  if ((!record.cacheStateKnown && !(dropDerived && record.coldCacheKnown)) || record.unknownEvents > 0) return record.residentBytes;
  if (!valid()) return record.residentBytes;
  const key = JSON.stringify([record.measuredTo, from, types, dropDerived, record.residencyRevision ?? 0]);
  if (record.coldEstimate?.key === key) return record.coldEstimate.total;
  const keep = types === '*' ? null : new Set(types);
  let total = 0;
  for (let at = 0; at < record.measuredTo; at++) {
    const releasable = at < from && (keep === null || keep.has(record.eventTypes[at]));
    const pinned = record.projectedPins.has(at) || (!dropDerived && record.pinned.has(at));
    total += releasable && !pinned ? VIEW_BYTES : Math.max(record.weights[at], releasable ? VIEW_BYTES : 0);
    if ((at & 255) === 255) { yield 'cold-estimate'; if (!valid()) return record.residentBytes; }
  }
  record.coldEstimate = { key, total };
  return total;
}

/** Coldest first, then larger payloads. Active/protected records never enter this candidate list. */
export function planGlobalBudget(rows, budgetBytes, targetRatio = 0.8, pressure = false, continuing = false) {
  const total = rows.reduce((sum, row) => sum + row.residentBytes, 0);
  const target = budgetBytes * targetRatio;
  let remaining = Math.max(0, total - target);
  const selected = new Set();
  if ((budgetBytes > 0 && (total > budgetBytes || (continuing && total > target))) || pressure) {
    const candidates = rows.filter(row => row.cold && !row.protected && (row.cacheKnown !== false || row.coldCacheKnown))
      .sort((a, b) => a.lastActivity - b.lastActivity || b.residentBytes - a.residentBytes || a.id.localeCompare(b.id));
    for (const row of candidates) {
      if (!pressure && remaining <= 0) break;
      const possible = Math.max(0, row.residentBytes - row.coldBytes);
      if (possible <= 0) continue;
      selected.add(row.id);
      remaining -= possible;
    }
  }
  return { selected, total, target, plannedOverage: Math.max(0, remaining), overBudget: budgetBytes > 0 && total > budgetBytes };
}
