/** Behavior-verified compatibility, local to the caller: never patches Session prototypes. */
import { createRequire } from 'node:module';
import { types } from 'node:util';
import { isDeepStrictEqual } from 'node:util';
import { resolveDataSession, verifyDataSession, dataResidencyFor } from './sessiondata-residency.mjs';

export const RESIDENCY = Symbol.for('dsh.session.replace-event-residency');
const VERIFIED = new WeakMap();
const DERIVED = new WeakMap();
const ACTIVE = new WeakMap();
const data = (object, key) => {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor : null;
};
const check = (condition) => { if (!condition) throw new Error('unsupported Session residency behavior'); };
const plainArray = (value) => Array.isArray(value) && !types.isProxy(value)
  && Object.getPrototypeOf(value) === Array.prototype;
const countData = (descriptor) => descriptor?.writable === true
  && Number.isSafeInteger(descriptor.value) && descriptor.value >= 0;

/** The same bounded commit is used on the detached probe and on real sessions. */
function adapterFor(session, Session) {
  if (!session || types.isProxy(session) || Object.getPrototypeOf(session) !== Session.prototype) return null;
  const log = data(session, 'log');
  const snapshot = data(session, 'eventsSnapshot');
  if (!log?.writable || !Array.isArray(log.value) || types.isProxy(log.value) || !snapshot?.writable) return null;
  return {
    mode: 'legacy-verified-capability',
    replace(seq, expected, replacement) {
      // No getters or external callbacks inside the commit. Recheck writable data slots each time.
      const current = data(session, 'log');
      const cached = data(session, 'eventsSnapshot');
      if (!current?.writable || current.value !== log.value || !cached?.writable) return false;
      if (!Number.isSafeInteger(seq) || seq < 0) return false;
      const slot = data(current.value, String(seq));
      if (!slot?.writable || slot.value !== expected) return false;
      const replacementSeq = replacement && !types.isProxy(replacement) && data(replacement, 'seq');
      if (!replacementSeq || replacementSeq.value !== seq || !Object.isFrozen(replacement)) {
        throw new Error('event residency replacement must preserve its sequence and be immutable');
      }
      current.value[seq] = replacement;
      session.eventsSnapshot = undefined;
      return true;
    },
  };
}

/**
 * A private projection makes the SurfaceManager's projected-message map observable without
 * touching the core. The projected message is a frozen copy, as the projection contract requires.
 */
const PROBE_PROJECTION = Object.freeze({
  type: 'plugin:residency/rewrite',
  project(event, context) {
    const target = context.nodes.find(seq => seq < event.seq);
    if (target === undefined) return new Map();
    const source = context.messages.get(target) ?? context.events[target - context.baseSeq]?.data;
    if (source === null || typeof source !== 'object' || !Array.isArray(source.content)) return new Map();
    return new Map([[target, Object.freeze({
      ...source,
      content: Object.freeze([Object.freeze({ type: 'text', text: `projected:${String(event.data?.marker ?? '')}` })]),
    })]]);
  },
});

/**
 * Read the private cache seam through own writable data slots only. No getter is invoked, no
 * session/surface method is called, and no event payload is read; every guard is O(1).
 */
