/** Keep the native catalog, permissions, pending writes and file revision checks. */
import { lstat } from 'node:fs/promises';
import { types } from 'node:util';
import { probeBoundedPersistence } from './bounded-persistence.mjs';

const own = (object, key) => Object.getOwnPropertyDescriptor(object, key)?.value;
const target = service => service?.[Symbol.for('cordis.original')] ?? service;
// A replacement plugin may reuse hints only while the exact native header
// table is still alive. No strong reference to the service or its headers.
const hints = globalThis[Symbol.for('dsh-session-reaper.list-hints.v1')] ??= new WeakMap();
function supported(p) {
  if (!p || types.isProxy(p) || !probeBoundedPersistence(p) || !(p.listedHeaders instanceof Map)
    || typeof p.listLimit !== 'function' || !Number.isSafeInteger(p.listLimit.concurrency)) return false;
  const routes = {
    list: ['this.tracker.pendingEntries()', 'this.listArtifacts(signal)'],
    listArtifacts: ['this.listCheckedGenerations(signal)', 'this.listedHeaders = listed', 'memo.revision === revision'],
    listCheckedGenerations: ['this.rootEncodingCheck', 'this.checkRootEncoding()', 'this.listGenerations(signal)'],
    listGenerations: ['this.mapSessionDirectories(', 'this.resolveGenerationInDirectory(dir, signal)'],
    mapSessionDirectories: ['this.listLimit', 'this.listProjectDirs(signal)', 'this.listSessionDirs(project, signal)'],
    findLog: ['this.listProjectDirs(signal)', 'this.rejectLegacyFlatArtifact(project, id, signal)',
      'join(project, encodeSegment(id))', 'this.resolveGenerationInDirectory(dir, signal)', 'matches.length > 1', 'return matches[0]'],
    resolveGenerationInDirectory: ['readdir(dir,', 'this.oppositeCompression()', 'latestGeneration(dir, entries, this.compression)'],
  };
  for (const [key, parts] of Object.entries(routes)) {
    const fn = own(Object.getPrototypeOf(p), key);
    if (Object.hasOwn(p, key) || typeof fn !== 'function' || p[key] !== fn) return false;
    const src = Function.prototype.toString.call(fn);
    if (!parts.every(part => src.includes(part))) return false;
  }
  return true;
}

async function stamp(dir) {
  try {
    const s = await lstat(dir, { bigint: true });
    if (s.isDirectory() && s.ino && s.mtimeNs && s.ctimeNs) return `${s.dev}:${s.ino}:${s.mtimeNs}:${s.ctimeNs}`;
  } catch { /* Delegate disappearance or permission errors to native enumeration. */ }
}

