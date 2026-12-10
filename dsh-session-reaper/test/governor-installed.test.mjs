// Installed-runtime integration for the post-open governor. The fake Context supplies only the
// Host surface the governor uses; Session, zstd logs, and residency capability are real.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { normalizeConfig, Config, DEFAULTS } from '../config.mjs';
import { createLedger, updateLedger } from '../budget.mjs';
import { applyGovernor } from '../runtime.mjs';
import { residencyFor, resolveLegacySession } from '../residency.mjs';
import { clearHydration } from '../lazy.mjs';

const installDir = process.env.DSH_INSTALL_DIR;
const needsElectron = !process.versions.electron && /\.asar(?:[\\/]|$)/i.test(installDir ?? '');
const Session = needsElectron ? null : resolveLegacySession();
const installedModule = !installDir || needsElectron ? null : createRequire(path.join(installDir, 'package.json'))('@deepseek-ai/dsh-session');
const SessionStore = installedModule?.SessionStore ?? null;
const installed = { skip: !installDir
  ? 'requires an explicit installed DSH runtime'
  : needsElectron ? 'Desktop ASAR requires Electron-as-Node; run npm run test:installed with the Desktop executable and ASAR paths' : false };

const MB = 1048576;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'reaper-governor-'));
test.after(() => fs.rmSync(tmpRoot, {
  recursive: true, force: true, maxRetries: 20, retryDelay: 50,
}));
let serial = 0;

const dataOf = (object, key) => {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor : null;
};
const logOf = (session) => dataOf(session, 'log').value;
const lazyCount = (session) => logOf(session).filter(event => event?.__lazy === true).length;

function tempDir(name) {
  const directory = path.join(tmpRoot, `${name}-${process.pid}-${serial++}`);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

function zstdLog(events, id) {
  const header = { type: 'session', version: 4, id, createdAt: 1, isSeeded: false, delegationDepth: 0 };
  const lines = [header, ...events].map(value => JSON.stringify(value));
  return zlib.zstdCompressSync(Buffer.from(`${lines.join('\n')}\n`, 'utf8'));
}

function createSession(id, count, textSize) {
  const session = Session.create(id);
  for (let index = 0; index < count; index += 1) {
    session.append('user/message', {
      id: `${id}-m${index}`,
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: `${id}:${index}:` + 'x'.repeat(textSize) }],
    }, { surfaceOp: 'append' });
  }
  const baseline = session.deriveMessages().map(message => message.id);
  return { session, baseline };
}

function fakeContext(sessions, agents) {
  const listeners = new Map();
  const timers = [];
  const cleanups = [];
  const service = {
    list: () => [...sessions.values()],
    get: id => sessions.get(String(id)),
  };
  const ctx = {
    sessions: service,
    logger: { warn() {}, error() {}, info() {} },
    reflect: { provide() {} },
    inject() {},
    events: { dispatch() { return []; } },
    get(name) {
      if (name === 'agents') return { get: id => agents.get(String(id)) };
      return undefined;
    },
    on(name, listener) {
      let set = listeners.get(name);
      if (!set) { set = new Set(); listeners.set(name, set); }
      const entry = (...args) => { if (set.has(entry)) listener(...args); };
      set.add(entry);
      return () => { set.delete(entry); if (set.size === 0) listeners.delete(name); };
    },
    interval(fn, ms) {
      const timer = { fn, ms, active: true };
      timers.push(timer);
      return () => { timer.active = false; };
    },
    effect(factory) {
      const result = factory();
      // SessionStore.create() registers an effect generator that enters and announces the session.
      if (result && typeof result.next === 'function') {
        let step = result.next();
        while (!step.done) step = result.next(step.value);
        return () => {};
      }
      cleanups.push(result);
      return () => { const index = cleanups.indexOf(result); if (index >= 0) cleanups.splice(index, 1); return result?.(); };
    },
    emit(name, ...args) {
      for (const listener of [...(listeners.get(name) ?? [])]) listener(...args);
    },
    listeners,
    timers,
    cleanups,
    dispose() {
      for (const timer of timers) timer.active = false;
      for (const set of listeners.values()) set.clear();
      listeners.clear();
      for (const cleanup of cleanups.splice(0)) cleanup?.();
    },
  };
  return ctx;
}

