/** rc.2 data-backed residency seam. No prototypes or persistence records are modified. */
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { types, isDeepStrictEqual } from 'node:util';

const own = (o, k) => {
  const d = o && Object.getOwnPropertyDescriptor(o, k);
  return d && Object.hasOwn(d, 'value') ? d : null;
};
const array = a => Array.isArray(a) && !types.isProxy(a) && Object.getPrototypeOf(a) === Array.prototype;
const object = o => o !== null && typeof o === 'object' && !types.isProxy(o);
const count = d => d?.writable && Number.isSafeInteger(d.value) && d.value >= 0;
let host = null;
try {
  const anchor = process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, 'package.json')
    : isAbsolute(process.argv[1] ?? '') ? process.argv[1] : null;
  if (anchor) {
    const require = createRequire(anchor);
    const store = require('@deepseek-ai/dsh-session-store');
    const data = require('@deepseek-ai/dsh-session-data');
    const definitions = require('@deepseek-ai/dsh-session');
    // A detached service with no persistence backend supplies the concrete private data class.
    const { Context } = require('@deepseek-ai/cordis');
    const { PersistedSessionDataService } = require('@deepseek-ai/dsh-session-data-persisted');
    const context = new Context();
    try {
      const service = new PersistedSessionDataService(context);
      const sample = await service.create('__reaper_residency_shape__');
      try {
        host = { ...store, ...data, ...definitions, service,
          persistedPrototype: Object.getPrototypeOf(sample) };
      } finally { await sample.close(); }
    } finally { await context.fiber.dispose(); }
  }
} catch { host = null; /* An unavailable or unknown Host leaves this adapter disabled. */ }

export const modernSession = host?.Session ?? null;
// Resolved from the detached *writable* provider probe, never a foreign data's
// constructor. Fork residency must preserve the native private service binding.
export const persistedDataClass = host?.persistedPrototype?.constructor ?? null;
const verified = new WeakMap();
const assert = value => { if (!value) throw new Error('unsupported data-backed residency'); };
let managerPrototype = null;

function slots(session, Session) {
  if (!host || Session !== host.Session || !object(session)
    || Object.getPrototypeOf(session) !== Session.prototype) return null;
  const log = own(session, 'log'), data = own(session, 'data');
  if (!log?.writable || !array(log.value) || !data?.writable || !object(data.value)) return null;
  const proto = Object.getPrototypeOf(data.value);
  if (proto !== host.ArraySessionData.prototype && proto !== host.persistedPrototype) return null;
  // Both exact accepted classes inherit the verified implementation of all event reads/writes.
  const base = host.ReadonlyArraySessionData.prototype;
  for (const key of ['eventAt', 'snapshotEvents', 'readEvents', 'append', 'readonlyView']) {
    if (Object.getOwnPropertyDescriptor(data.value, key)) return null;
    if (data.value[key] !== base[key]) return null;
  }
  const events = own(data.value, 'events'), snapshot = own(data.value, 'eventsSnapshot');
  if (!events?.writable || !array(events.value) || events.value === log.value
    || events.value.length !== log.value.length || !snapshot?.writable) return null;
  const manager = own(session, 'surfaceManager');
  if (!manager?.writable || !object(manager.value)) return null;
  if (managerPrototype && Object.getPrototypeOf(manager.value) !== managerPrototype) return null;
  const managerLog = own(manager.value, 'log'), baseSeq = own(manager.value, 'baseSeq');
  const state = own(manager.value, '_state');
  if (!managerLog?.writable || managerLog.value !== log.value || !count(baseSeq)
    || baseSeq.value !== 0 || !state?.writable || !object(state.value)
    || Object.getPrototypeOf(state.value) !== Object.prototype) return null;
  const nodes = own(state.value, 'nodes'), projected = own(state.value, 'projectedMessages');
  const generation = own(state.value, 'contentGeneration');
  const derived = own(session, 'derived'), derivedNodes = own(session, 'derivedNodes');
  const derivedGeneration = own(session, 'derivedGeneration');
  const last = own(manager.value, '_lastProcessedSeq'), pending = own(manager.value, '_pendingPlan');
  if (!nodes?.writable || !array(nodes.value) || !projected?.writable || !object(projected.value)
    || Object.getPrototypeOf(projected.value) !== Map.prototype || !count(generation)
    || !derived?.writable || !array(derived.value) || !count(derivedNodes) || !count(derivedGeneration)
    || !last?.writable || !Number.isSafeInteger(last.value) || !pending?.writable) return null;
  return { session, owner: data.value, log: log.value, events: events.value, manager: manager.value,
    state: state.value, nodes: nodes.value, projected: projected.value, generation: generation.value,
    derived: derived.value, derivedNodes: derivedNodes.value, derivedGeneration: derivedGeneration.value,
    last: last.value, pending: pending.value };
}

