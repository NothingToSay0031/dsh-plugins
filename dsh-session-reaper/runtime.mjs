/** Post-open residency governance. Disk logs are never mutated and every index lease is synchronous. */
import fs from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createLedger, updateLedger, refreshResidency, tailWindow, planGlobalBudget, coldResidency, noteSubstitution } from './budget.mjs';
import { createHistoryQueue, createSliceRunner } from './scheduler.mjs';
import { createLogIndexPool, createRetiredIndexCache } from './index-pool.mjs';
import { clearHydration, createTelemetryWriter, hydrationStats, makeEventGuard, setHydrationLimit, substituteLog, surfaceFloor } from './lazy.mjs';
import { resolveLegacySession, residencyFor, verifyDerivedCacheSession } from './residency.mjs';
import { verifyDataSession } from './sessiondata-residency.mjs';
import { installHistoryOpens, installLazyOpen } from './lazy-open.mjs';
import { installForkCompat } from './fork-compat.mjs';
import { installDataForkCompat } from './data-fork-compat.mjs';
import { installBoundedPersistence } from './bounded-persistence.mjs';
import { createForkSeedHandler } from './fork-residency.mjs';
import { installRestoreWarmup } from './state-warmup.mjs';
import { installDirectory } from './directory.mjs';
import { installSwitchReads } from './switch-history.mjs';

const KEY = Symbol.for('dsh-session-reaper.governor.v1');
const original = service => service?.[Symbol.for('cordis.original')] ?? service;
const mb = bytes => Math.round(bytes / 104857.6) / 10;
const own = (object, key) => Object.getOwnPropertyDescriptor(object, key)?.value;

/** Synchronous read-only file lookup once per Session lifecycle, not every scan pass. */
function logFileFor(id, override) {
  if (override) return fs.existsSync(override) ? override : null;
  if (!id || id.includes('/') || id.includes('\\') || id === '.' || id === '..') return null;
  const root = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'sessions');
  try {
    for (const group of fs.readdirSync(root, { withFileTypes: true })) {
      if (!group.isDirectory()) continue;
      const file = join(root, group.name, id, 'session.v4.jsonl.zstd');
      if (fs.existsSync(file)) return file;
    }
  } catch { /* no persisted file means no reclamation */ }
  return null;
}

function vocabulary() {
  const guard = { known: null, adopt: null, resolved: false };
  try {
    const anchor = process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, 'package.json')
      : isAbsolute(process.argv[1] ?? '') ? process.argv[1] : null;
    if (!anchor) return guard;
    const require = createRequire(anchor);
    const module = require('@deepseek-ai/dsh-session');
    guard.known = module.KNOWN_SESSION_EVENT_TYPES;
    guard.adopt = module.adoptSessionEvent;
    guard.resolved = !!guard.known && typeof guard.adopt === 'function';
    guard.catalog = require('@deepseek-ai/dsh-session-format-catalog').sessionFormatCatalog;
    guard.validateStoredEvents = require('@deepseek-ai/dsh-session-persistence').validateStoredEvents;
  } catch { /* unchanged eager open remains available */ }
  return guard;
}