function world({ count, active = [], maintenance = [], textSize = 2048, dir = tempDir('world') }) {
  const sessions = new Map();
  const files = new Map();
  const baselines = new Map();
  for (let index = 0; index < count; index += 1) {
    const id = `s${index}`;
    const created = createSession(id, 3, textSize);
    sessions.set(id, created.session);
    baselines.set(id, created.baseline);
    const file = path.join(dir, `${id}.zstd`);
    fs.writeFileSync(file, zstdLog(created.session.snapshotEvents(), id));
    files.set(id, file);
  }
  const agents = new Map();
  for (const id of active) agents.set(id, { status: 'running' });
  for (const id of maintenance) agents.set(id, { status: 'idle', phase: { kind: 'maintenance' } });
  return {
    dir, sessions, files, baselines, agents,
    ctx: fakeContext(sessions, agents),
    locateLog: id => files.get(String(id)) ?? null,
  };
}

function addSession(state, id, count = 3, textSize = 2048, write = true) {
  const created = createSession(id, count, textSize);
  state.sessions.set(id, created.session);
  state.baselines.set(id, created.baseline);
  if (write) {
    const file = path.join(state.dir, `${id}.zstd`);
    fs.writeFileSync(file, zstdLog(created.session.snapshotEvents(), id));
    state.files.set(id, file);
  }
  return created;
}

function config(dir, overrides = {}, omit = []) {
  const raw = {
    dryRun: false,
    logFile: path.join(dir, 'telemetry.jsonl'),
    indexCacheDir: path.join(dir, 'index'),
    keepLastEvents: 2,
    keepLastMB: 0,
    coldKeepLastEvents: 1,
    coldKeepLastMB: 0,
    coldAfterMs: 0,
    hotWindowMs: 0,
    dropDerived: true,
    sliceBudgetMs: 1,
    eventsPerSlice: 1,
    indexBudgetMs: 1,
    indexSlicesPerSession: 4,
    indexBuildsPerTick: 64,
    maxReapSessionsPerCycle: 64,
    maxReapMBPerCycle: 1024,
    globalResidentMB: 1,
    globalTargetRatio: 0.8,
    pressureMB: 64,
    indexCacheSize: 64,
    indexCacheMB: 64,
    hydrationCacheSize: 8,
    hydrationCacheMB: 4,
    types: ['user/message'],
    lazyOpen: false,
    ...overrides,
  };
  for (const key of omit) delete raw[key];
  return normalizeConfig(raw);
}

function manualRunner() {
  const queue = [];
  const schedule = (pump) => { queue.push(pump); return pump; };
  const unschedule = (pump) => { const index = queue.indexOf(pump); if (index >= 0) queue.splice(index, 1); };
  return {
    queue,
    schedule,
    unschedule,
    step() {
      const pump = queue.shift();
      if (!pump) return false;
      pump();
      return true;
    },
    run(limit = 200000) {
      let steps = 0;
      while (queue.length > 0) {
        if (steps++ > limit) throw new Error('governor runner did not finish');
        queue.shift()();
      }
      return steps;
    },
  };
}