function cacheSlots(session, SessionPrototype) {
  if (!session || types.isProxy(session) || Object.getPrototypeOf(session) !== SessionPrototype) return null;
  const log = data(session, 'log');
  const derived = data(session, 'derived');
  const derivedNodes = data(session, 'derivedNodes');
  const derivedGeneration = data(session, 'derivedGeneration');
  const manager = data(session, 'surfaceManager');
  if (!log?.writable || !plainArray(log.value) || !derived?.writable || !plainArray(derived.value)
    || !countData(derivedNodes) || !countData(derivedGeneration)
    || !manager?.writable || !manager.value || types.isProxy(manager.value)) return null;
  const managerLog = data(manager.value, 'log');
  if (!managerLog?.writable || managerLog.value !== log.value) return null;
  const state = data(manager.value, '_state');
  if (!state?.writable || !state.value || types.isProxy(state.value)) return null;
  const nodes = data(state.value, 'nodes');
  const projected = data(state.value, 'projectedMessages');
  const contentGeneration = data(state.value, 'contentGeneration');
  const baseSeq = data(manager.value, 'baseSeq');
  if (!nodes?.writable || !plainArray(nodes.value)
    || !projected?.writable || !projected.value || types.isProxy(projected.value)
    || Object.getPrototypeOf(projected.value) !== Map.prototype
    || !countData(contentGeneration) || !countData(baseSeq)) return null;
  const lastProcessed = data(manager.value, '_lastProcessedSeq');
  const pending = data(manager.value, '_pendingPlan');
  return {
    log: log.value,
    derived: derived.value,
    derivedNodes: derivedNodes.value,
    derivedGeneration: derivedGeneration.value,
    manager: manager.value,
    managerPrototype: Object.getPrototypeOf(manager.value),
    state: state.value,
    statePrototype: Object.getPrototypeOf(state.value),
    surfaceNodes: nodes.value,
    projected: projected.value,
    contentGeneration: contentGeneration.value,
    baseSeq: baseSeq.value,
    lastProcessed: lastProcessed?.value,
    pending: pending?.value && !types.isProxy(pending.value) ? pending.value : null,
  };
}

/** The class probe fixes the exact prototypes; per-instance slots must still match them. */
function cacheSlotsFor(session, capability) {
  const slots = cacheSlots(session, capability.SessionPrototype);
  return slots && slots.managerPrototype === capability.SurfaceManagerPrototype
    && slots.statePrototype === capability.SurfaceStatePrototype ? slots : null;
}

/**
 * The derived cache corresponds to the first `derivedNodes` surface nodes. Yield them lazily so a
 * caller can sweep in slices; this never copies the node array. When `derivedStale` is true the
 * cache still holds messages from a previous content generation, so these current-prefix seqs do
 * not describe its exact pins; callers must then treat derived retention as unknown.
 */
function* derivedNodeSeqs(slots) {
  const nodes = slots.surfaceNodes;
  const end = Math.min(slots.derivedNodes, nodes.length);
  for (let index = 0; index < end; index += 1) yield nodes[index];
}

/**
 * A read-only, O(1)-build snapshot of the private caches. The two iterators are lazy and one-shot:
 * consuming them costs O(entries) but copying them into arrays is the caller's choice. No message
 * object is exposed or retained by this report, and `projectedReclaimable` is always false because
 * SurfaceManager projected messages are deliberately never evicted by this adapter.
 */
function cacheInfoFrom(slots) {
  // A committed append can leave one validated transition pending until the next surface read.
  // Its kind is already known without touching the event payload; a pending content change makes
  // the still-resident derived array stale even before `_state` reflects it.
  const expected = slots.pending ? data(slots.pending, 'expectedSeq') : null;
  const planPending = typeof slots.lastProcessed === 'number' && expected
    && Number.isSafeInteger(expected.value) && slots.lastProcessed < expected.value;
  // A batch commit can leave several events behind without a single `_pendingPlan`; treat their
  // content effect as unknown rather than assuming they were appends.
  const behind = typeof slots.lastProcessed === 'number'
    && Number.isSafeInteger(slots.lastProcessed)
    && slots.lastProcessed < slots.baseSeq + slots.log.length - 1;
  const pending = behind || planPending;
  let pendingContent = false;
  let pendingProjection = false;
  if (planPending) {
    const plan = data(slots.pending, 'plan');
    const kind = plan?.value && !types.isProxy(plan.value) ? data(plan.value, 'kind') : null;
    pendingContent = kind?.value === 'replace' || kind?.value === 'project';
    pendingProjection = kind?.value === 'project';
  } else if (behind) {
    pendingContent = true;
    pendingProjection = true;
  }
  // An empty derived cache retains nothing, so a generation mismatch is harmless until it rebuilds.
  const stale = slots.derived.length > 0
    && (slots.derivedGeneration !== slots.contentGeneration || pendingContent);
  return Object.freeze({
    logLength: slots.log.length,
    derivedMessages: slots.derived.length,
    derivedNodes: slots.derivedNodes,
    derivedGeneration: slots.derivedGeneration,
    contentGeneration: slots.contentGeneration,
    derivedStale: stale,
    // Only an exact report may be used to attribute derived pins to these surface seqs.
    derivedExact: !stale,
    pending: Boolean(pending),
    pendingContent,
    surfaceNodes: slots.surfaceNodes.length,
    projectedMessages: slots.projected.size,
    projectedSeqs: Map.prototype.keys.call(slots.projected),
    derivedNodeSeqs: derivedNodeSeqs(slots),
    // A pending projection will add entries only when the next surface read applies it.
    projectedExact: !pendingProjection,
    projectedReclaimable: false,
    droppable: true,
  });
}