export function applyGovernor(ctx, cfg, { version = '', Session = resolveLegacySession(),
  now = Date.now, usage = process.memoryUsage, locateLog = logFileFor, runnerOptions = {} } = {}) {
  const sessions = original(ctx.sessions);
  const previous = sessions[KEY];
  previous?.stop?.();
  // Also silence the pre-governor scheduler during upgrades, without invalidating any old getter.
  if (globalThis.__dshSessionReaper) globalThis.__dshSessionReaper.active = -1;
  const token = {};
  let stopped = false, ticks = 0, skippedTicks = 0, budgetActive = false;
  let agents;
  try { agents = original(ctx.get('agents')); } catch {}
  const records = new Map();
  const handles = new WeakMap();
  const hot = new Map();
  const getAgent = id => {
    try { agents ??= original(ctx.get('agents')); return agents?.get(id); }
    catch { return undefined; }
  };
  const getLive = id => { try { return sessions.get(id); } catch { return undefined; } };
  const current = () => !stopped && sessions[KEY]?.token === token;
  const root = process.env.DSH_HOME || join(homedir(), '.dsh');
  const logFile = cfg.logFile || join(root, 'logs', 'session-reaper.jsonl');
  const indexDir = cfg.indexCacheDir || join(root, 'cache', 'session-reaper-index');
  const writer = createTelemetryWriter(logFile);
  const boot = randomUUID().slice(0, 8);
  const record = row => { void writer({ boot, version, ...row }); };
  let lastWarning = 0;
  function warn(message) {
    if (lastWarning && now() - lastWarning < 300000) return;
    lastWarning = now();
    try { ctx.logger.warn(`session-reaper: ${message}`); } catch {}
  }
  const retiredKey = Symbol.for('dsh-session-reaper.retired-reader.v2');
  const retired = sessions[retiredKey] ??= createRetiredIndexCache();
  const pool = createLogIndexPool({ maxEntries: cfg.indexCacheSize, maxBytes: cfg.indexCacheMB * 1048576, retiredCache: retired });
  const guard = vocabulary();
  let dataService, persistence;
  try { dataService = original(ctx.get('sessionData')); } catch {}
  try { persistence = original(ctx.get('sessionPersistence')); } catch {}
  const dataBacked = verifyDataSession(Session);
  const uninstallBounded = persistence && !cfg.dryRun ? installBoundedPersistence(persistence, {
    sliceBudgetMs: cfg.sliceBudgetMs, eventsPerSlice: cfg.eventsPerSlice }) : null;
  let uninstallDirectory, uninstallSwitch;
  if (!cfg.dryRun) {
    try { uninstallDirectory = installDirectory(persistence, row => { if (current()) record(row); }); } catch {}
    try {
      if (ctx.inject) ctx.inject(['sessionQuery'], child => {
        if (stopped) return;
        const stop = installSwitchReads(original(child.get('sessionQuery')));
        if (stop) {
          uninstallSwitch = stop;
          child.effect(() => () => { stop(); if (uninstallSwitch === stop) uninstallSwitch = null; });
        }
      });
      else uninstallSwitch = installSwitchReads(original(ctx.get('sessionQuery')));
    } catch {}
  }
  setHydrationLimit(cfg.hydrationCacheSize, cfg.hydrationCacheMB * 1048576);
  let uninstallLazyOpen = null, uninstallHistoryOpens;
  const history = createHistoryQueue();
  const handlesByFile = new Map();
  const forkSeeds = dataService && !cfg.dryRun ? createForkSeedHandler({ service: dataService,
    sessions, persistence, cfg, pool, handleForFile, record, usage, history }) : null;
  const uninstallForkCompat = dataService ? installDataForkCompat(dataService, { seedHandler: forkSeeds }) : installForkCompat(sessions, { Session });
  const uninstallWarmup = forkSeeds && uninstallForkCompat && forkSeeds.stats.sliced
    ? installRestoreWarmup(dataService, cfg, current, record) : null;
  if (uninstallBounded && forkSeeds && uninstallForkCompat) {
    uninstallLazyOpen = installLazyOpen({ ctx, cfg, pool, handleForFile, record, guard, history });
    if (uninstallLazyOpen) uninstallHistoryOpens = installHistoryOpens(dataService, persistence, cfg, history);
  }
  // New stores have no fork method: absence is no longer evidence of compatibility.
  // Offline fake stores without a data service retain their explicit test-only route.
  const forkReady = typeof uninstallForkCompat === 'function'
    || (!dataService && !dataBacked && typeof sessions.fork !== 'function');
  function handleForFile(file, id) {
    let handle = handlesByFile.get(file);
    if (!handle || pool.isInvalid(handle)) {
      handle = pool.createHandle(file, { cacheFile: join(indexDir, `${id}.idx`), validate: makeEventGuard(guard, file), chunkBytes: 256 * 1024 });
      handlesByFile.set(file, handle);
      // Idle handles own no payloads or tables; bound even failed-open metadata lookups.
      while (handlesByFile.size > 256) handlesByFile.delete(handlesByFile.keys().next().value);
    }
    return handle;
  }
  function handleFor(session) {
    let handle = handles.get(session);
    if (handle && !pool.isInvalid(handle)) return handle;
    const file = locateLog(String(session.id), cfg.lazyLogFile);
    if (!file) return null;
    handle = handleForFile(file, String(session.id));
    handles.set(session, handle);
    return handle;
  }
  function seen(session, opened = true) {
    const id = String(session.id);
    let entry = records.get(id);
    if (!entry || entry.ref.deref() !== session) {
      entry = createLedger(session, now(), opened);
      records.set(id, entry);
      if (uninstallForkCompat) forkSeeds?.bind(session);
    }
    return entry;
  }
  function activity(session) {
    if (!session || !Array.isArray(own(session, 'log'))) return;
    const entry = seen(session);
    entry.lastActivity = now();
    entry.revision++;
  }
  const listeners = [];
  function on(name, listener) {
    const disposer = ctx.on(name, (...args) => {
      if (!current()) return;
      try { return listener(...args); } catch (error) { record({ event: 'observer-error', hook: name, error: String(error?.message ?? error) }); }
    });
    listeners.push(disposer);
  }
  const initial = sessions.list();
  for (const session of initial) if (Array.isArray(own(session, 'log'))) seen(session, false);
  on('session/created', session => { if (Array.isArray(own(session, 'log'))) seen(session); });
  on('session/disposed', session => {
    const id = String(session.id);
    forkSeeds?.unbind(session);
    if (records.get(id)?.ref.deref() === session) records.delete(id);
    hot.delete(id);
    // Handles already held by lazy events stay readable; the lookup cache need not retain them.
    const handle = handles.get(session);
    if (handle && handlesByFile.get(handle.file) === handle) handlesByFile.delete(handle.file);
  });
  on('session/event', (session) => activity(session));
  on('agent/status', ({ agent }) => {
    const session = getLive(String(agent.id));
    if (session) activity(session);
  });

  function protection(entry, session) {
    const time = now();
    const handle = handles.get(session);
    const oldOwner = entry.logRef.deref()?.[0]?.__owner;
    const readAt = Math.max(handle?.lastReadAt ?? 0, oldOwner?.lastReadAt ?? 0, hot.get(entry.id) ?? 0);
    if (readAt > entry.lastActivity) entry.lastActivity = readAt;
    const agent = getAgent(entry.id);
    let running = false, phaseKnown = true, archiveRunning = false;
    if (agent) {
      // Idle status also covers maintenance in this installed loop. Do not seize that phase.
      const phase = own(agent, 'phase');
      running = agent.status !== 'idle' || (phase !== undefined && phase?.kind !== 'idle');
      phaseKnown = agent.status === 'idle' || agent.status === 'running';
      archiveRunning = agent.status === 'running' && phase?.kind === 'running';
    }
    const protectedUntil = Math.max(entry.openedAt, readAt) + cfg.hotWindowMs;
    return { running, archiveRunning: archiveRunning && protectedUntil <= time,
      protected: running || !phaseKnown || protectedUntil > time,
      cold: !running && time - entry.lastActivity >= cfg.coldAfterMs, readAt, protectedUntil };
  }

  function valid(entry, session, log) {
    return current() && !!session && Array.isArray(log) && entry.ref.deref() === session
      && getLive(entry.id) === session && own(session, 'log') === log;
  }

  function* reapOne(entry, row, cold, cycle) {
    const session = entry.ref.deref();
    if (!session) return { ...row, mode: 'gone' };
    const log = own(session, 'log');
    const cap = residencyFor(session, Session);
    if (!cap || !forkReady) return { ...row, mode: 'residency-api-required', forkCompatible: forkReady };
    if (persistence && !cfg.dryRun && !uninstallBounded) return { ...row, mode: 'persistence-api-required' };
    const state = protection(entry, session);
    const boundary = state.archiveRunning ? cap.archiveBoundary?.(log, cfg.keepLastEvents) : null;
    const active = state.protected && Number.isInteger(row.activeFrom) && !!boundary;
    if (entry.logRef.deref() !== log || (active
      ? log.length < row.events || log[row.events - 1] !== row.archiveAnchor?.deref()
      : log.length !== row.events || entry.revision !== row.revision)) return { ...row, mode: 'changed' };
    if (state.protected && !active) return { ...row, mode: state.running ? 'active' : 'hot' };
    cold = !active && cold && state.cold;
    const keepFrom = active ? Math.min(row.activeFrom, boundary.from) : cold ? row.coldFrom : row.warmFrom;
    if (cfg.dryRun) return { ...row, keepFrom, mode: 'dry-run' };
    if (keepFrom <= 0 || (entry.decidedThrough >= keepFrom
      && !(cold && cfg.dropDerived && cap.cacheInfo?.()?.derivedMessages > 0))) {
      return { ...row, keepFrom, mode: 'resident' };
    }
    const handle = handleFor(session);
    if (!handle) return { ...row, keepFrom, mode: 'lazy-unavailable' };
    if (!pool.has(handle)) {
      if (!fs.existsSync(handle.options.cacheFile)) {
        if (cycle.coldScans >= cfg.indexBuildsPerTick) return { ...row, keepFrom, mode: 'index-deferred' };
        cycle.coldScans++;
      }
    }
    const beforeResident = entry.residentBytes;
    const counters = { touched: 0, pending: 0, failures: 0, scanned: 0, droppedDerived: 0 };
    const replaceEvent = (seq, previous, view) => {
      if (!cap.replace(seq, previous, view)) return false;
      noteSubstitution(entry, seq, previous);
      return true;
    };
    let cursor = Math.min(entry.decidedThrough, keepFrom), retry = keepFrom;
    let indexComplete = false, scanBlocked = false;
    const revision = entry.revision;
    const seq = log.length, anchor = log[seq - 1];
    let activeBoundary = boundary;
    const unchanged = () => {
      if (!valid(entry, session, log)) return false;
      const latest = protection(entry, session);
      if (!active) return log.length === seq && entry.revision === revision && !latest.protected;
      if (!latest.archiveRunning || log.length < seq || log[seq - 1] !== anchor) return false;
      // A growing log alone is not permission: revalidate the authoritative current surface/cache
      // seam before EVERY synchronous slice. Pending replacements/projections fail closed.
      activeBoundary = cap.archiveBoundary?.(log, cfg.keepLastEvents);
      return !!activeBoundary && activeBoundary.from >= keepFrom;
    };
    // One index.advance per yielded operation, no lease crosses a yield or an await.
    for (let scans = 0; scans < cfg.indexSlicesPerSession; scans++) {
      if (runner.workMs() >= cfg.maxCycleWorkMs) return { ...row, ...counters, mode: 'work-deferred' };
      if (!unchanged()) return { ...row, ...counters, mode: 'changed' };
      const status = pool.use(handle, index => {
        const scan = index.scanState();
        if (scan === 'rewound') { pool.invalidate(handle); return 'rewound'; }
        if (scan === 'advance') {
          const result = index.advance(Math.min(cfg.indexBudgetMs, cfg.sliceBudgetMs));
          scanBlocked = result.blocked;
        }
        indexComplete = index.complete;
        return indexComplete || scanBlocked ? 'ready' : 'indexing';
      });
      yield 'index';
      if (status === 'rewound') { entry.decidedThrough = 0; handles.delete(session); return { ...row, mode: 'index-rewound' }; }
      if (status === 'ready') break;
    }
    if (!indexComplete && !scanBlocked) {
      entry.lastReapAt = now();
      pool.use(handle, index => index.saveCache());
      return { ...row, ...counters, keepFrom, mode: 'indexing' };
    }
    // Both the decoded-log handoff memo and a write-open handle's primed prefix
    // can retain opened events. Release only a verified unchanged durable prefix.
    const storageResidency = uninstallBounded?.releaseResidency?.(entry.id);
    if (storageResidency?.primedRetained) return { ...row, keepFrom, mode: 'persistence-retained', storageResidency };
    yield 'storage';
    while (cursor < keepFrom) {
      if (runner.workMs() >= cfg.maxCycleWorkMs) break;
      if (!unchanged()) {
        entry.decidedThrough = Math.min(retry, cursor);
        return { ...row, ...counters, keepFrom, mode: 'changed' };
      }
      const end = Math.min(cursor + cfg.eventsPerSlice, keepFrom);
      pool.use(handle, index => {
        const output = substituteLog(log, index, { from: cursor, keepFrom: end,
          types: cfg.types, hydrate: handle.hydrate, replaceEvent,
          skipSeq: active ? activeBoundary.head : -1 });
        // A successful batch returns its end, not a retry point. Latching that end would keep
        // rescanning the first batch forever instead of advancing across quota-limited cycles.
        if (output.decidedThrough < end) retry = Math.min(retry, output.decidedThrough);
        counters.touched += output.substituted;
        counters.pending += output.pending;
        counters.failures += output.failures;
        counters.scanned += output.scanned;
      });
      // Drop only after a complete synchronous batch. No async reader can interleave this commit.
      if (cold && cfg.dropDerived && cap.cacheInfo?.()?.derivedMessages > 0
        && cap.dropDerived?.(log, seq)) counters.droppedDerived++;
      cycle.scannedBytes += entry.prefix[end] - entry.prefix[cursor];
      cursor = end;
      entry.decidedThrough = Math.min(retry, cursor);
      yield 'substitute';
      if (cycle.scannedBytes >= cfg.maxReapMBPerCycle * 1048576) break;
    }
    // A reader can refill a derived cache without appending. Re-drop it when this cold pass sees it.
    if (cold && cfg.dropDerived && valid(entry, session, log) && !protection(entry, session).protected
      && cap.cacheInfo?.()?.derivedMessages > 0 && cap.dropDerived?.(log, seq)) counters.droppedDerived++;
    const refreshed = valid(entry, session, log) && (yield* refreshResidency(entry, session, cap,
      () => valid(entry, session, log) && (active
        ? log.length >= seq && log[seq - 1] === anchor : entry.revision === revision && log.length === seq)));
    if (!refreshed) { entry.cacheStateKnown = false; entry.cacheSignature = null; }
    pool.use(handle, index => index.saveCache());
    entry.lastReapAt = now();
    return { ...row, keepFrom, ...counters, mode: active ? 'active-archive' : 'lazy', coldBudget: cold,
      storageResidency,
      estimatedReductionMB: refreshed ? mb(Math.max(0, beforeResident - entry.residentBytes)) : 0,
      floorTrimmed: row.floor !== null && keepFrom > row.floor,
      residentMB: mb(entry.residentBytes), pinnedMB: mb(entry.pinnedBytes), cacheKnown: entry.cacheStateKnown };
  }

  function* cycle() {
    const started = now(), before = usage();
    const pressure = before.heapUsed >= cfg.pressureMB * 1048576;
    const rows = [], live = sessions.list(), liveIds = new Set(live.map(session => String(session.id)));
    // Rotate measurement start so a large backlog cannot starve later sessions under the work cap.
    const offset = live.length ? (ticks - 1) % live.length : 0;
    const ordered = [...live.slice(offset), ...live.slice(0, offset)];
    for (const id of records.keys()) if (!liveIds.has(id)) { records.delete(id); hot.delete(id); }
    for (const session of ordered) {
      if (!current()) return;
      if (runner.workMs() >= cfg.maxCycleWorkMs) break;
      const log = own(session, 'log');
      if (!Array.isArray(log)) { rows.push({ id: String(session.id), mode: 'residency-api-required', residentBytes: 0 }); continue; }
      const entry = seen(session, false);
      if (entry.logRef.deref() !== log) { entry.openedAt = now(); entry.lastActivity = now(); entry.revision++; }
      const revision = entry.revision, length = log.length, anchor = log[length - 1];
      const cap = residencyFor(session, Session);
      const appendSafe = typeof cap?.archiveBoundary === 'function' && protection(entry, session).archiveRunning;
      // Measurements are read-only; verified append growth does not invalidate the measured prefix.
      // Per-event identity checks remain in updateLedger, and final completeness still checks the tail.
      const check = () => valid(entry, session, log) && (appendSafe
        ? log.length >= length && log[length - 1] === anchor : entry.revision === revision && log.length === length)
        && runner.workMs() < cfg.maxCycleWorkMs;
      if (!(yield* updateLedger(entry, session, check))) continue;
      const state = protection(entry, session);
      let floor = null;
      try {
        const nodes = session.surface.nodes;
        const head = nodes.length > 1 ? own(log[nodes[0]], 'type') : null;
        floor = surfaceFloor(nodes, head === 'system/message');
      } catch { /* removed projection: fixed tail is still usable */ }
      if (!(yield* refreshResidency(entry, session, cap, check))) continue;
      const tailFrom = Math.max(0, entry.measuredTo - cfg.keepLastEvents);
      const capped = floor === null ? tailFrom : Math.max(floor, entry.measuredTo - cfg.floorMaxEvents, 0);
      const warmStart = Math.min(tailFrom, capped);
      const warm = tailWindow(entry, entry.measuredTo - warmStart, cfg.keepLastMB * 1048576);
      const cold = tailWindow(entry, cfg.coldKeepLastEvents, cfg.coldKeepLastMB * 1048576);
      const coldBytes = entry.residentBytes;
      const archive = state.archiveRunning ? cap?.archiveBoundary?.(log, cfg.keepLastEvents) : null;
      if (!check()) continue;
      rows.push({ id: entry.id, events: length, revision, residentBytes: entry.residentBytes,
        activeFrom: archive ? Math.min(archive.from, Math.max(0, length - cfg.keepLastEvents)) : null,
        archiveAnchor: appendSafe && anchor ? new WeakRef(anchor) : null,
        residentMB: mb(entry.residentBytes), pinnedMB: mb(entry.pinnedBytes), unknownEvents: entry.unknownEvents,
        cacheKnown: entry.cacheStateKnown, coldCacheKnown: entry.coldCacheKnown,
        cacheDroppable: typeof cap?.dropDerived === 'function',
        warmFrom: warm.from, coldFrom: cold.from,
        coldBytes,
        warmMB: mb(warm.bytes), coldMB: mb(cold.bytes), lastActivity: entry.lastActivity,
        floor, floorClamped: floor !== null && capped > floor,
        floorTrimmed: floor !== null && warm.from > floor,
        ...state, mode: state.running ? 'active' : state.protected ? 'hot' : 'resident' });
      yield 'session';
    }
    const budgetBytes = cfg.globalResidentMB * 1048576;
    const targetBytes = budgetBytes * cfg.globalTargetRatio;
    const measuredBytes = [...records.values()].reduce((sum, row) => sum + row.residentBytes, 0);
    if (budgetBytes <= 0) budgetActive = false;
    else if (measuredBytes > budgetBytes) budgetActive = true;
    else if (rows.length === live.length && measuredBytes <= targetBytes) budgetActive = false;
    if (pressure || budgetActive) {
      for (const row of rows) {
        if (!row.cold || row.protected) continue;
        const entry = records.get(row.id), session = entry.ref.deref(), log = entry.logRef.deref();
        row.coldBytes = yield* coldResidency(entry, row.coldFrom, cfg.types, cfg.dropDerived,
          () => runner.workMs() < cfg.maxCycleWorkMs && valid(entry, session, log)
            && entry.revision === row.revision && log.length === row.events);
      }
    }
    const plan = planGlobalBudget(rows, budgetBytes, cfg.globalTargetRatio, pressure, budgetActive);
    const selected = [...rows].sort((a, b) => Number(plan.selected.has(b.id)) - Number(plan.selected.has(a.id))
      || (records.get(a.id)?.lastReapAt ?? 0) - (records.get(b.id)?.lastReapAt ?? 0)
      || a.lastActivity - b.lastActivity || b.residentBytes - a.residentBytes);
    const perSession = [], state = { coldScans: 0, scannedBytes: 0, sessions: 0 };
    for (const row of selected) {
      if (!current()) return;
      const entry = records.get(row.id);
      if (!entry || (row.protected && !(row.activeFrom > 0)) || !Number.isInteger(row.warmFrom)) { perSession.push(row); continue; }
      if (state.sessions >= cfg.maxReapSessionsPerCycle || state.scannedBytes >= cfg.maxReapMBPerCycle * 1048576
        || runner.workMs() >= cfg.maxCycleWorkMs) {
        perSession.push({ ...row, mode: 'cycle-deferred' }); continue;
      }
      try {
        const output = yield* reapOne(entry, row, plan.selected.has(row.id), state);
        perSession.push(output);
        if (output.touched > 0 || output.droppedDerived > 0) state.sessions++;
      }
      catch (error) { perSession.push({ ...row, mode: 'error', error: String(error?.message ?? error) }); }
      yield 'reap-finish';
    }
    if (pressure && !cfg.dryRun) { clearHydration(); pool.trimIdle?.(); }
    const after = usage();
    const total = [...records.values()].reduce((sum, row) => sum + row.residentBytes, 0);
    const unknownEvents = [...records.values()].reduce((sum, row) => sum + row.unknownEvents, 0);
    const unknownCaches = [...records.values()].filter(row => !row.cacheStateKnown).length;
    const overBudget = cfg.globalResidentMB > 0 && total > budgetBytes;
    const complete = unknownEvents === 0 && unknownCaches === 0 && rows.length === live.length
      && rows.every(row => {
        const entry = records.get(row.id), session = entry?.ref.deref();
        return !!session && getLive(row.id) === session && entry.revision === row.revision
          && own(session, 'log') === entry.logRef.deref() && session.log.length === row.events;
      });
    if (complete && budgetBytes > 0 && total <= targetBytes) budgetActive = false;
    const unmet = !complete || overBudget;
    return { tick: ticks, dryRun: cfg.dryRun, gc: false, heapMB: mb(after.heapUsed),
      heapBeforeGC: mb(before.heapUsed), rssMB: mb(after.rss), externalMB: mb(after.external), arrayBuffersMB: mb(after.arrayBuffers),
      sessions: live.length, perSession: perSession.map(({ residentBytes, coldBytes, readAt, archiveAnchor, ...row }) => row),
      globalBudget: { estimateMB: mb(total), beforeMB: mb(plan.total), budgetMB: cfg.globalResidentMB,
        targetMB: mb(plan.target), reclaiming: budgetActive, overBudget, complete, unmet, unknownEvents, unknownCaches,
        status: !complete ? 'unknown' : overBudget ? 'unmet' : 'within-estimate',
        scannedWorkMB: mb(state.scannedBytes), estimatedReductionMB: mb(Math.max(0, plan.total - total)),
        plannedOverageMB: mb(plan.plannedOverage), selectedIds: [...plan.selected].slice(0, 32),
        byReason: Object.fromEntries([...new Set(perSession.map(row => row.mode))].map(mode => [mode, perSession.filter(row => row.mode === mode).length])),
        protectedSessions: rows.filter(row => row.protected).length,
        deferredSessions: perSession.filter(row => row.mode === 'cycle-deferred' || row.mode === 'index-deferred').length,
        excluded: ['external snapshots and request arrays', 'non-event core/plugin state', 'V8 allocation and serialization peaks'],
        selected: plan.selected.size },
      underPressure: pressure, hydration: hydrationStats(), indexPool: pool.stats(),
      persistenceEncoding: uninstallBounded ? { ...uninstallBounded.stats } : null,
      directory: uninstallDirectory ? { ...uninstallDirectory.stats } : null,
      switchReads: uninstallSwitch ? { ...uninstallSwitch.stats } : null,
      forkResidency: forkSeeds ? { ...forkSeeds.stats } : null,
      historyQueue: { ...history.stats },
      skippedTicks, elapsedMs: now() - started };
  }
  const runner = createSliceRunner({ budgetMs: cfg.sliceBudgetMs, maxSteps: 64, current,
    onDone: (result, timing) => {
      if (current() && result) {
        record({ ...result, scheduler: timing, ms: Math.round(timing.workMs) });
        if (result.globalBudget.unmet) warn(`event budget ${result.globalBudget.status}; estimate ${result.globalBudget.estimateMB} MiB / ${cfg.globalResidentMB} MiB; see byReason in ${logFile}`);
        else if (timing.overruns) warn(`a synchronous operation exceeded the slice target (max ${timing.maxSliceMs.toFixed(1)} ms); see scheduler telemetry`);
      }
    },
    onError: (error, timing) => record({ event: 'cycle-error', error: String(error?.message ?? error), scheduler: timing }),
    ...runnerOptions });
  let stopTimer;
  function tick() {
    if (!current()) return;
    if (runner.running) { skippedTicks++; return; }
    ticks++;
    if (cfg.lazyOpen && !cfg.dryRun && !uninstallLazyOpen) {
      try { uninstallLazyOpen = installLazyOpen({ ctx, cfg, pool, handleForFile, record, guard }); } catch {}
    }
    runner.start(cycle);
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    runner.close();
    try { stopTimer?.(); } catch {}
    for (const dispose of listeners) try { dispose?.(); } catch {}
    try { uninstallLazyOpen?.(); } catch {}
    try { uninstallHistoryOpens?.(); } catch {}
    try { uninstallWarmup?.(); } catch {}
    try { uninstallSwitch?.(); } catch {}
    try { uninstallDirectory?.(); } catch {}
    // Residual lazy events outlive the plugin. Retire the context-free seed adapter without
    // removing it; the next generation replaces it, just like the service-owned lazy reader.
    try { uninstallForkCompat?.(); } catch {}
    try { uninstallBounded?.(); } catch {}
    if (sessions[KEY]?.token === token) delete sessions[KEY];
    pool.close();
    clearHydration();
    records.clear(); handlesByFile.clear(); hot.clear();
  }
  sessions[KEY] = { token, stop };
  if (uninstallDirectory) {
    // Desktop/Web only. A cold header table can be populated while the client
    // loads. Never block Cordis initialization or start an agent for this.
    try { ctx.inject?.(['sessionController'], () => { if (current()) void uninstallDirectory.preload(); }); } catch {}
  }
  ctx.effect(() => () => { stop(); return writer.flush(); });
  if (typeof ctx.interval === 'function') stopTimer = ctx.interval(() => { try { tick(); } catch (error) { record({ event: 'tick-error', error: String(error) }); } }, cfg.intervalMs);
  else {
    const timer = setInterval(() => { try { tick(); } catch (error) { record({ event: 'tick-error', error: String(error) }); } }, cfg.intervalMs);
    timer.unref?.(); stopTimer = () => clearInterval(timer);
  }
  record({ event: 'loaded', name: 'local-session-reaper', config: cfg, compatibility: { legacyResolved: !!Session,
    dataBacked, forkCompatible: forkReady, boundedPersistence: !!uninstallBounded,
    forkResidency: !!forkSeeds, historyQueue: !!uninstallHistoryOpens,
    branchOpen: !!(uninstallLazyOpen && guard.catalog && guard.validateStoredEvents), restoreWarmup: !!uninstallWarmup,
    directory: !!uninstallDirectory, switchReads: !!uninstallSwitch,
    derivedCache: verifyDerivedCacheSession(Session) }, logFile,
    forcedGc: false, governor: true, liveProtection: !!agents,
    ignoredConfigKeys: cfg.ignoredKeys ?? [] });
  if (cfg.ignoredKeys?.length) warn(`legacy/unknown configuration keys are ignored: ${cfg.ignoredKeys.join(', ')}; see upgrade notes`);
  if (!forkReady || (persistence && !cfg.dryRun && !uninstallBounded)) {
    warn('the installed data/persistence provider failed its compatibility probe; inspect compatibility in the loaded record');
  } else if (dataBacked && persistence && !cfg.dryRun && !forkSeeds) {
    warn('fork residency protection is unavailable for this provider; the compatibility-only seed path remains active');
  }
  tick();
  return { stop, tick, runner, records, pool, flush: () => writer.flush() };
}
