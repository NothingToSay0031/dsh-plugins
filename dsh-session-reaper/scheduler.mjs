/** One effect-owned, cancellable cooperative worker; no overlapping scans or async index leases. */
import { performance } from 'node:perf_hooks';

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