/**
 * Active archival is stricter than idle trimming: every current surface node and the fixed tail
 * stay resident. Read only the verified slots, including the one committed append that the core
 * may not have folded yet. A pending replacement/projection or unknown cache fails closed.
 */
function archiveBoundaryFrom(slots, expectedLog, keepLastEvents) {
  if (!slots || slots.log !== expectedLog || slots.baseSeq !== 0
    || !Number.isSafeInteger(keepLastEvents) || keepLastEvents < 0) return null;
  const info = cacheInfoFrom(slots);
  if (!info.derivedExact || !info.projectedExact) return null;
  const tail = slots.log.length - 1;
  if (slots.lastProcessed !== tail) {
    const pending = slots.pending;
    const expected = pending && data(pending, 'expectedSeq')?.value;
    const event = pending && data(pending, 'event')?.value;
    const plan = pending && data(pending, 'plan')?.value;
    const kind = plan && !types.isProxy(plan) ? data(plan, 'kind')?.value : null;
    if (slots.lastProcessed !== tail - 1 || expected !== tail || event !== slots.log[tail]
      || (plan !== undefined && kind !== 'append')) return null;
  }
  const nodes = slots.surfaceNodes;
  if (nodes.length === 0) return null;
  const headSeq = data(nodes, '0')?.value;
  const head = Number.isSafeInteger(headSeq) && data(slots.log[headSeq] ?? {}, 'type')?.value === 'system/message'
    ? headSeq : -1;
  let floor = null;
  for (let index = 0; index < nodes.length; index++) {
    const seq = data(nodes, String(index))?.value;
    if (!Number.isSafeInteger(seq) || seq < 0 || seq > tail) return null;
    if (index === 0 && head !== -1) continue;
    floor = floor === null ? seq : Math.min(floor, seq);
  }
  // A system-only surface has no useful historical boundary yet.
  if (floor === null) return null;
  return { from: Math.min(Math.max(0, slots.log.length - keepLastEvents), floor), floor, head };
}

/** O(1) projected-map membership; no message is read. Null means the cache seam no longer matches. */
function projectedAtFrom(slots, seq) {
  return Number.isSafeInteger(seq) && seq >= 0 && Map.prototype.has.call(slots.projected, seq);
}

/**
 * Clear only the rebuilable derived cache after rechecking every slot. `expectedLog` must be the
 * exact log array the caller observed; `expectedSeq`, when supplied, must equal its current length.
 * Writes only `derived` and `derivedNodes`, so projected messages, old snapshots, tool history, the
 * surface state, and unknown fields remain untouched. No payload is read and no getter runs.
 */
function dropDerivedFrom(slots, session, expectedLog, expectedSeq) {
  if (!slots || expectedLog !== slots.log) return false;
  if (expectedSeq !== undefined
    && (!Number.isSafeInteger(expectedSeq) || expectedSeq < 0 || expectedSeq !== slots.log.length)) return false;
  const log = data(session, 'log');
  const derived = data(session, 'derived');
  const derivedNodes = data(session, 'derivedNodes');
  const derivedGeneration = data(session, 'derivedGeneration');
  const manager = data(session, 'surfaceManager');
  const state = manager?.writable && manager.value && !types.isProxy(manager.value)
    ? data(manager.value, '_state') : null;
  if (!log?.writable || log.value !== slots.log
    || !derived?.writable || derived.value !== slots.derived
    || !derivedNodes?.writable || derivedNodes.value !== slots.derivedNodes
    || !derivedGeneration?.writable || derivedGeneration.value !== slots.derivedGeneration
    || !manager?.writable || manager.value !== slots.manager
    || !state?.writable || state.value !== slots.state) return false;
  session.derived = [];
  session.derivedNodes = 0;
  return true;
}