export function installDirectory(p, record = () => {}) {
  if (!supported(p)) return null;
  const { list, findLog, listArtifacts, resolveGenerationInDirectory: resolve } = p;
  const stats = { lists: 0, hits: 0, scans: 0, lookups: 0, lookupMs: 0 };
  const concurrency = p.listLimit.concurrency;
  let active = true, memo = hints.get(p.listedHeaders) ?? new Map(), generation = 0;
  let warming, requested = false;
  // Only tune the shipped default. This is the backend's shared limiter, so
  // overlapping listings cannot each consume another full set of workers.
  const tune = concurrency === 3 && typeof Object.getOwnPropertyDescriptor(p.listLimit, 'concurrency')?.set === 'function';
  const width = tune ? 12 : Math.min(12, concurrency);
  const wrappers = {
    async list(options) {
      const start = performance.now(), report = { hits: 0 };
      if (!active || target(this) !== p) return list.call(this, options);
      requested = true;
      // Wait only for the speculative work, never serve its snapshot. The real
      // pull must observe pending writes and newly created directories afresh.
      if (warming) await waitForWarmup(warming.promise, options?.signal);
      options?.signal?.throwIfAborted();
      if (!active) return list.call(this, options);
      // Scope this optimization to list() itself. Internal migration and
      // historical-dependency reads must never take the shortcut.
      const rows = await list.call(Object.create(p, {
        listArtifacts: { value: signal => readArtifacts(signal, report) },
      }), options);
      if (active) {
        stats.lists++;
        const elapsedMs = performance.now() - start;
        if (stats.lists <= 3 || elapsedMs >= 500) {
          try { record({ event: 'directory-list', count: rows.length, elapsedMs, reusedDirs: report.hits }); } catch {}
        }
      }
      return rows;
    },
    async findLog(id, signal) {
      if (!active || target(this) !== p || width === 1) return findLog.call(this, id, signal);
      const start = performance.now();
      const projects = await p.listProjectDirs(signal);
      const matches = [];
      // Use the unmodified code per project, including both legacy spellings,
      // segment encoding and opposite-format rejection. Preserve error order.
      for (let i = 0; i < projects.length; i += width) {
        signal?.throwIfAborted();
        const results = await Promise.allSettled(projects.slice(i, i + width).map(project => {
          const scope = Object.create(p, { listProjectDirs: { value: () => [project] } });
          return findLog.call(scope, id, signal);
        }));
        for (const result of results) {
          if (result.status === 'rejected') throw result.reason;
          if (result.value !== undefined) matches.push(result.value);
        }
      }
      signal?.throwIfAborted();
      stats.lookups++; stats.lookupMs += performance.now() - start;
      if (matches.length > 1) throw new Error(`duplicate JSONL session id "${id}" appears in multiple project directories`);
      return matches[0];
    },
  };
  async function readArtifacts(signal, report) {
    // Direct opens, historical corpus checks and the initial root encoding
    // check always enumerate normally.
    const ownGeneration = ++generation, previous = memo, next = new Map();
    const initial = p.rootEncodingCheck === undefined;
    let published;
    const scope = Object.create(p, {
      rootEncodingCheck: { get: () => p.rootEncodingCheck, set: value => { p.rootEncodingCheck = value; } },
      listedHeaders: { get: () => p.listedHeaders, set: value => { published = p.listedHeaders = value; } },
      resolveGenerationInDirectory: { value: async (dir, cancel) => {
        cancel?.throwIfAborted();
        const before = await stamp(dir);
        cancel?.throwIfAborted();
        const cached = previous.get(dir);
        if (!initial && before && cached?.stamp === before && cached.expires > performance.now()) {
          if (next.size < 32000) next.set(dir, cached);
          stats.hits++; report.hits++;
          return cached.source;
        }
        stats.scans++;
        const source = await resolve.call(p, dir, cancel);
        if (before && source && before === await stamp(dir) && next.size < 32000) {
          next.set(dir, { stamp: before, source, expires: performance.now() + 60000 });
        }
        return source;
      } },
    });
    const result = await listArtifacts.call(scope, signal);
    if (active && generation === ownGeneration && published === p.listedHeaders) {
      memo = next;
      hints.set(published, next);
    }
    return result;
  }
  function stop() {
    if (!active) return;
    active = false; memo = new Map();
    warming?.controller.abort();
    for (const [key, fn] of Object.entries(wrappers)) if (own(p, key) === fn) delete p[key];
    if (tune && p.listLimit.concurrency === width) p.listLimit.concurrency = concurrency;
  }
  try {
    if (tune) p.listLimit.concurrency = width;
    for (const [key, value] of Object.entries(wrappers)) Object.defineProperty(p, key, { value, configurable: true, writable: true });
  } catch { stop(); return null; }
  stop.stats = stats;
  stop.preload = () => {
    if (!active || requested || warming || memo.size || p.listedHeaders.size) return;
    const controller = new AbortController(), start = performance.now();
    const task = { controller };
    warming = task;
    task.promise = readArtifacts(controller.signal, { hits: 0 }).then(result => {
      if (active) record({ event: 'directory-warmup', count: result.artifacts.length, elapsedMs: performance.now() - start });
    }).catch(() => { /* Actual pull retries natively and owns any errors. */ }).finally(() => { warming = null; });
    return task.promise;
  };
  return stop;
}

async function waitForWarmup(promise, signal) {
  if (!signal) return promise;
  signal?.throwIfAborted();
  let wake;
  try {
    await Promise.race([promise, new Promise(resolve => {
      wake = resolve;
      signal?.addEventListener('abort', wake, { once: true });
    })]);
  } finally { signal?.removeEventListener('abort', wake); }
}
