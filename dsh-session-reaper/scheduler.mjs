/** One effect-owned, cancellable cooperative worker; no overlapping scans or async index leases. */
import { performance } from 'node:perf_hooks';
import { AsyncLocalStorage } from 'node:async_hooks';

// One FIFO for history work. An open already holding the slot can enter its
// own decoder. A detached continuation cannot reuse a completed owner's slot.
export function createHistoryQueue() {
  const pending = [], scope = new AsyncLocalStorage();
  const stats = { active: null, queued: 0, peakQueued: 0, cancelled: 0, completed: 0, waitMs: 0 };
  let owner;
  function start() {
    if (owner || !pending.length) return;
    const item = pending.shift();
    item.signal?.removeEventListener('abort', item.cancel);
    stats.queued = pending.length;
    stats.active = item.kind;
    stats.waitMs += performance.now() - item.since;
    owner = {};
    scope.run(owner, async () => {
      try {
        item.signal?.throwIfAborted();
        item.resolve(await item.run());
        stats.completed++;
      } catch (error) { item.reject(error); }
      finally {
        stats.active = null;
        owner = undefined;
        // Let the caller consume the result before the next history allocates.
        setImmediate(start);
      }
    });
  }
  return { stats, run(kind, signal, run) {
    if (owner && scope.getStore() === owner && kind === 'decode') return run();
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const item = { kind, signal, run, resolve, reject, since: performance.now(), cancel() {
        const index = pending.indexOf(item);
        if (index < 0) return;
        pending.splice(index, 1);
        stats.queued = pending.length;
        stats.cancelled++;
        reject(signal.reason);
      } };
      pending.push(item);
      signal?.addEventListener('abort', item.cancel, { once: true });
      start();
      stats.queued = pending.length;
      stats.peakQueued = Math.max(stats.peakQueued, stats.queued);
    });
  } };
}

export function createSliceRunner({ budgetMs = 8, maxSteps = 64, current = () => true,
  now = () => performance.now(), schedule = setImmediate, unschedule = clearImmediate,
  onDone = () => {}, onError = () => {} } = {}) {
  let iterator = null, scheduled = null, closed = false, stats = null;
  function cancel() {
    if (scheduled !== null) unschedule(scheduled);
    scheduled = null;
    const previous = iterator;
    iterator = null;
    try { previous?.return?.(); } catch { /* cancellation cannot escape a Host callback */ }
  }
  function pump() {
    scheduled = null;
    if (closed || !current()) { cancel(); return; }
    const started = now();
    let previous = started;
    let complete = false, result, failure;
    try {
      for (let steps = 0; steps < maxSteps; steps++) {
        if (closed || !current()) { cancel(); return; }
        const next = iterator.next();
        const end = now();
        if (end - previous > stats.maxStepMs) {
          stats.maxStepMs = end - previous;
          stats.maxStepStage = next.done ? 'finish' : typeof next.value === 'string' ? next.value : 'other';
        }
        previous = end;
        if (next.done) { complete = true; result = next.value; break; }
        if (end - started >= budgetMs) break;
      }
    } catch (error) { failure = error; complete = true; }
    const elapsed = now() - started;
    stats.slices++;
    stats.workMs += elapsed;
    stats.maxSliceMs = Math.max(stats.maxSliceMs, elapsed);
    if (elapsed > budgetMs) stats.overruns++;
    if (complete) {
      iterator = null;
      const summary = { ...stats, wallMs: now() - stats.started };
      delete summary.started;
      try { if (failure) onError(failure, summary); else onDone(result, summary); } catch { /* reporting is nonfatal */ }
    } else scheduled = schedule(pump);
  }
  return {
    start(factory) {
      if (closed || iterator !== null || !current()) return false;
      stats = { started: now(), slices: 0, workMs: 0, maxSliceMs: 0, maxStepMs: 0, maxStepStage: null, overruns: 0 };
      try { iterator = factory(); scheduled = schedule(pump); }
      catch (error) { cancel(); try { onError(error, stats); } catch {} return false; }
      return true;
    },
    get running() { return iterator !== null; },
    workMs() { return stats?.workMs ?? 0; },
    cancel,
    close() { closed = true; cancel(); },
  };
}