/**
 * Verify the private derived-cache seam on a detached Session, including a custom projection whose
 * message must survive dropDerived and a rebuild. The class-level result is cached; a failed or
 * unknown implementation simply never exposes cacheInfo/dropDerived.
 */
function derivedCapability(Session) {
  if (typeof Session !== 'function' || types.isProxy(Session)) return null;
  if (DERIVED.has(Session)) return DERIVED.get(Session);
  DERIVED.set(Session, null); // Also closes recursive verification.
  try {
    const probe = Session.create('reaper-derived-cache-probe', undefined, undefined, undefined, [PROBE_PROJECTION]);
    const slots = cacheSlots(probe, Session.prototype);
    check(slots);
    const message = (id, text) => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
    probe.append('user/message', message('probe-derived-one', 'derived probe'), { surfaceOp: 'append' });
    probe.append(PROBE_PROJECTION.type, { marker: 'one' });
    const first = probe.deriveMessages();
    check(first.length === 1 && first[0]?.id === 'probe-derived-one'
      && first[0]?.content?.[0]?.text === 'projected:one');
    const info = () => {
      const current = cacheSlots(probe, Session.prototype);
      check(current);
      return cacheInfoFrom(current);
    };
    const drop = () => {
      const current = cacheSlots(probe, Session.prototype);
      check(current);
      return dropDerivedFrom(current, probe, current.log, current.log.length);
    };
    const before = info();
    check(before.derivedMessages === 1 && before.derivedNodes === 1 && before.projectedMessages === 1);
    check([...before.projectedSeqs].length === 1);
    check(drop());
    const after = info();
    check(after.derivedMessages === 0 && after.derivedNodes === 0 && after.projectedMessages === 1
      && after.projectedReclaimable === false && after.derivedStale === false && after.derivedExact === true);
    const rebuilt = probe.deriveMessages();
    check(rebuilt.length === 1 && rebuilt[0]?.content?.[0]?.text === 'projected:one');
    probe.append('user/message', message('probe-derived-two', 'derived probe two'), { surfaceOp: 'append' });
    const extended = probe.deriveMessages();
    check(extended.length === 2 && extended[0]?.content?.[0]?.text === 'projected:one'
      && extended[1]?.id === 'probe-derived-two');
    const capability = {
      SessionPrototype: Session.prototype,
      SurfaceManagerPrototype: slots.managerPrototype,
      SurfaceStatePrototype: slots.statePrototype,
    };
    DERIVED.set(Session, capability);
    return capability;
  } catch { return null; }
}

/** True only when dropDerived/cacheInfo passed the detached class-level behavior probe. */
export function verifyDerivedCacheSession(Session) {
  if (verifyDataSession(Session)) return true;
  return derivedCapability(Session) !== null;
}