async function settle(handle) {
  for (let spin = 0; handle.runner.running && spin < 1000; spin += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  assert.equal(handle.runner.running, false, 'runner must be idle before output is inspected');
  await handle.flush();
}

async function readRows(handle, cfg) {
  await settle(handle);
  if (!fs.existsSync(cfg.logFile)) return [];
  return fs.readFileSync(cfg.logFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

const lastCycle = rows => rows.filter(row => Array.isArray(row.perSession)).at(-1);
const modeOf = (cycle, id) => cycle.perSession.find(row => row.id === id)?.mode;

async function start(worldState, cfg, now, usage, options = {}) {
  const manual = manualRunner();
  const handle = applyGovernor(worldState.ctx, cfg, {
    Session,
    now,
    usage,
    locateLog: worldState.locateLog,
    runnerOptions: { schedule: manual.schedule, unschedule: manual.unschedule, maxSteps: 1 },
    ...options,
  });
  return { handle, manual };
}

function storeContext(dir) {
  const state = world({ count: 0, dir });
  const store = new SessionStore(state.ctx);
  state.ctx.sessions = store;
  return { state, store };
}

test('Host Config is a native inspectable graph covering every governor field', installed, () => {
  const { isNativeConfigSchema } = createRequire(path.join(installDir, 'package.json'))('@deepseek-ai/dsh-app-boot');
  assert.equal(isNativeConfigSchema(Config), true);
  assert.deepEqual(Object.keys(Config.dict).sort(), Object.keys(DEFAULTS).sort());
  assert.ok(Config['~standard'].validate({ sliceBudgetMs: -1 }).issues.length);
  assert.equal(normalizeConfig(Config({ globalResidentMB: 0 })).globalResidentMB, 0);
});

test('cold governor reaps 50 short sessions, leaves active/maintenance alone, and rebuilds derived', installed, async () => {
  const state = world({ count: 50, active: ['s0'], maintenance: ['s1'] });
  const cfg = config(state.dir);
  let clock = 1_000_000;
  const now = () => clock;
  const usage = () => ({ heapUsed: 512 * MB, rss: 600 * MB, external: 0, arrayBuffers: 0 });
  const { handle, manual } = await start(state, cfg, now, usage);
  try {
    manual.run();
    const rows = await readRows(handle, cfg);
    const cycle = lastCycle(rows);
    assert.equal(cycle.sessions, 50);
    assert.equal(cycle.perSession.length, 50);
    assert.equal(cycle.globalBudget.selected, 48);
    assert.equal(modeOf(cycle, 's0'), 'active');
    assert.equal(modeOf(cycle, 's1'), 'active');
    assert.equal(modeOf(cycle, 's2'), 'lazy');
    assert.equal(lazyCount(state.sessions.get('s0')), 0);
    assert.equal(lazyCount(state.sessions.get('s1')), 0);
    const lazySession = state.sessions.get('s2');
    assert.deepEqual(logOf(lazySession).slice(0, 2).map(event => event.__lazy === true), [true, true]);
    assert.notEqual(logOf(lazySession)[2].__lazy, true);
    assert.equal(dataOf(lazySession, 'derived').value.length, 0);
    const rebuilt = lazySession.deriveMessages().map(message => message.id);
    assert.deepEqual(rebuilt, state.baselines.get('s2'));
    const adapter = residencyFor(lazySession, Session);
    assert.equal(adapter.cacheInfo().derivedMessages, 3);
    assert.equal(adapter.cacheInfo().projectedMessages, 0);
    assert.ok(handle.records.get('s2').cacheStateKnown);
    assert.equal(handle.records.get('s2').unknownEvents, 0);
    const lazyRows = cycle.perSession.filter(row => row.mode === 'lazy');
    assert.equal(lazyRows.length, 48);
  } finally {
    handle.stop();
    await handle.flush();
  }
});

test('dry-run plans without shortening logs or dropping derived caches', installed, async () => {
  const state = world({ count: 3 });
  const cfg = config(state.dir, { dryRun: true });
  let clock = 2_000_000;
  const now = () => clock;
  const usage = () => ({ heapUsed: 512 * MB, rss: 600 * MB, external: 0, arrayBuffers: 0 });
  const { handle, manual } = await start(state, cfg, now, usage);
  try {
    manual.run();
    const cycle = lastCycle(await readRows(handle, cfg));
    assert.equal(cycle.dryRun, true);
    assert.deepEqual(cycle.perSession.map(row => row.mode), ['dry-run', 'dry-run', 'dry-run']);
    for (const id of ['s0', 's1', 's2']) {
      assert.equal(lazyCount(state.sessions.get(id)), 0);
      assert.equal(dataOf(state.sessions.get(id), 'derived').value.length, 3);
    }
  } finally {
    handle.stop();
    await handle.flush();
  }
});

test('an append during a yielded reap aborts the pass without losing the new event', installed, async () => {
  const state = world({ count: 0, dir: tempDir('append') });
  // A long session makes the reap repeat over many slices, so an append can land mid-pass.
  const longId = 'long';
  const created = createSession(longId, 300, 512);
  state.sessions.set(longId, created.session);
  state.baselines.set(longId, created.baseline);
  const longFile = path.join(state.dir, `${longId}.zstd`);
  fs.writeFileSync(longFile, zstdLog(created.session.snapshotEvents(), longId));
  state.files.set(longId, longFile);
  state.locateLog = id => state.files.get(String(id)) ?? null;
  const cfg = config(state.dir, {
    keepLastEvents: 1,
    coldKeepLastEvents: 1,
    eventsPerSlice: 1,
    maxReapSessionsPerCycle: 1,
  });
  let clock = 3_000_000;
  const now = () => clock;
  const usage = () => ({ heapUsed: 512 * MB, rss: 600 * MB, external: 0, arrayBuffers: 0 });
  const { handle, manual } = await start(state, cfg, now, usage);
  try {
    let appended = false;
    let steps = 0;
    while (manual.queue.length > 0) {
      manual.step();
      steps += 1;
      if (!appended && lazyCount(created.session) > 0) {
        created.session.append('user/message', {
          id: 'late', role: 'user', source: { kind: 'user' },
          content: [{ type: 'text', text: 'late'.repeat(64) }],
        }, { surfaceOp: 'append' });
        state.ctx.emit('session/event', created.session);
        appended = true;
      }
      if (steps > 5000) throw new Error('append window did not close');
    }
    assert.equal(appended, true);
    assert.equal(created.session.seq, 301);
    assert.notEqual(logOf(created.session).at(-1).__lazy, true);
    const cycle = lastCycle(await readRows(handle, cfg));
    assert.equal(modeOf(cycle, longId), 'changed');
    assert.deepEqual(created.session.deriveMessages().map(message => message.id),
      [...state.baselines.get(longId), 'late']);
  } finally {
    handle.stop();
    await handle.flush();
  }
});

test('a read inside the hot window protects the session from a cold reap', installed, async () => {
  const state = world({ count: 3 });
  const cfg = config(state.dir, { hotWindowMs: 60000 });
  assert.equal(cfg.hotWindowMs, 60000);
  // The lazy handle stamps lastReadAt with Date.now, while the governor receives an injected
  // clock. Stub Date.now to the same synthetic clock so this test exercises the hot window
  // instead of passing because the real epoch is larger than the injected clock.
  const realDateNow = Date.now;
  let clock = 1_000;
  Date.now = () => clock;
  let handle;
  try {
    const started = await start(state, cfg, () => clock,
      () => ({ heapUsed: 512 * MB, rss: 600 * MB, external: 0, arrayBuffers: 0 }));
    handle = started.handle;
    const manual = started.manual;
    manual.run();
    let cycle = lastCycle(await readRows(handle, cfg));
    assert.deepEqual(cycle.perSession.map(row => row.mode), ['hot', 'hot', 'hot']);

    clock += 60001;
    handle.tick();
    manual.run();
    cycle = lastCycle(await readRows(handle, cfg));
    assert.equal(modeOf(cycle, 's0'), 'lazy');
    const target = state.sessions.get('s0');
    const view = logOf(target).find(event => event.__lazy === true);
    assert.ok(view);
    assert.ok(view.data); // Real read: updates the handle's lastReadAt via hydrate.touch.

    clock += 1000;
    handle.tick();
    manual.run();
    cycle = lastCycle(await readRows(handle, cfg));
    assert.equal(modeOf(cycle, 's0'), 'hot');
    assert.equal(lazyCount(target), 2);
  } finally {
    Date.now = realDateNow;
    if (handle) {
      handle.stop();
      await handle.flush();
    }
  }
});

test('missing log lookups do not consume the per-cycle session quota', installed, async () => {
  const state = world({ count: 0, dir: tempDir('missing-quota') });
  for (let index = 0; index < 8; index += 1) addSession(state, `a${index}`, 3, 2048, false);
  const present = addSession(state, 'b0', 3, 2048, true);
  const cfg = config(state.dir, {}, ['maxReapSessionsPerCycle']);
  assert.equal(cfg.maxReapSessionsPerCycle, 8);
  let clock = 6_000_000;
  const now = () => clock;
  const usage = () => ({ heapUsed: 512 * MB, rss: 600 * MB, external: 0, arrayBuffers: 0 });
  const { handle, manual } = await start(state, cfg, now, usage);
  try {
    manual.run();
    const cycle = lastCycle(await readRows(handle, cfg));
    assert.equal(cycle.sessions, 9);
    assert.equal(cycle.perSession.length, 9);
    assert.equal(cycle.globalBudget.selected, 9);
    assert.equal(cycle.globalBudget.byReason['lazy-unavailable'], 8);
    assert.equal(cycle.globalBudget.byReason.lazy, 1);
    assert.equal(modeOf(cycle, 'b0'), 'lazy');
    assert.deepEqual(logOf(present.session).slice(0, 2).map(event => event.__lazy === true), [true, true]);
    assert.equal(lazyCount(state.sessions.get('a0')), 0);
  } finally {
    handle.stop();
    await handle.flush();
  }
});

test('the default max-of-8 sessions is spent across cycles until all 50 short sessions finish', installed, async () => {
  const state = world({ count: 50 });
  const cfg = config(state.dir, {}, ['maxReapSessionsPerCycle']);
  assert.equal(cfg.maxReapSessionsPerCycle, 8);
  let clock = 7_000_000;
  const now = () => clock;
  const usage = () => ({ heapUsed: 512 * MB, rss: 600 * MB, external: 0, arrayBuffers: 0 });
  const { handle, manual } = await start(state, cfg, now, usage);
  const reaped = () => [...state.sessions.values()].filter(session => lazyCount(session) === 2).length;
  try {
    manual.run();
    let cycle = lastCycle(await readRows(handle, cfg));
    assert.equal(cycle.sessions, 50);
    assert.equal(reaped(), 8);
    let rounds = 1;
    let previous = reaped();
    while (reaped() < 50 && rounds < 12) {
      handle.tick();
      manual.run();
      rounds += 1;
      cycle = lastCycle(await readRows(handle, cfg));
      assert.equal(cycle.sessions, 50);
      const current = reaped();
      assert.ok(current > previous, `cycle ${rounds} made no reap progress`);
      previous = current;
    }
    assert.equal(reaped(), 50);
    assert.ok(rounds > 1 && rounds <= 8, `expected 2..8 cycles, got ${rounds}`);
  } finally {
    handle.stop();
    await handle.flush();
  }
});

test('quota-limited global reclamation continues below the high watermark to its low target', installed, async () => {
  const state = world({ count: 12, textSize: 16000 });
  const totalBytes = [...state.sessions.values()].reduce((sum, session) => {
    const ledger = createLedger(session, 1, false);
    const work = updateLedger(ledger, session);
    while (!work.next().done) {}
    return sum + ledger.originalBytes;
  }, 0);
  assert.ok(totalBytes > MB);
  const cfg = config(state.dir, {
    globalResidentMB: 1, maxReapSessionsPerCycle: 1, keepLastEvents: 100,
    pressureMB: 3200,
  });
  const usage = () => ({ heapUsed: MB, rss: MB, external: 0, arrayBuffers: 0 });
  const { handle, manual } = await start(state, cfg, () => 12_000_000, usage);
  try {
    let continuedBelowHigh = false, finished = false;
    for (let round = 0; round < 15; round++) {
      if (round) handle.tick();
      manual.run();
      const budget = lastCycle(await readRows(handle, cfg)).globalBudget;
      if (!budget.overBudget && budget.reclaiming) continuedBelowHigh = true;
      if (!budget.reclaiming && budget.estimateMB <= 0.8) { finished = true; break; }
    }
    assert.equal(continuedBelowHigh, true);
    assert.equal(finished, true);
  } finally {
    handle.stop(); await handle.flush();
  }
});

test('a log replacement during a yielded reap aborts and leaves the replacement untouched', installed, async () => {
  const state = world({ count: 0, dir: tempDir('log-replaced') });
  const created = addSession(state, 'long', 300, 512, true);
  const originalEvents = created.session.snapshotEvents();
  const cfg = config(state.dir, {
    keepLastEvents: 1,
    coldKeepLastEvents: 1,
    eventsPerSlice: 1,
    maxReapSessionsPerCycle: 1,
  });
  let clock = 8_000_000;
  const now = () => clock;
  const usage = () => ({ heapUsed: 512 * MB, rss: 600 * MB, external: 0, arrayBuffers: 0 });
  const { handle, manual } = await start(state, cfg, now, usage);
  let replacement;
  try {
    let replaced = false;
    while (manual.queue.length > 0) {
      manual.step();
      if (!replaced && lazyCount(created.session) > 0) {
        replacement = originalEvents.slice();
        created.session.log = replacement;
        replaced = true;
      }
    }
    assert.equal(replaced, true);
    assert.equal(logOf(created.session), replacement);
    assert.equal(replacement.length, 300);
    assert.equal(lazyCount(created.session), 0);
    const cycle = lastCycle(await readRows(handle, cfg));
    assert.equal(modeOf(cycle, 'long'), 'changed');
  } finally {
    handle.stop();
    await handle.flush();
  }
});

test('a session disposed during a yielded reap aborts without throwing', installed, async () => {
  const state = world({ count: 0, dir: tempDir('disposed') });
  const created = addSession(state, 'long', 300, 512, true);
  const cfg = config(state.dir, {
    keepLastEvents: 1,
    coldKeepLastEvents: 1,
    eventsPerSlice: 1,
    maxReapSessionsPerCycle: 1,
  });
  let clock = 9_000_000;
  const now = () => clock;
  const usage = () => ({ heapUsed: 512 * MB, rss: 600 * MB, external: 0, arrayBuffers: 0 });
  const { handle, manual } = await start(state, cfg, now, usage);
  try {
    let disposed = false;
    while (manual.queue.length > 0) {
      manual.step();
      if (!disposed && lazyCount(created.session) > 0) {
        state.sessions.delete('long');
        state.ctx.emit('session/disposed', created.session);
        disposed = true;
      }
    }
    assert.equal(disposed, true);
    assert.equal(lazyCount(created.session), 1);
    assert.equal(handle.records.has('long'), false);
    const rows = await readRows(handle, cfg);
    const cycle = lastCycle(rows);
    assert.equal(modeOf(cycle, 'long'), 'changed');
    assert.equal(rows.filter(row => row.event === 'cycle-error').length, 0);
  } finally {
    handle.stop();
    await handle.flush();
  }
});

test('real SessionStore forks stay identical before and after lazy replacement', installed, async () => {
  assert.equal(typeof SessionStore, 'function');
  const { state, store } = storeContext(tempDir('fork'));
  const source = store.create('src');
  for (let index = 0; index < 4; index += 1) {
    source.append('user/message', {
      id: `src-m${index}`, role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: `fork:${index}:` + 'y'.repeat(512) }],
    }, { surfaceOp: 'append' });
  }
  const sourceBaseline = source.deriveMessages().map(message => message.id);
  const before = store.fork(source);
  const beforeMessages = before.deriveMessages();
  const file = path.join(state.dir, 'src.zstd');
  fs.writeFileSync(file, zstdLog(source.snapshotEvents(), 'src'));
  state.files.set('src', file);
  const cfg = config(state.dir, { maxReapSessionsPerCycle: 1 });
  let clock = 10_000_000;
  const now = () => clock;
  const usage = () => ({ heapUsed: 512 * MB, rss: 600 * MB, external: 0, arrayBuffers: 0 });
  const { handle, manual } = await start(state, cfg, now, usage);
  try {
    manual.run();
    const cycle = lastCycle(await readRows(handle, cfg));
    assert.equal(modeOf(cycle, 'src'), 'lazy');
    assert.equal(lazyCount(source), 3);
    assert.deepEqual(source.deriveMessages().map(message => message.id), sourceBaseline);
    const after = store.fork(source);
    assert.notEqual(after.id, before.id);
    assert.deepEqual(after.deriveMessages(), beforeMessages);

    // The fork shim is service-owned: stopping the governor must not strand lazy views.
    handle.stop();
    const afterStop = store.fork(source);
    assert.notEqual(afterStop.id, after.id);
    assert.deepEqual(afterStop.deriveMessages(), beforeMessages);
  } finally {
    handle.stop();
    await handle.flush();
  }
});

function compactedSession(state, id, history = 2200, tail = 16) {
  const session = state.ctx.sessions.prepare ? state.ctx.sessions.create(id) : Session.create(id);
  session.append('system/message', {
    turn: 0, step: 0,
    message: { id: `${id}-system`, role: 'system', source: { kind: 'system-prompt' },
      content: [{ type: 'text', text: 'preserved system prompt' }] },
  }, { surfaceOp: 'append' });
  const message = index => ({ id: `${id}-m${index}`, role: 'user', source: { kind: 'user' },
    content: [{ type: 'text', text: `history:${index}:` + 'x'.repeat(1024) }] });
  for (let index = 1; index <= history; index++) session.append('user/message', message(index), { surfaceOp: 'append' });
  session.append('user/message', message('summary'), {
    surfaceOp: { op: 'replace', startSeq: 1, endSeq: history },
    sourceEventSeqs: Array.from({ length: history }, (_, index) => index + 1),
  });
  for (let index = 0; index < tail; index++) session.append('user/message', message(`tail-${index}`), { surfaceOp: 'append' });
  session.deriveMessages();
  state.sessions.set(id, session);
  state.agents.set(id, { status: 'running', phase: { kind: 'running' } });
  const file = path.join(state.dir, `${id}.zstd`);
  fs.writeFileSync(file, zstdLog(session.snapshotEvents(), id));
  state.files.set(id, file);
  return session;
}

const largeUsage = () => ({ heapUsed: 512 * MB, rss: 600 * MB, external: 0, arrayBuffers: 0 });

test('running compacted history obeys the default 2000-event tail without touching the active surface', installed, async () => {
  const { state, store } = storeContext(tempDir('active-history'));
  const source = compactedSession(state, 'active-history');
  const snapshot = source.snapshotEvents();
  const values = JSON.parse(JSON.stringify(snapshot));
  const messages = source.deriveMessages();
  const history = source.toolHistory();
  const nodes = [...source.surface.nodes];
  const derived = dataOf(source, 'derived').value;
  const generation = source.surface.contentGeneration;
  const forkBefore = store.fork(source).deriveMessages();
  const cfg = config(state.dir, { keepLastEvents: DEFAULTS.keepLastEvents, keepLastMB: 1,
    floorMaxEvents: 4, types: '*', eventsPerSlice: 128, globalResidentMB: 0 });
  const cut = Math.min(source.seq - 2000, nodes[1]);
  const { handle, manual } = await start(state, cfg, () => 20_000_000, largeUsage);
  try {
    manual.run();
    assert.equal(lazyCount(source), cut - 1, 'running must reclaim old durable history, preserving the system head');
    for (const seq of nodes) assert.strictEqual(source.eventAt(seq), snapshot[seq]);
    for (let seq = cut; seq < source.seq; seq++) assert.strictEqual(source.eventAt(seq), snapshot[seq]);
    assert.strictEqual(dataOf(source, 'derived').value, derived, 'active derived cache is never dropped');
    assert.equal(source.surface.contentGeneration, generation);
    assert.deepEqual(source.deriveMessages(), messages);
    assert.deepEqual(source.toolHistory(), history);
    assert.deepEqual(snapshot, values, 'old reader retains its immutable original events');
    assert.deepEqual(JSON.parse(JSON.stringify(source.snapshotEvents())), values);
    assert.deepEqual(store.fork(source).deriveMessages(), forkBefore);
    const cycle = lastCycle(await readRows(handle, cfg));
    assert.equal(modeOf(cycle, source.id), 'active-archive');
    assert.equal(cycle.perSession.find(row => row.id === source.id).droppedDerived, 0);
    handle.stop();
    assert.deepEqual(store.fork(source).deriveMessages(), forkBefore);
  } finally { handle.stop(); await handle.flush(); }
});

test('running archival keeps making progress while new events append across measurement and replacement yields', installed, async () => {
  const state = world({ count: 0, dir: tempDir('active-appends') });
  const source = compactedSession(state, 'active-appends', 600, 8);
  const values = JSON.parse(JSON.stringify(source.snapshotEvents()));
  const cfg = config(state.dir, { keepLastEvents: 4, eventsPerSlice: 8, globalResidentMB: 0 });
  const { handle, manual } = await start(state, cfg, () => 21_000_000, largeUsage);
  try {
    let appended = 0, previousLazy = 0;
    while (manual.step()) {
      const count = lazyCount(source);
      if ((handle.records.get(source.id)?.measuredTo > 0 && appended === 0)
        || (count > previousLazy && appended < 40)) {
        const event = source.append('user/message', {
          id: `live-${appended}`, role: 'user', source: { kind: 'user' },
          content: [{ type: 'text', text: 'new undurable active input' }],
        }, { surfaceOp: 'append' });
        state.ctx.emit('session/event', source, event);
        appended++;
      }
      previousLazy = count;
    }
    assert.equal(appended, 40);
    assert.equal(lazyCount(source), 600, 'append-only traffic must not starve old-prefix reclamation');
    assert.deepEqual(JSON.parse(JSON.stringify(source.snapshotEvents(0, values.length))), values);
    assert.equal(source.deriveMessages().at(-1).id, 'live-39');
    assert.ok(logOf(source).slice(values.length).every(event => !event.__lazy));
    const cycle = lastCycle(await readRows(handle, cfg));
    assert.equal(modeOf(cycle, source.id), 'active-archive');
    assert.equal(cycle.globalBudget.complete, false, 'new tail is not claimed as fully measured');
  } finally { handle.stop(); await handle.flush(); }
});

test('running archival never uses the idle byte or floor clamp to cross the current surface', installed, async () => {
  const state = world({ count: 0, dir: tempDir('active-wide-surface') });
  const source = compactedSession(state, 'active-wide-surface', 16, 1500);
  const nodes = [...source.surface.nodes], before = source.snapshotEvents();
  const cfg = config(state.dir, { keepLastEvents: 4, keepLastMB: 1, coldKeepLastMB: 0,
    floorMaxEvents: 4, types: '*', eventsPerSlice: 128 });
  const { handle, manual } = await start(state, cfg, () => 22_000_000, largeUsage);
  try {
    manual.run();
    assert.equal(lazyCount(source), 16);
    for (const seq of nodes) assert.strictEqual(source.eventAt(seq), before[seq]);
    const row = lastCycle(await readRows(handle, cfg)).perSession[0];
    assert.equal(row.activeFrom, 17);
    assert.ok(row.warmFrom > row.activeFrom, 'the idle window would cross the surface in this fixture');
    assert.equal(row.floorTrimmed, false, 'actual active cut respects the surface');
  } finally { handle.stop(); await handle.flush(); }
});

test('active archival stops at yield when phase, surface safety, lifecycle or log identity changes', installed, async () => {
  for (const change of ['maintenance', 'unknown-phase', 'surface', 'replacement', 'log', 'truncate', 'dispose', 'stop']) {
    const state = world({ count: 0, dir: tempDir(`active-${change}`) });
    const source = compactedSession(state, 'active', 40, 4);
    const cfg = config(state.dir, { keepLastEvents: 4, types: '*', eventsPerSlice: 1 });
    const { handle, manual } = await start(state, cfg, () => 23_000_000, largeUsage);
    try {
      while (manual.queue.length && lazyCount(source) === 0) manual.step();
      const count = lazyCount(source);
      assert.ok(count > 0);
      if (change === 'maintenance') state.agents.set(source.id, { status: 'idle', phase: { kind: 'maintenance' } });
      if (change === 'unknown-phase') state.agents.set(source.id, { status: 'running', phase: { kind: 'foreign' } });
      if (change === 'surface') dataOf(dataOf(source, 'surfaceManager').value, '_state').value.nodes.push(10);
      if (change === 'replacement') {
        source.append('user/message', { id: 'new-summary', role: 'user', source: { kind: 'user' }, content: [] },
          { surfaceOp: { op: 'replace', startSeq: 41, endSeq: 44 }, sourceEventSeqs: [41, 42, 43, 44] });
        state.ctx.emit('session/event', source);
      }
      if (change === 'log') source.log = [...source.log];
      if (change === 'truncate') source.log.length--;
      if (change === 'dispose') { state.sessions.delete(source.id); state.ctx.emit('session/disposed', source); }
      if (change === 'stop') handle.stop();
      manual.run();
      assert.equal(lazyCount(source), count, `${change} must stop the next replacement batch`);
    } finally { handle.stop(); await handle.flush(); }
  }
});

test('running archival retains undurable prefix events and retries them after persistence catches up', installed, async () => {
  const state = world({ count: 0, dir: tempDir('active-durable') });
  const source = compactedSession(state, 'active-durable', 40, 4);
  const events = source.snapshotEvents(), file = state.files.get(source.id);
  fs.writeFileSync(file, zstdLog(events.slice(0, 11), source.id));
  const cfg = config(state.dir, { keepLastEvents: 4, eventsPerSlice: 8 });
  const { handle, manual } = await start(state, cfg, () => 24_000_000, largeUsage);
  try {
    manual.run();
    assert.equal(lazyCount(source), 10);
    assert.equal(handle.records.get(source.id).decidedThrough, 11);
    assert.strictEqual(source.eventAt(11), events[11]);
    const lines = events.slice(11).map(event => JSON.stringify(event)).join('\n') + '\n';
    fs.appendFileSync(file, zlib.zstdCompressSync(Buffer.from(lines)));
    handle.tick(); manual.run();
    assert.equal(lazyCount(source), 40);
    assert.equal(handle.records.get(source.id).decidedThrough, 41);
    assert.deepEqual(JSON.parse(JSON.stringify(source.snapshotEvents())), events);
  } finally { handle.stop(); await handle.flush(); }
});

test('quota-limited active archival resumes beyond completed batches across cycles', installed, async () => {
  const state = world({ count: 0, dir: tempDir('active-quota') });
  const source = compactedSession(state, 'active-quota', 1600, 4);
  const cfg = config(state.dir, { keepLastEvents: 4, eventsPerSlice: 32, maxReapMBPerCycle: 1 });
  const { handle, manual } = await start(state, cfg, () => 25_000_000, largeUsage);
  try {
    manual.run();
    let previous = 0, previousCursor = 0, cycles = 0;
    for (;;) {
      const count = lazyCount(source), cursor = handle.records.get(source.id).decidedThrough;
      assert.ok(count > previous && cursor > previousCursor, 'each cycle must advance past completed batches');
      assert.ok(cursor > 32, 'completed batch ends are not retry failures');
      const row = lastCycle(await readRows(handle, cfg));
      assert.ok(row.globalBudget.scannedWorkMB <= 1.2, 'each cycle stays within its byte quota plus one batch');
      previous = count; previousCursor = cursor; cycles++;
      if (count === 1600) break;
      assert.ok(cycles < 10);
      handle.tick(); manual.run();
    }
    assert.ok(cycles >= 3, 'the test must cross several quota-limited cycles');
    assert.equal(previous, 1600);
  } finally { handle.stop(); await handle.flush(); }
});

test('stop tears down listeners/timer and a second governor supersedes the first', installed, async () => {
  const state = world({ count: 2 });
  const cfg = config(state.dir, { dryRun: true });
  let clock = 5_000_000;
  const now = () => clock;
  const usage = () => ({ heapUsed: 512 * MB, rss: 600 * MB, external: 0, arrayBuffers: 0 });
  const first = await start(state, cfg, now, usage);
  try {
    first.manual.run();
    assert.ok(lastCycle(await readRows(first.handle, cfg)));
    const timer = state.ctx.timers.at(-1);
    assert.equal(timer.active, true);
    first.handle.stop();
    assert.equal(timer.active, false);
    assert.equal(state.ctx.listeners.size, 0);
    assert.equal(first.handle.records.size, 0);
    assert.equal(first.handle.runner.running, false);
    first.handle.tick();
    assert.equal(first.manual.queue.length, 0);

    const second = await start(state, cfg, now, usage);
    try {
      second.manual.run();
      const cycle = lastCycle(await readRows(second.handle, cfg));
      assert.equal(cycle.perSession.length, 2);
      assert.equal(second.handle.records.size, 2);
      assert.equal(state.ctx.timers.at(-1).active, true);
    } finally {
      second.handle.stop();
      await second.handle.flush();
    }
  } finally {
    first.handle.stop();
    await first.handle.flush();
    clearHydration();
  }
});
