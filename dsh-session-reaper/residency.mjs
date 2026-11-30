/** Behavior-verified compatibility, local to the caller: never patches Session prototypes. */
import { createRequire } from 'node:module';
import { types } from 'node:util';
import { isDeepStrictEqual } from 'node:util';

export const RESIDENCY = Symbol.for('dsh.session.replace-event-residency');
const VERIFIED = new WeakMap();
const data = (object, key) => {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor : null;
};
const check = (condition) => { if (!condition) throw new Error('unsupported Session residency behavior'); };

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
 * A detached, tiny Session exercises the existing private-slot seam instead of a release number.
 * This is a semantic compatibility check, NOT proof that future implementations retain no hidden
 * event references. Derived caches and snapshots held by callers may legitimately retain payloads.
 * A failing/unknown implementation is left untouched; only an explicit native API is contractual.
 */
export function verifyLegacySession(Session) {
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
  try {
    const entry = anchor === null ? process.argv[1] : anchor && `${anchor.replace(/[\\/]$/, '')}/package.json`;
    if (!entry) return null;
    const require = createRequire(entry);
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
  if (native !== undefined || !verifyLegacySession(LegacySession)) return null;
  return adapterFor(session, LegacySession);
}