/** Verify active-history preservation, pending append handling and snapshot semantics on a detached Session. */
function verifyActiveArchive(Session, capability) {
  if (ACTIVE.has(Session)) return ACTIVE.get(Session);
  ACTIVE.set(Session, false);
  try {
    const session = Session.create('reaper-active-archive-probe', undefined, undefined, undefined, [PROBE_PROJECTION]);
    const message = id => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: id }] });
    session.append('system/message', { turn: 0, step: 0,
      message: { id: 'head', role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'head' }] },
    }, { surfaceOp: 'append' });
    session.append('user/message', message('old-one'), { surfaceOp: 'append' });
    session.append('user/message', message('old-two'), { surfaceOp: 'append' });
    session.append('user/message', message('summary'), {
      surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 }, sourceEventSeqs: [1, 2],
    });
    session.append('user/message', message('tail'), { surfaceOp: 'append' });
    const messages = session.deriveMessages(), history = structuredClone(session.toolHistory());
    const snapshot = session.snapshotEvents(), slots = cacheSlotsFor(session, capability);
    const boundary = archiveBoundaryFrom(slots, slots?.log, 1);
    check(boundary?.from === 3 && boundary.head === 0 && boundary.floor === 3);
    const before = structuredClone(snapshot[1]), view = {};
    for (const key of Object.keys(snapshot[1])) Object.defineProperty(view, key, key === 'data'
      ? { enumerable: true, get: () => before.data } : { enumerable: true, value: before[key] });
    Object.freeze(view);
    check(adapterFor(session, Session).replace(1, snapshot[1], view));
    check(session.snapshotEvents() !== snapshot && session.eventAt(1) === view && snapshot[1] !== view);
    check(isDeepStrictEqual(session.deriveMessages(), messages) && isDeepStrictEqual(session.toolHistory(), history));
    check(cacheSlotsFor(session, capability)?.derived === slots.derived);
    session.append('user/message', message('later'), { surfaceOp: 'append' });
    const appended = cacheSlotsFor(session, capability);
    check(archiveBoundaryFrom(appended, slots.log, 1)?.from === 3);
    check(session.deriveMessages().at(-1)?.id === 'later');
    session.append(PROBE_PROJECTION.type, { marker: 'active' });
    check(archiveBoundaryFrom(cacheSlotsFor(session, capability), slots.log, 1) === null);
    session.deriveMessages();
    check(archiveBoundaryFrom(cacheSlotsFor(session, capability), slots.log, 1)?.from === 3);
    check(isDeepStrictEqual(structuredClone(snapshot[1]), before));
    ACTIVE.set(Session, true);
    return true;
  } catch { return false; }
}

/** Attach cache APIs only to an instance whose exact private slots match the verified class. */
function attachDerivedCache(adapter, session, capability) {
  if (!capability || !cacheSlotsFor(session, capability)) return adapter;
  const activeVerified = verifyActiveArchive(capability.SessionPrototype.constructor, capability);
  return {
    ...adapter,
    ...(activeVerified ? {
      archiveBoundary(expectedLog, keepLastEvents) {
        return archiveBoundaryFrom(cacheSlotsFor(session, capability), expectedLog, keepLastEvents);
      },
    } : {}),
    /** O(1) read-only cache report; null when this instance no longer matches the verified seam. */
    cacheInfo() {
      const slots = cacheSlotsFor(session, capability);
      return slots ? cacheInfoFrom(slots) : null;
    },
    /** O(1) projected-map membership without reading the message; null when the seam drifted. */
    projectedAt(seq) {
      const slots = cacheSlotsFor(session, capability);
      return slots ? projectedAtFrom(slots, seq) : null;
    },
    /** See dropDerivedFrom: false is a no-op, never a partial write. */
    dropDerived(expectedLog, expectedSeq) {
      const slots = cacheSlotsFor(session, capability);
      return dropDerivedFrom(slots, session, expectedLog, expectedSeq);
    },
  };
}

/**
 * A detached, tiny Session exercises the existing private-slot seam instead of a release number.
 * This is a semantic compatibility check, NOT proof that future implementations retain no hidden
 * event references. Derived caches and snapshots held by callers may legitimately retain payloads.
 * A failing/unknown implementation is left untouched; only an explicit native API is contractual.
 */
