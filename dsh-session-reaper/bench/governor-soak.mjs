// Independent, bounded synthetic soak for the installed Session Reaper governor.
//
// Run with the installed Electron in Node mode, from the plugin root:
//   ELECTRON_RUN_AS_NODE=1 DSH_INSTALL_DIR="<app.asar>" \
//     "<Desktop executable>" --max-old-space-size=512 bench/governor-soak.mjs
//
// Defaults: 50 real Session instances x 900 events, 10 short/new sessions, 30 governor
// cycles, 32 MiB global event budget, cold tail 256 events / 4 MiB. All session logs are
// synthetic, written to a private tmp directory, and removed in finally. No model, profile,
// production session, forced GC, or heap snapshot is touched.
//
// stdout is exactly one JSON summary. This is a short soak, not a 30-minute validation.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import v8 from 'node:v8';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { normalizeConfig } from '../config.mjs';
import { applyGovernor } from '../runtime.mjs';
import { resolveLegacySession } from '../residency.mjs';
import { createLogIndex, clearHydration, hydrationStats } from '../lazy.mjs';

const MB = 1048576;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const startedAt = Date.now();

function integerArg(name, fallback, min, max) {
  const raw = process.argv.find(value => value.startsWith(`--${name}=`));
  if (raw === undefined) return fallback;
  const value = Number(raw.slice(name.length + 3));
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`--${name} must be an integer in ${min}..${max}`);
  }
  return value;
}

const options = {
  sessions: integerArg('sessions', 50, 1, 200),
  events: integerArg('events', 900, 1, 100000),
  shortSessions: integerArg('shortSessions', 10, 0, 100),
  shortEvents: integerArg('shortEvents', 320, 1, 10000),
  cycles: integerArg('cycles', 30, 1, 100),
  globalMB: integerArg('globalMB', 32, 1, 4096),
  shortHold: integerArg('shortHold', 9, 1, 100),
  wallMs: integerArg('wallMs', 60000, 5000, 60000),
  large: process.argv.includes('--large'),
};
const textSize = 1024;
const sessionIncrement = 3; // announce one new short session every N cycles
const deadline = startedAt + options.wallMs;

function mb(bytes) { return Math.round((bytes / MB) * 100) / 100; }

function memorySnapshot() {
  const value = process.memoryUsage();
  return {
    rss: value.rss, heapTotal: value.heapTotal, heapUsed: value.heapUsed,
    external: value.external, arrayBuffers: value.arrayBuffers,
  };
}

function memoryMB(value) {
  return {
    rssMB: mb(value.rss), heapTotalMB: mb(value.heapTotal), heapUsedMB: mb(value.heapUsed),
    externalMB: mb(value.external), arrayBuffersMB: mb(value.arrayBuffers),
  };
}

function seedFor(tag) {
  let hash = 2166136261 >>> 0;
  for (let index = 0; index < tag.length; index += 1) {
    hash ^= tag.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return (hash || 1) >>> 0;
}

// Every event gets a newly allocated, distinct 1024-char string. No shared source/original
// string is reused, so the resident payloads cannot be collapsed by an external strong reference.
function makeText(tag, length = textSize) {
  let state = seedFor(tag);
  const chars = new Array(length);
  for (let index = 0; index < length; index += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    chars[index] = ALPHABET[state & 31];
  }
  return chars.join('');
}

function zstdLog(events, id) {
  const header = { type: 'session', version: 4, id, createdAt: 1, isSeeded: false, delegationDepth: 0 };
  const lines = [header, ...events].map(value => JSON.stringify(value));
  return zlib.zstdCompressSync(Buffer.from(`${lines.join('\n')}\n`, 'utf8'));
}

function createSeededSession(id, count, kind) {
  if (!SessionClass) throw new Error('installed Session class is not ready');
  const session = SessionClass.create(id);
  for (let index = 0; index < count; index += 1) {
    if ((index & 127) === 0 && Date.now() > deadline) throw new Error('soak process deadline reached while seeding');
    session.append('user/message', {
      id: `${id}-m${index}`,
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: makeText(`${kind}:${id}:${index}`) }],
    }, { surfaceOp: 'append' });
  }
  return session;
}

