/** Optional aggregate-only diagnostics. The bridge owns all clocks and retained metrics. */
const METRICS = Symbol.for('@local/dsh-load-diagnostics.metrics');

/** Run business code exactly once, even when bridge lookup or metric recording fails. */
export function measureSync(stage, operation, bytes = 0) {
  let bridge, endMetric, token;
  try {
    bridge = globalThis[METRICS];
    const beginMetric = bridge?.beginMetric;
    endMetric = bridge?.endMetric;
    if (typeof beginMetric === 'function' && typeof endMetric === 'function') {
      token = beginMetric.call(bridge, stage, bytes);
    } else {
      endMetric = null;
    }
  } catch {
    endMetric = null;
  }

  let failed = false;
  try {
    return operation();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (endMetric !== null && endMetric !== undefined) {
      try { endMetric.call(bridge, token, failed); } catch { /* Diagnostics cannot affect a read. */ }
    }
  }
}

/** Only fixed stage names and numeric counts cross the optional bridge. */
export function count(stage, n = 1) {
  try {
    const bridge = globalThis[METRICS];
    const record = bridge?.count;
    if (typeof record === 'function') record.call(bridge, stage, n);
  } catch { /* Diagnostics cannot affect a read. */ }
}
