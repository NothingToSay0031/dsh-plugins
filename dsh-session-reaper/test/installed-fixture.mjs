// Real installed Session/SessionData constructors, without adding retired APIs to their classes.
import path from 'node:path';
import { createRequire } from 'node:module';
import { materializeLazySeed } from '../fork-compat.mjs';

export const installDir = process.env.DSH_INSTALL_DIR;
const needsElectron = !process.versions.electron && /\.asar(?:[\\/]|$)/i.test(installDir ?? '');
export const installed = { skip: !installDir ? 'requires an explicit installed DSH runtime'
  : needsElectron ? 'Desktop ASAR requires Electron-as-Node; run npm run test:installed' : false };
export const host = !installDir || needsElectron ? null : createRequire(path.join(installDir, 'package.json'));
export const Session = host?.('@deepseek-ai/dsh-session-store').Session ?? null;
export const SessionStore = host?.('@deepseek-ai/dsh-session-store').SessionStore ?? null;
const { ArraySessionData, buildForkCreation } = host?.('@deepseek-ai/dsh-session-data') ?? {};
const { PersistedSessionDataService } = host?.('@deepseek-ai/dsh-session-data-persisted') ?? {};
const { checkSessionLog, buildSessionHeader } = host?.('@deepseek-ai/dsh-session') ?? {};

export function context() {
  const cleanups = [];
  const ctx = {
    reflect: { provide() {} }, events: { dispatch() { return []; } },
    logger: { warn() {}, error() {} }, fiber: { assertActive() {}, state: 2 },
    effect(factory) { const cleanup = factory(); if (typeof cleanup === 'function') cleanups.push(cleanup); return cleanup ?? (() => {}); },
    on() { return () => {}; }, get(name) { return this[name]; },
    inject(keys, apply) { if (keys.includes('sessionData') && this.sessionData) void apply(this); },
  };
  ctx.sessionData = new PersistedSessionDataService(ctx);
  // The real store registers the current request-header/context/tool-history folds.
  ctx.sessions = new SessionStore(ctx);
  return ctx;
}

let shared;
const service = () => (shared ??= context()).sessionData;
export const ownData = (object, key) => {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor : null;
};
export const dataOfSession = session => ownData(session, 'data').value;
export const logOf = session => ownData(session, 'log').value;
export function replaceLog(session, events) {
  session.log = events;
  const data = dataOfSession(session);
  data.events = events.slice();
  data.eventsSnapshot = undefined;
}

export function createSession(id, meta, seed = [], inheritedEventCount = 0, projections = []) {
  const header = buildSessionHeader(id, meta);
  const data = new ArraySessionData(checkSessionLog(id, header, seed, inheritedEventCount, 'snapshot'), service());
  return Session.fromData(data, { mode: 'create', projections });
}

export function restoreSession(id, events, header, inheritedEventCount, eventState = 'snapshot') {
  const data = new ArraySessionData(checkSessionLog(id, header, events, inheritedEventCount, eventState), service());
  return Session.fromData(data, { mode: 'restore' });
}

// Test convenience only: actual Session instances/data remain the installed classes.
let forkSerial = 0;
export function fixtureStore(sessions = new Map()) {
  return {
    get: id => sessions.get(String(id)), list: () => [...sessions.values()],
    create(id) { const session = createSession(id); sessions.set(id, session); return session; },
    fork(source, at = source.seq - 1, id = `fixture-fork-${forkSerial++}`) {
      // ArraySessionData has no persistence-owned fork. Build the current fork contract explicitly.
      const sourceView = { header: source.header, seq: source.seq,
        snapshotEvents: () => materializeLazySeed(source.snapshotEvents()) };
      const fork = buildForkCreation(sourceView, id, { at, meta: { parentSession: source.id } });
      const child = createSession(id, fork.header, fork.options.seed, fork.options.inheritedEventCount);
      return child;
    },
  };
}