function replace(s, seq, expected, replacement) {
  if (!s || !Number.isSafeInteger(seq) || seq < 0) return false;
  const a = own(s.log, String(seq)), b = own(s.events, String(seq));
  if (!a?.writable || !b?.writable || a.value !== expected || b.value !== expected) return false;
  const identity = object(replacement) && own(replacement, 'seq');
  if (!identity || identity.value !== seq || !Object.isFrozen(replacement)) {
    throw new Error('event residency replacement must preserve its sequence and be immutable');
  }
  // All slots checked before the first write; no getters, callbacks or awaits in the commit.
  s.log[seq] = replacement;
  s.events[seq] = replacement;
  s.owner.eventsSnapshot = undefined;
  return true;
}

function info(s) {
  if (!s) return null;
  const pending = s.last < s.log.length - 1;
  const expected = object(s.pending) && own(s.pending, 'expectedSeq')?.value;
  const plan = object(s.pending) && own(s.pending, 'plan')?.value;
  const kind = object(plan) && own(plan, 'kind')?.value;
  const known = pending && s.last === s.log.length - 2 && expected === s.log.length - 1;
  const pendingContent = pending && (!known || (kind !== undefined && kind !== 'append'));
  const pendingProjection = pending && (!known || kind === 'project');
  const stale = s.derived.length > 0 && (s.derivedGeneration !== s.generation || pendingContent);
  return Object.freeze({ logLength: s.log.length, derivedMessages: s.derived.length,
    derivedNodes: s.derivedNodes, derivedGeneration: s.derivedGeneration,
    contentGeneration: s.generation, derivedStale: stale, derivedExact: !stale,
    pending, pendingContent, surfaceNodes: s.nodes.length, projectedMessages: s.projected.size,
    projectedSeqs: Map.prototype.keys.call(s.projected),
    derivedNodeSeqs: (function* () { for (let i = 0; i < Math.min(s.derivedNodes, s.nodes.length); i++) yield s.nodes[i]; })(),
    projectedExact: !pendingProjection, projectedReclaimable: false, droppable: true,
    // The data service's State Map is deliberately never evicted or rewritten.
    stateReclaimable: false });
}

function boundary(s, expectedLog, keep) {
  if (!s || s.log !== expectedLog || !Number.isSafeInteger(keep) || keep < 0) return null;
  const report = info(s);
  if (!report.derivedExact || !report.projectedExact || s.nodes.length === 0) return null;
  const tail = s.log.length - 1;
  if (s.last !== tail) {
    const p = object(s.pending) && s.pending;
    const plan = p && own(p, 'plan')?.value;
    const kind = object(plan) && own(plan, 'kind')?.value;
    if (s.last !== tail - 1 || own(p, 'expectedSeq')?.value !== tail
      || own(p, 'event')?.value !== s.log[tail] || (plan !== undefined && kind !== 'append')) return null;
  }
  const headSeq = own(s.nodes, '0')?.value;
  const head = Number.isSafeInteger(headSeq) && own(s.log[headSeq], 'type')?.value === 'system/message' ? headSeq : -1;
  let floor = null;
  for (let i = 0; i < s.nodes.length; i++) {
    const seq = own(s.nodes, String(i))?.value;
    if (!Number.isSafeInteger(seq) || seq < 0 || seq > tail) return null;
    if (i === 0 && head !== -1) continue;
    floor = floor === null ? seq : Math.min(floor, seq);
  }
  return floor === null ? null : { from: Math.min(Math.max(0, s.log.length - keep), floor), floor, head };
}

/** Construct tiny detached data, without looking up or opening any profile/session artifacts. */
function probeSession(projections = []) {
  const id = '__reaper_data_residency_probe__';
  const log = host.checkSessionLog(id, host.buildSessionHeader(id), undefined, undefined, 'snapshot');
  return host.Session.fromData(new host.ArraySessionData(log, host.service), { mode: 'create', projections });
}