function writeSessionLog(session, id, dir) {
  const file = path.join(dir, `${id}.zstd`);
  fs.writeFileSync(file, zstdLog(session.snapshotEvents(), id));
  return file;
}

function ownValue(object, key) {
  return Object.getOwnPropertyDescriptor(object, key)?.value;
}

function logOf(session) {
  const value = ownValue(session, 'log');
  return Array.isArray(value) ? value : [];
}

function hasLazy(session) {
  return logOf(session).some(event => event?.__lazy === true);
}

function findLazy(candidates) {
  for (const entry of candidates) {
    for (const event of logOf(entry.session)) {
      if (event?.__lazy === true) return { entry, event };
    }
  }
  return null;
}

function fakeContext(sessions, agents, warnings) {
  const listeners = new Map();
  const cleanups = [];
  const service = {
    list: () => [...sessions.values()],
    get: id => sessions.get(String(id)),
  };
  const add = (name, listener) => {
    let set = listeners.get(name);
    if (!set) { set = new Set(); listeners.set(name, set); }
    const entry = (...args) => { if (set.has(entry)) listener(...args); };
    set.add(entry);
    return () => { set.delete(entry); if (set.size === 0) listeners.delete(name); };
  };
  return {
    sessions: service,
    logger: {
      warn(message) { warnings.push(String(message)); },
      error(message) { warnings.push(String(message)); },
      info() {},
    },
    reflect: { provide() {} },
    inject() {},
    events: { dispatch() { return []; } },
    get(name) {
      if (name === 'agents') return { get: id => agents.get(String(id)) };
      return undefined;
    },
    on: add,
    interval() { return () => {}; },
    effect(factory) {
      try {
        const value = factory();
        if (typeof value === 'function') cleanups.push(value);
      } catch (error) { warnings.push(`effect: ${String(error?.message ?? error)}`); }
      return () => {};
    },
    emit(name, ...args) {
      for (const listener of [...(listeners.get(name) ?? [])]) listener(...args);
    },
    dispose() {
      for (const set of listeners.values()) set.clear();
      listeners.clear();
      for (const cleanup of cleanups.splice(0)) {
        try { cleanup(); } catch {}
      }
    },
  };
}

function manualRunner(sliceTimes) {
  const queue = [];
  const schedule = pump => {
    const wrapped = () => {
      const began = performance.now();
      try { pump(); }
      finally { sliceTimes.push(performance.now() - began); }
    };
    queue.push(wrapped);
    return wrapped;
  };
  const unschedule = task => {
    const index = queue.indexOf(task);
    if (index >= 0) queue.splice(index, 1);
  };
  return {
    queue,
    schedule,
    unschedule,
    run(limit = deadline) {
      let steps = 0;
      while (queue.length > 0) {
        if (Date.now() > limit) throw new Error('soak wall deadline reached');
        if (steps++ > 500000) throw new Error('runner did not finish within 500000 slices');
        queue.shift()();
      }
      return steps;
    },
  };
}

function hashFile(file) {
  const hash = crypto.createHash('sha256');
  const descriptor = fs.openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let size = 0;
  try {
    let read;
    while ((read = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read));
      size += read;
    }
  } finally {
    fs.closeSync(descriptor);
  }
  return { sha256: hash.digest('hex'), size };
}

function hashFiles(files) {
  const hashes = {};
  for (const [id, file] of [...files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    hashes[id] = hashFile(file);
  }
  const digest = crypto.createHash('sha256');
  for (const id of Object.keys(hashes).sort()) {
    digest.update(`${id}\0${hashes[id].sha256}\0${hashes[id].size}\n`);
  }
  return { hashes, digest: digest.digest('hex') };
}

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function rounded(value, places = 3) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.round(value * 10 ** places) / 10 ** places : null;
}

function readTelemetry(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
}

