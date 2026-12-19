/** Coalesce simultaneous cold observations through the Host's own prepared cache. */
import { types } from 'node:util';

const own = (obj, key) => Object.getOwnPropertyDescriptor(obj, key)?.value;
function matches(reader, key, fragments) {
  const fn = own(Object.getPrototypeOf(reader), key);
  if (typeof fn !== 'function' || Object.hasOwn(reader, key) || reader[key] !== fn) return false;
  const source = Function.prototype.toString.call(fn);
  return fragments.every(s => source.includes(s));
}

/** A waiter never borrows another caller's lease, data, revision or error.
 * Its native read runs after the first preparation, including its own stat,
 * live-owner recheck, projections and cancellation mapping. An independent
 * deadline also allows recovery from a stalled or reentrant persistence call.
 */
export function installSwitchReads(query) {
  try {
    const reader = query && own(query, '_observations');
    if (!reader || types.isProxy(reader) || !Object.isExtensible(reader)
      || !Number.isSafeInteger(reader.cacheCapacity) || reader.cacheCapacity < 1
      || !(reader.cache instanceof Map) || typeof reader.ctx?.get !== 'function'
      || !matches(reader, 'read', ['throwIfObservationAborted(signal)', 'this.ctx.sessions.get(sessionId)',
        'this.statSource(persistence, sessionId, signal)', 'this.cachedEntry(persistence.identity, sessionId, snapshot.revision)',
        'this.loadSource(sessionId, signal)', 'this.store(sessionId, entry)', 'this.preparedLease(sessionId, entry, projections)'])
      || !matches(reader, 'store', ['this.cache.set(sessionId, entry)', 'this.evictPastCapacity(entry)'])
      || !matches(reader, 'cachedEntry', ['cached.persistenceIdentity !== persistenceIdentity', 'cached.revision !== revision'])) return null;

    const original = reader.read;
    const pending = new Map();
    const stats = { cold: 0, waited: 0, timedOut: 0, cancelled: 0 };
    let active = true;

    function release(id, first) {
      if (pending.get(id) === first) pending.delete(id);
      for (const wake of first.waiters) wake();
    }
    async function read(id, options) {
      if (!active || this !== reader || typeof id !== 'string' || !id || reader.cache.has(id)
        || options?.signal?.aborted || reader.ctx.sessions.get(id) !== undefined) {
        return original.call(this, id, options);
      }
      const identity = reader.ctx.get('sessionPersistence')?.identity;
      if (typeof identity !== 'symbol') return original.call(this, id, options);
      const first = pending.get(id);
      if (!first) {
        const result = original.call(this, id, options);
        const ticket = { identity, waiters: new Set() };
        pending.set(id, ticket);
        stats.cold++;
        return result.finally(() => release(id, ticket));
      }
      const signal = options?.signal;
      if (identity !== first.identity || (signal && !(signal instanceof AbortSignal))) return original.call(this, id, options);
      stats.waited++;
      return new Promise(resolve => {
        function wake() {
          if (!first.waiters.delete(wake)) return;
          clearTimeout(timer);
          signal?.removeEventListener('abort', wake);
          if (signal?.aborted) stats.cancelled++;
          resolve();
        }
        const timer = setTimeout(() => {
          stats.timedOut += first.waiters.size;
          release(id, first);
        }, 1000);
        first.waiters.add(wake);
        signal?.addEventListener('abort', wake, { once: true });
      }).then(() => original.call(reader, id, options));
    }

    Object.defineProperty(reader, 'read', { value: read, configurable: true, writable: true });
    function stop() {
      active = false;
      if (own(reader, 'read') === read) delete reader.read;
      for (const [id, first] of pending) release(id, first);
    }
    stop.stats = stats;
    return stop;
  } catch { return null; }
}