export function verifyDataSession(Session = modernSession) {
  if (!host || Session !== host.Session || typeof Session !== 'function') return false;
  if (verified.has(Session)) return verified.get(Session);
  verified.set(Session, false);
  try {
    const s = probeSession();
    managerPrototype = Object.getPrototypeOf(s.surfaceManager);
    const message = id => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: id }] });
    s.append('user/message', message('one'), { surfaceOp: 'append' });
    const snapshot = s.snapshotEvents(), original = snapshot[0], before = structuredClone(original);
    const messages = structuredClone(s.deriveMessages());
    let reads = 0;
    const lazy = {};
    for (const key of Object.keys(original)) Object.defineProperty(lazy, key, key === 'data'
      ? { enumerable: true, get() { reads++; return before.data; } } : { enumerable: true, value: before[key] });
    Object.freeze(lazy);
    assert(replace(slots(s, Session), 0, original, lazy) && reads === 0);
    assert(s.eventAt(0) === lazy && s.readonlyView().eventAt(0) === lazy);
    assert(s.snapshotEvents() !== snapshot && snapshot[0] === original);
    assert(isDeepStrictEqual(structuredClone(s.eventAt(0)), before));
    assert(isDeepStrictEqual(s.deriveMessages(), messages));
    s.derived = []; s.derivedNodes = 0;
    assert(isDeepStrictEqual(s.deriveMessages(), messages));
    s.append('user/message', message('two'), { surfaceOp: 'append' });
    assert(s.seq === 2 && s.data.events[1] === s.log[1] && s.snapshotEvents()[0] === lazy);
    assert(s.deriveMessages().at(-1).id === 'two');
    const projection = { type: 'plugin:residency/rewrite', project(event, context) {
      const seq = context.nodes[0];
      const source = context.messages.get(seq) ?? context.events[seq]?.data;
      return new Map([[seq, Object.freeze({ ...source, content: Object.freeze([
        Object.freeze({ type: 'text', text: 'projected' }),
      ]) })]]);
    } };
    const active = probeSession([projection]);
    active.append('user/message', message('old'), { surfaceOp: 'append' });
    active.append('user/message', message('summary'), {
      surfaceOp: { op: 'replace', startSeq: 0, endSeq: 0 }, sourceEventSeqs: [0],
    });
    active.deriveMessages();
    assert(boundary(slots(active, Session), active.log, 0)?.from === 1);
    active.append('user/message', message('tail'), { surfaceOp: 'append' });
    assert(boundary(slots(active, Session), active.log, 0)?.from === 1);
    active.deriveMessages();
    active.append(projection.type, { marker: true });
    assert(boundary(slots(active, Session), active.log, 0) === null);
    active.deriveMessages();
    const projected = active.surfaceManager._state.projectedMessages;
    assert(projected.size === 1 && info(slots(active, Session)).projectedMessages === 1);
    active.derived = []; active.derivedNodes = 0;
    assert(active.deriveMessages()[0]?.content[0]?.text === 'projected');
    assert(active.surfaceManager._state.projectedMessages === projected);
    verified.set(Session, true);
    return true;
  } catch { return false; }
}

export function resolveDataSession() { return verifyDataSession(modernSession) ? modernSession : null; }

// Use an empty, detached Session to obtain the installed incremental validator.
// Only its private scratch log advances. No live session or projection cache is mutated.
export function forkSurface(projections) {
  if (!verifyDataSession()) return null;
  const scratch = slots(probeSession(projections), modernSession);
  if (!scratch || scratch.log.length || typeof scratch.manager.validateNext !== 'function'
    || scratch.manager.projections !== projections) return null;
  return (event, original = event) => {
    const index = scratch.log.length;
    try {
      scratch.manager.validateNext(event);
      scratch.log.push(event);
      if (event !== original) {
        // Commit the pending native plan while its exact candidate is still
        // present. Later projection reads must see only the lightweight view.
        void scratch.manager.nodes;
        scratch.log[index] = original;
      }
    }
    catch (error) {
      throw new Error(`invalid seed event at index ${index}: ${error instanceof Error ? error.message : 'invalid surface metadata'}`);
    }
  };
}

export function dataResidencyFor(session, Session = modernSession) {
  if (!verifyDataSession(Session) || !slots(session, Session)) return null;
  return {
    mode: 'data-backed-verified-capability',
    replace(seq, expected, replacement) { return replace(slots(session, Session), seq, expected, replacement); },
    cacheInfo() { return info(slots(session, Session)); },
    projectedAt(seq) {
      const s = slots(session, Session);
      return s && Number.isSafeInteger(seq) && seq >= 0 ? Map.prototype.has.call(s.projected, seq) : null;
    },
    dropDerived(expectedLog, expectedSeq) {
      const s = slots(session, Session);
      if (!s || expectedLog !== s.log || (expectedSeq !== undefined && expectedSeq !== s.log.length)) return false;
      s.session.derived = []; s.session.derivedNodes = 0;
      return true;
    },
    archiveBoundary(expectedLog, keepLastEvents) { return boundary(slots(session, Session), expectedLog, keepLastEvents); },
  };
}