function writeLargeSynthetic(dir) {
  const file = path.join(dir, 'large-300k.zstd');
  const cacheFile = path.join(dir, 'large-300k.idx');
  const events = 300000;
  const header = { type: 'session', version: 4, id: 'large-300k', createdAt: 1, isSeeded: false, delegationDepth: 0 };
  const hash = crypto.createHash('sha256');
  const descriptor = fs.openSync(file, 'w');
  let chunk = [header], frames = 0, bytes = 0, written = 0;
  const compressionStarted = performance.now();
  const flush = () => {
    if (chunk.length === 0) return;
    const body = chunk.map(value => typeof value === 'string' ? value : JSON.stringify(value)).join('\n');
    chunk = [];
    const output = zlib.zstdCompressSync(Buffer.from(`${body}\n`, 'utf8'));
    fs.writeSync(descriptor, output);
    hash.update(output);
    frames += 1;
    bytes += output.length;
  };
  try {
    for (let seq = 0; seq < events; seq += 1) {
      if ((seq & 4095) === 0 && Date.now() > deadline) throw new Error('soak process deadline reached during optional large synthetic');
      // The large case is deliberately chunked and never materializes the full event array.
      chunk.push(JSON.stringify({
        type: 'user/message', seq, time: seq,
        data: {
          id: `large-${seq}`, role: 'user', source: { kind: 'user' },
          content: [{ type: 'text', text: makeText(`large:${seq}`, 64) }],
        },
        surfaceOp: 'append',
      }));
      written += 1;
      if (chunk.length >= 1001) flush();
    }
    flush();
  } finally {
    fs.closeSync(descriptor);
  }
  const generationMs = performance.now() - compressionStarted;
  const indexStarted = performance.now();
  let index = null, indexError = null, indexFrames = 0, indexScans = 0;
  try {
    index = createLogIndex(file, { cacheFile, chunkBytes: 256 * 1024 });
    while (!index.complete) {
      const result = index.advance(8);
      indexScans += 1;
      if (!result.added && !result.complete) break;
      if (Date.now() > deadline) break;
    }
    indexFrames = index.frameCount;
  } catch (error) {
    indexError = String(error?.message ?? error);
  } finally {
    try { index?.close(false); } catch {}
    fs.rmSync(cacheFile, { force: true });
  }
  const indexMs = performance.now() - indexStarted;
  const result = {
    events: written, frames, compressedBytes: bytes, sha256: hash.digest('hex'),
    generationMs: rounded(generationMs, 1), indexScanMs: rounded(indexMs, 1),
    indexFrames, indexScans, indexComplete: index?.complete === true, indexError,
    retainedFullPayload: false,
  };
  fs.rmSync(file, { force: true });
  return result;
}

let SessionClass = null;
let tmpRoot = null;
let handle = null;
let ctx = null;
let summary;

