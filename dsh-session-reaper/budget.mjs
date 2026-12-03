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
    record.residencyRevision = (record.residencyRevision ?? 0) + 1;
  }
  const limit = log.length;
  for (let at = record.measuredTo; at < limit; at++) {
    if (!valid() || session.log !== log || log.length < limit) return false;
    const event = log[at];
    const measurement = measureEventBytes(event);
    let part = measurement.next();
    while (!part.done) {
      yield;
      if (!valid()) { measurement.return?.(); return false; }
      part = measurement.next();
    }
    const measured = event?.__lazy === true && typeof event.__bytes !== 'number' ? Infinity : part.value;
    if (!valid() || session.log !== log || log[at] !== event) return false;
    // Unknown accessor payloads are never called. A separate counter prevents false budget success.
    const bytes = Number.isFinite(measured) ? measured : 0;
    if (!Number.isFinite(measured)) record.unknownEvents++;
    record.weights.push(bytes);
    // Open-time views may put identity behind getters too: do not read them while accounting.
    record.eventTypes.push(Object.getOwnPropertyDescriptor(event ?? {}, 'type')?.value ?? null);
    record.prefix.push(record.prefix[at] + bytes);
    record.measuredTo = at + 1;
    record.originalBytes += bytes;
    record.residentBytes += event?.__lazy === true ? VIEW_BYTES : bytes;
    record.lazyEvents += event?.__lazy === true ? 1 : 0;
    record.measuredEvents++;
    if ((at & 63) === 63) yield;
  }
  return true;
}

/** Refresh only lightweight residency/pin identities. Never walk or add derived payloads twice. */
export function* refreshResidency(record, session, capability, valid = () => true) {
  const log = session.log;
  const state = capability?.cacheInfo?.();
  const info = state?.derivedExact === true && state?.projectedExact === true ? state : null;
  const signature = info ? `${info.derivedMessages}:${info.derivedNodes}:${info.derivedGeneration}:${info.contentGeneration}:${info.projectedMessages}:${record.measuredTo}:${record.residencyRevision ?? 0}` : null;
  if (signature !== null && record.cacheSignature === signature && record.unknownEvents === 0) return true;
  // No lazy events means there is no speculative payload saving to attribute to private caches.
  if (record.lazyEvents === 0 && info) {
    record.residentBytes = record.originalBytes;
    record.cacheStateKnown = record.unknownEvents === 0;
    record.cacheSignature = null;
  }
  const pinned = new Set(), projected = new Set();
  let steps = 0;
  if (state?.projectedExact === true) {
    for (const seq of state.projectedSeqs) { pinned.add(seq); projected.add(seq); if ((++steps & 127) === 0) yield; }
  }
  if (info) {
    for (const seq of info.derivedNodeSeqs) { pinned.add(seq); if ((++steps & 127) === 0) yield; }
  }
  let resident = 0, pinnedBytes = 0, lazy = 0;
  for (let at = 0; at < record.measuredTo; at++) {
    if (!valid() || session.log !== log) return false;
    const bytes = record.weights[at];
    if (log[at]?.__lazy === true) {
      lazy++;
      // An unverified core cache may retain the payload: do not book speculative savings.
      if (!info || pinned.has(at)) { resident += Math.max(bytes, VIEW_BYTES); pinnedBytes += bytes; }
      else resident += VIEW_BYTES;
    } else resident += bytes;
    if ((at & 255) === 255) yield;
  }
  const after = capability?.cacheInfo?.();
  if (info && (!after || after.derivedMessages !== info.derivedMessages || after.derivedNodes !== info.derivedNodes
    || after.derivedGeneration !== info.derivedGeneration || after.contentGeneration !== info.contentGeneration
    || after.projectedMessages !== info.projectedMessages || !after.derivedExact || !after.projectedExact)) {
    record.residentBytes = record.originalBytes + lazy * VIEW_BYTES;
    record.cacheStateKnown = false;
    record.coldCacheKnown = false;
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
  const keep = types === '*' ? null : new Set(types);
  let total = 0;
  for (let at = 0; at < record.measuredTo; at++) {
    if (!valid()) return record.residentBytes;
    const releasable = at < from && (keep === null || keep.has(record.eventTypes[at]));
    const pinned = record.projectedPins.has(at) || (!dropDerived && record.pinned.has(at));
    total += releasable && !pinned ? VIEW_BYTES : Math.max(record.weights[at], releasable ? VIEW_BYTES : 0);
    if ((at & 255) === 255) yield;
  }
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
