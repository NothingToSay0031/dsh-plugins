/** Exact-build compatibility, local to the caller: never patches Session prototypes. */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { types } from 'node:util';

export const RESIDENCY = Symbol.for('dsh.session.replace-event-residency');
const PIN = 'd9911b5e1585bcb142d03ce46eb2990b3fc7c254de5a76d3ffb124bd2469216c';

/** Resolve only the running installation. No imports of another workspace's core. */
export function resolveLegacySession(anchor = process.env.DSH_INSTALL_DIR) {
  try {
    if (!anchor) return null;
    const require = createRequire(`${anchor.replace(/[\\/]$/, '')}/package.json`);
    const file = require.resolve('@deepseek-ai/dsh-session');
    if (createHash('sha256').update(readFileSync(file)).digest('hex') !== PIN) return null;
    if (require('@deepseek-ai/dsh-session/package.json').version !== '0.2.2-rc.3') return null;
    return require('@deepseek-ai/dsh-session').Session;
  } catch { return null; }
}

const data = (object, key) => {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor : null;
};

/** Resolve once per session/tick; native capability always wins. No retained session registry. */
export function residencyFor(session, LegacySession) {
  if (!session || types.isProxy(session)) return null;
  const native = session[RESIDENCY];
  if (typeof native === 'function') {
    return { mode: 'native', replace: (seq, expected, replacement) => Reflect.apply(native, session, [seq, expected, replacement]) };
  }
  if (native !== undefined || !LegacySession || Object.getPrototypeOf(session) !== LegacySession.prototype) return null;
  const log = data(session, 'log');
  const snapshot = data(session, 'eventsSnapshot');
  if (!log?.writable || !Array.isArray(log.value) || types.isProxy(log.value) || !snapshot?.writable) return null;
  return {
    mode: 'legacy-exact-build',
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
      // Issued frozen arrays are NOT mutated: only the Session's own cached reference is dropped.
      current.value[seq] = replacement;
      session.eventsSnapshot = undefined;
      return true;
    },
  };
}