try {
  if (!process.versions.electron) {
    throw new Error('Run with the installed Desktop Electron executable (ELECTRON_RUN_AS_NODE=1); plain Node cannot read app.asar');
  }
  const installDir = process.env.DSH_INSTALL_DIR;
  if (!installDir) throw new Error('DSH_INSTALL_DIR is required');
  // Electron's ASAR-aware fs presents the archive root as a virtual directory.
  if (!path.isAbsolute(installDir) || !fs.statSync(path.join(installDir, 'package.json')).isFile()) {
    throw new Error('DSH_INSTALL_DIR must point to a readable installed app.asar root');
  }
  SessionClass = resolveLegacySession(installDir);
  if (typeof SessionClass !== 'function') {
    throw new Error('installed @deepseek-ai/dsh-session did not pass the real-Session behavior probe');
  }

  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'reaper-governor-soak-'));
  const sessions = new Map();
  const files = new Map();
  const long = [];
  const shortPool = [];
  const agents = new Map();
  const warnings = [];

  // ---- seed real Session instances and real zstd logs --------------------------------
  for (let index = 0; index < options.sessions; index += 1) {
    if (Date.now() > deadline) throw new Error('soak process deadline reached while seeding long sessions');
    const id = `long-${index}`;
    const session = createSeededSession(id, options.events, 'long');
    const file = writeSessionLog(session, id, tmpRoot);
    sessions.set(id, session);
    files.set(id, file);
    long.push({ id, session, file });
  }
  for (let index = 0; index < options.shortSessions; index += 1) {
    if (Date.now() > deadline) throw new Error('soak process deadline reached while seeding short sessions');
    const id = `short-${index}`;
    const session = createSeededSession(id, options.shortEvents, 'short');
    const file = writeSessionLog(session, id, tmpRoot);
    files.set(id, file);
    shortPool.push({ id, session, file });
  }
  // One running agent is intentionally protected from cold reaping.
  if (long.length > 0) agents.set(long[0].id, { status: 'running' });

  const beforeFiles = hashFiles(files);
  const startMemory = memorySnapshot();
  const heapLimitBytes = v8.getHeapStatistics().heap_size_limit;
  const logFile = path.join(tmpRoot, 'telemetry.jsonl');
  const cfg = normalizeConfig({
    enabled: true,
    dryRun: false,
    intervalMs: 30000,
    triggerMB: 64,
    keepLastEvents: 2000,
    keepLastMB: 0,
    floorMaxEvents: 20000,
    globalResidentMB: options.globalMB,
    globalTargetRatio: 0.8,
    coldAfterMs: 0,
    coldKeepLastEvents: 256,
    coldKeepLastMB: 4,
    hotWindowMs: 0,
    dropDerived: true,
    sliceBudgetMs: 8,
    eventsPerSlice: 128,
    indexBudgetMs: 8,
    indexSlicesPerSession: 24,
    indexBuildsPerTick: 2,
    maxReapSessionsPerCycle: 8,
    maxReapMBPerCycle: 64,
    indexCacheSize: 64,
    indexCacheMB: 64,
    indexCacheDir: path.join(tmpRoot, 'index'),
    hydrationCacheSize: 256,
    hydrationCacheMB: 64,
    pressureMB: 4096,
    types: ['user/message'],
    logFile,
    lazyOpen: false,
  });

  ctx = fakeContext(sessions, agents, warnings);
  const slices = [];
  const manual = manualRunner(slices);
  handle = applyGovernor(ctx, cfg, {
    Session: SessionClass,
    version: 'governor-soak',
    locateLog: id => files.get(String(id)) ?? null,
    runnerOptions: { schedule: manual.schedule, unschedule: manual.unschedule },
  });

  const shortActive = [];
  const shortStats = [];
  const rounds = [];
  const memorySamples = [];
  const readTimes = [];
  let shortCreated = 0, shortRevoked = 0, shortReclaimed = 0;
  let reads = 0, readFailures = 0, appended = 0, appendFailures = 0;
  let peakRss = startMemory.rss;
  let truncatedByWall = false;

  const addShort = round => {
    const entry = shortPool.shift();
    if (!entry) return null;
    sessions.set(entry.id, entry.session);
    ctx.emit('session/created', entry.session);
    const item = { ...entry, createdRound: round, reclaimed: false, revoked: false };
    shortActive.push(item);
    shortStats.push(item);
    shortCreated += 1;
    return item;
  };

  const refreshShortReclaim = () => {
    for (const item of shortActive) {
      if (!item.reclaimed && hasLazy(item.session)) {
        item.reclaimed = true;
        shortReclaimed += 1;
      }
    }
  };

  const revokeDue = round => {
    for (let index = shortActive.length - 1; index >= 0; index -= 1) {
      const item = shortActive[index];
      if (round - item.createdRound < options.shortHold) continue;
      if (!item.reclaimed && hasLazy(item.session)) {
        item.reclaimed = true;
        shortReclaimed += 1;
      }
      sessions.delete(item.id);
      ctx.emit('session/disposed', item.session);
      item.revoked = true;
      shortRevoked += 1;
      shortActive.splice(index, 1);
    }
  };

  for (let round = 0; round < options.cycles; round += 1) {
    if (Date.now() > deadline) { truncatedByWall = true; break; }
    revokeDue(round);
    if (round % sessionIncrement === 0) addShort(round);

    // Append a new, independently allocated text event. The zstd log on disk is intentionally
    // not rewritten; this exercises append/updateLedger without hiding governor writes in the
    // hash proof. Appended events are not covered by the seeded disk index (a limitation below).
    const target = long[(round * 7 + 3) % long.length];
    try {
      target.session.append('user/message', {
        id: `append-${round}`,
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: makeText(`append:${round}`) }],
      }, { surfaceOp: 'append' });
      ctx.emit('session/event', target.session);
      appended += 1;
    } catch (error) {
      appendFailures += 1;
      warnings.push(`append round ${round}: ${String(error?.message ?? error)}`);
    }

    // The first cycle was queued by applyGovernor(); later rounds are explicit ticks.
    if (round > 0) handle.tick();
    try {
      manual.run();
    } catch (error) {
      // The process deadline is a real cap: do not wait for natural GC or for the full cycle.
      if (String(error?.message ?? error).includes('wall deadline')) {
        truncatedByWall = true;
        break;
      }
      throw error;
    }
    if (handle.runner.running) throw new Error(`round ${round}: runner did not end after tick`);
    await handle.flush();
    const cycle = readTelemetry(logFile).filter(row => Array.isArray(row.perSession)).at(-1);
    if (!cycle) throw new Error(`round ${round} produced no cycle telemetry`);

    refreshShortReclaim();
    const lazyRead = findLazy([...long, ...shortActive]);
    let read = { ok: false, ms: null, id: null };
    if (lazyRead) {
      const began = performance.now();
      try {
        const value = lazyRead.event.data; // real disk hydration
        read = { ok: value !== undefined, ms: rounded(performance.now() - began, 3), id: lazyRead.entry.id };
      } catch (error) {
        readFailures += 1;
        read = { ok: false, ms: rounded(performance.now() - began, 3), id: lazyRead.entry.id, error: String(error?.message ?? error) };
      }
      reads += 1;
      readTimes.push(read.ms);
    }

    const memory = memorySnapshot();
    peakRss = Math.max(peakRss, memory.rss);
    memorySamples.push({ round, ...memoryMB(memory) });
    rounds.push({
      round,
      estimateMB: cycle.globalBudget?.estimateMB ?? null,
      beforeMB: cycle.globalBudget?.beforeMB ?? null,
      targetMB: cycle.globalBudget?.targetMB ?? null,
      plannedOverageMB: cycle.globalBudget?.plannedOverageMB ?? null,
      status: cycle.globalBudget?.status ?? null,
      byReason: cycle.globalBudget?.byReason ?? null,
      selected: cycle.globalBudget?.selected ?? null,
      partial: cycle.partial ?? null,
      workCapped: cycle.workCapped ?? null,
      hydration: cycle.hydration ?? null,
      indexPool: cycle.indexPool ?? null,
      scheduler: cycle.scheduler ?? null,
      read,
      shortActive: shortActive.length,
    });
  }

  // Measure the reopen/derive cost before revoking the remaining short sessions.
  const endOfCyclesMemory = memorySnapshot();
  const lazyForReopen = findLazy([...long, ...shortActive]);
  let reopenDerive = null;
  if (lazyForReopen) {
    const began = performance.now();
    let messages = null, error = null;
    try { messages = lazyForReopen.entry.session.deriveMessages(); }
    catch (failure) { error = String(failure?.message ?? failure); }
    reopenDerive = {
      id: lazyForReopen.entry.id,
      ms: rounded(performance.now() - began, 1),
      messages: Array.isArray(messages) ? messages.length : null,
      error,
    };
  }
  refreshShortReclaim();
  for (const item of [...shortActive]) {
    sessions.delete(item.id);
    ctx.emit('session/disposed', item.session);
    item.revoked = true;
    shortRevoked += 1;
  }
  shortActive.length = 0;

  const endMemory = memorySnapshot();
  peakRss = Math.max(peakRss, endMemory.rss);
  const afterFiles = hashFiles(files);
  const changed = Object.keys(beforeFiles.hashes).filter(id =>
    beforeFiles.hashes[id].sha256 !== afterFiles.hashes[id]?.sha256
    || beforeFiles.hashes[id].size !== afterFiles.hashes[id]?.size);
  const estimates = rounds.map(row => row.estimateMB).filter(Number.isFinite);
  const tail = estimates.slice(-Math.min(8, estimates.length));
  const tailMin = tail.length > 0 ? Math.min(...tail) : null;
  const tailMax = tail.length > 0 ? Math.max(...tail) : null;
  const lazyLong = long.filter(entry => hasLazy(entry.session)).length;
  let largeSynthetic = null;
  if (options.large) {
    if (Date.now() > deadline) {
      largeSynthetic = { skipped: 'soak process deadline reached before optional large synthetic' };
    } else {
      try { largeSynthetic = writeLargeSynthetic(tmpRoot); }
      catch (error) { largeSynthetic = { error: String(error?.message ?? error) }; }
    }
  }

  const sortedSlices = [...slices].sort((a, b) => a - b);
  const schedulerTimes = rounds.map(row => row.scheduler).filter(Boolean);
  summary = {
    ok: true,
    generatedAt: new Date().toISOString(),
    runtime: {
      electron: process.versions.electron,
      node: process.version,
      installDir,
      execArgv: process.execArgv,
      heapLimitMB: mb(heapLimitBytes),
      maxOldSpaceSizeMB: Number(process.execArgv.find(arg => arg.startsWith('--max-old-space-size='))?.split('=')[1]) || null,
    },
    dataset: {
      realSessionInstances: options.sessions + options.shortSessions,
      longSessionInstances: options.sessions,
      shortSessionInstances: options.shortSessions,
      longSessions: options.sessions,
      eventsPerLongSession: options.events,
      longEvents: options.sessions * options.events,
      shortSeededEvents: options.shortSessions * options.shortEvents,
      seededEvents: options.sessions * options.events + options.shortSessions * options.shortEvents,
      shortSessions: options.shortSessions,
      eventsPerShortSession: options.shortEvents,
      appendedEvents: appended,
      appendFailures,
      cycles: rounds.length,
      requestedCycles: options.cycles,
      partialCycles: rounds.filter(row => row.partial === true || row.workCapped === true).length,
      globalResidentMB: options.globalMB,
      coldKeepLastEvents: 256,
      coldKeepLastMB: 4,
      sliceBudgetMs: 8,
      indexSlicesPerSession: 24,
      indexBuildsPerTick: 2,
      textSize,
      truncatedByWall,
      wallLimitMs: options.wallMs,
      elapsedMs: Date.now() - startedAt,
    },
    memory: {
      start: memoryMB(startMemory),
      endOfCycles: memoryMB(endOfCyclesMemory),
      end: memoryMB(endMemory),
      peakRssMB: mb(peakRss),
      heapLimitMB: mb(heapLimitBytes),
      samples: memorySamples,
      forcedGC: false,
      heapSnapshot: false,
    },
    scheduler: {
      slices: slices.length,
      slicesFromTelemetry: schedulerTimes.reduce((sum, value) => sum + (value.slices ?? 0), 0),
      workMs: rounded(schedulerTimes.reduce((sum, value) => sum + (value.workMs ?? 0), 0), 1),
      p95SliceMs: rounded(percentile(sortedSlices, 95), 2),
      p99SliceMs: rounded(percentile(sortedSlices, 99), 2),
      maxSliceMs: rounded(sortedSlices.at(-1) ?? null, 2),
      slicesOver8ms: sortedSlices.filter(value => value > 8).length,
      slicesOver16ms: sortedSlices.filter(value => value > 16).length,
      maxOverrunMs: rounded(sortedSlices.length > 0 ? Math.max(0, sortedSlices.at(-1) - 8) : null, 2),
      telemetryOverruns: schedulerTimes.reduce((sum, value) => sum + (value.overruns ?? 0), 0),
      telemetryMaxSliceMs: rounded(Math.max(0, ...schedulerTimes.map(value => value.maxSliceMs ?? 0)), 2),
    },
    eventEstimate: {
      lastMB: estimates.at(-1) ?? null,
      plateauMB: tail.length > 0 ? rounded(tail.reduce((sum, value) => sum + value, 0) / tail.length, 2) : null,
      tailMinMB: tailMin,
      tailMaxMB: tailMax,
      tailDeltaMB: tailMin !== null && tailMax !== null ? rounded(tailMax - tailMin, 2) : null,
      plateaued: tailMin !== null && tailMax !== null && tailMax - tailMin <= 1,
      seriesMB: estimates,
    },
    reclamation: {
      longSessions: options.sessions,
      longLazySessions: lazyLong,
      longReclaimRate: options.sessions > 0 ? rounded(lazyLong / options.sessions, 3) : null,
      shortCreated,
      shortRevoked,
      shortReclaimed,
      shortReclaimRate: shortCreated > 0 ? rounded(shortReclaimed / shortCreated, 3) : null,
      shortStats: shortStats.map(item => ({
        id: item.id, createdRound: item.createdRound, reclaimed: item.reclaimed, revoked: item.revoked,
      })),
    },
    reads: {
      hydratedReads: reads,
      failedReads: readFailures,
      p50Ms: rounded(percentile(readTimes.filter(Number.isFinite), 50), 3),
      p95Ms: rounded(percentile(readTimes.filter(Number.isFinite), 95), 3),
      maxMs: rounded(Math.max(0, ...readTimes.filter(Number.isFinite)), 3),
      finalHydration: hydrationStats(),
    },
    reopenDerive,
    files: {
      checked: files.size,
      unchanged: files.size - changed.length,
      changed,
      beforeSetSha256: beforeFiles.digest,
      afterSetSha256: afterFiles.digest,
      logsReadOnly: changed.length === 0,
    },
    warnings: { count: warnings.length, sample: warnings.slice(0, 12) },
    rounds,
    largeSynthetic,
    limitations: [
      'Short synthetic soak, not a 30-minute production soak; no real model, tools, or production session payloads.',
      'Manual synchronous runner: slice p95/p99 measure governor pumps, not full host scheduling, GC pauses, or client latency.',
      'Appended events are in-memory only; seeded zstd logs are not rewritten, so disk-index reaping does not cover those append-only events.',
      'Short/new sessions have real seeded logs but are announced after governor start; this is a synthetic new-session path, not the host SessionStore creation/fork path.',
      'File hashes cover all seeded logs; they prove the governor did not rewrite them, not that every host write path is read-only.',
      'No forced GC and no heap snapshot; memory numbers are process.memoryUsage snapshots and may be retained by V8.',
      'The 60 s deadline is enforced between cooperative work slices; a synchronous frame/zstd/compression call can overrun by one slice, and partial cycle counts are reported as returned.',
      'Machine-specific timing; compare only within this run and do not present it as a production SLO.',
      'Optional --large only generates/scans a chunked 300,000-event synthetic log; it is not a full governor cycle over that log.',
    ],
  };
} catch (error) {
  summary = {
    ok: false,
    generatedAt: new Date().toISOString(),
    error: String(error?.message ?? error),
    stack: String(error?.stack ?? ''),
    elapsedMs: Date.now() - startedAt,
    runtime: {
      electron: process.versions.electron ?? null,
      node: process.version,
      installDir: process.env.DSH_INSTALL_DIR ?? null,
      execArgv: process.execArgv,
    },
    limitations: ['This is a failed/partial run; no soak numbers are valid.'],
  };
} finally {
  try { handle?.stop(); } catch {}
  try { await handle?.flush(); } catch {}
  try { clearHydration(); } catch {}
  try { ctx?.dispose(); } catch {}
  if (tmpRoot) {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  if (summary?.ok !== true) process.exitCode = 1;
}