export function verifyLegacySession(Session) {
  if (verifyDataSession(Session)) return true;
  if (typeof Session !== 'function' || types.isProxy(Session)) return false;
  if (VERIFIED.has(Session)) return VERIFIED.get(Session);
  VERIFIED.set(Session, false); // Also closes recursive verification.
  try {
    const session = Session.create('reaper-residency-probe');
    const adapter = adapterFor(session, Session);
    check(adapter);
    const message = (id, text) => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
    session.append('user/message', message('probe-one', 'residency probe one'), { surfaceOp: 'append' });
    const seq = session.seq - 1;
    const original = session.eventAt(seq);
    const originalValue = structuredClone(original);
    const before = session.snapshotEvents();
    const range = session.snapshotEvents(seq, seq + 1);
    const own = session.ownEvents();
    check(Object.isFrozen(before) && Object.isFrozen(range) && Object.isFrozen(own));
    check(before[seq] === original && range[0] === original && own.includes(original));
    const derived = structuredClone(session.deriveMessages());
    const history = structuredClone(session.toolHistory());
    const readSurface = () => ({ nodes: [...session.surface.nodes], replaceGeneration: session.surface.replaceGeneration, contentGeneration: session.surface.contentGeneration });
    const surface = readSurface();
    check(derived.some(value => value.id === 'probe-one'));
    let reads = 0;
    const replacement = {};
    for (const key of Object.keys(original)) {
      Object.defineProperty(replacement, key, key === 'data'
        ? { enumerable: true, get() { reads += 1; return original.data; } }
        : { enumerable: true, value: original[key] });
    }
    Object.freeze(replacement);
    check(adapter.replace(seq, original, replacement));
    check(reads === 0); // The commit must never hydrate the replacement.
    const after = session.snapshotEvents();
    check(after !== before && Object.isFrozen(after) && after[seq] === replacement);
    check(session.eventAt(seq) === replacement);
    check(session.snapshotEvents(seq, seq + 1)[0] === replacement);
    check(session.ownEvents().includes(replacement));
    check(isDeepStrictEqual(structuredClone(session.eventAt(seq)), originalValue) && reads > 0);
    check(isDeepStrictEqual(session.deriveMessages(), derived));
    check(isDeepStrictEqual(session.toolHistory(), history));
    check(isDeepStrictEqual(readSurface(), surface));
    check(before[seq] === original && range[0] === original && own.includes(original));
    check(isDeepStrictEqual(structuredClone(original), originalValue));
    session.append('user/message', message('probe-two', 'residency probe two'), { surfaceOp: 'append' });
    check(session.seq === seq + 2 && session.eventAt(seq + 1)?.seq === seq + 1);
    const appended = session.snapshotEvents();
    check(appended !== after && appended.length === after.length + 1 && appended[seq] === replacement);
    check(after.length === before.length && before[seq] === original && range[0] === original);
    check(session.snapshotEvents(seq, seq + 2)[0] === replacement);
    check(session.ownEvents().includes(replacement));
    const projected = session.deriveMessages();
    check(projected.length === derived.length + 1 && projected.at(-1).id === 'probe-two');
    check(isDeepStrictEqual(projected.slice(0, -1), derived));
    check(isDeepStrictEqual(session.toolHistory(), history));
    check(isDeepStrictEqual(structuredClone(session.eventAt(seq)), originalValue));
    VERIFIED.set(Session, true);
    return true;
  } catch { return false; }
}

/** Resolve from the running Host, never cwd or the plugin's own dependency graph. */
export function resolveLegacySession(anchor = process.env.DSH_INSTALL_DIR ?? null) {
  if (anchor === process.env.DSH_INSTALL_DIR) {
    const Session = resolveDataSession();
    if (Session) return Session;
  }
  try {
    const entry = anchor === null ? process.argv[1] : anchor && `${anchor.replace(/[\\/]$/, '')}/package.json`;
    if (!entry) return null;
    const require = createRequire(entry);
    try {
      const Session = require('@deepseek-ai/dsh-session-store').Session;
      if (verifyDataSession(Session)) return Session;
    } catch { /* An older Host exposes its concrete class from dsh-session. */ }
    const Session = require('@deepseek-ai/dsh-session').Session;
    return verifyLegacySession(Session) ? Session : null;
  } catch { return null; }
}

/** Native capability always wins. No retained live-session registry. */
export function residencyFor(session, LegacySession) {
  if (!session || types.isProxy(session)) return null;
  const native = session[RESIDENCY];
  if (typeof native === 'function') {
    return { mode: 'native', replace: (seq, expected, replacement) => Reflect.apply(native, session, [seq, expected, replacement]) };
  }
  if (native !== undefined) return null;
  if (verifyDataSession(LegacySession)) return dataResidencyFor(session, LegacySession);
  if (!verifyLegacySession(LegacySession)) return null;
  const adapter = adapterFor(session, LegacySession);
  if (!adapter) return null;
  // Probe the cache seam only for instances that already expose the exact-looking private slots.
  const capability = cacheSlots(session, LegacySession.prototype) ? derivedCapability(LegacySession) : null;
  return attachDerivedCache(adapter, session, capability);
}
