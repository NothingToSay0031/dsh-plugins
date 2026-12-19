/** Cooperative replay on unpublished writable data. No open Session is patched. */
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { persistedDataClass } from './sessiondata-residency.mjs';

const floor = 2048;
const own = (object, key) => Object.getOwnPropertyDescriptor(object, key)?.value;
function matches(object, name, fragments) {
  const fn = own(Object.getPrototypeOf(object), name);
  if (typeof fn !== 'function' || object[name] !== fn || Object.hasOwn(object, name)) return false;
  const source = Function.prototype.toString.call(fn);
  return fragments.every(part => source.includes(part));
}

// Use the installed registry's two native transitions. No replacement fold,
// synthetic event, fake watermark or cross-session state sharing. Unknown
// shapes retain the normal first-read path.
function supported(registry) {
  return registry && own(registry, 'entries') instanceof Map
    && matches(registry, 'buildCell', ['def.init(header, inheritedEventCount)', 'observedSeq = -1', 'def.apply(state, event)'])
    && matches(registry, 'advanceCell', ['cell.observedSeq + 1', 'seq <= throughSeq', 'view.eventAt(',
      'cell.state = def.apply(cell.state, event)', 'cell.failure = { error }', 'cell.observedSeq = SessionSeq(seq)'])
    && matches(registry, 'cellFor', ['entry.cells.get(view)', 'this.buildCell(', 'entry.cells.set(view, cell)', 'this.advanceCell(']);
}

export async function warmStates(service, data, cfg, current) {
  const start = performance.now();
  const stats = { prepared: 0, skipped: 0, slices: 0, maxSliceMs: 0 };
  const finish = status => ({ ...stats, status, elapsedMs: performance.now() - start });
  try {
    if (!persistedDataClass || Object.getPrototypeOf(data) !== persistedDataClass.prototype
      || data.seq < floor) return finish('ineligible');
    const registry = service.states;
    if (!supported(registry)) return finish('unsupported');
    const view = data.readonlyView(), end = view.seq;
    const entries = registry.entries, pending = [];
    const active = () => current() && service.states === registry && registry.entries === entries
      && view.seq === end && data.readonlyView() === view;
    const live = ({ key, entry }) => entries.get(key) === entry && entry.refs > 0 && !entry.cells.has(view);
    for (const [key, entry] of entries) {
      if (!(entry.cells instanceof WeakMap) || !entry.def || entry.def.key !== key) return finish('unsupported');
      const item = { key, entry, cell: null, failed: false };
      if (live(item)) pending.push(item);
    }
    if (!pending.length) return finish('empty');
    const count = cfg.eventsPerSlice ?? 128, ms = cfg.sliceBudgetMs ?? 8;
    // Several registered keys consume the same event. Amortize scheduling
    // across them without increasing the number of distinct events in a turn.
    // Still check the wall budget after each individual key's small block.
    const maxApplications = count * Math.min(32, Math.max(1, Math.floor(pending.length / 4)));
    let since = start, work = 0, firstSeq = 0;
    // Block across keys to keep readers on the same compressed frame. Limit
    // even a single key's uninterrupted step when the payload is expensive.
    const block = Math.min(16, count);
    for (let i = 0; i < end; i += block) {
      const through = Math.min(end, i + block) - 1;
      if (work && through - firstSeq + 1 > count) {
        stats.maxSliceMs = Math.max(stats.maxSliceMs, performance.now() - since);
        stats.slices++;
        await yieldTurn();
        since = performance.now(); work = 0;
      }
      let progressed = false;
      for (const pair of pending) {
        if (!active()) return finish('interrupted');
        if (pair.failed || !live(pair)) continue;
        progressed = true;
        const { def } = pair.entry;
        try {
          pair.cell ??= registry.buildCell(def, view.header, view.inheritedEventCount, []);
          registry.advanceCell(def, pair.cell, view, through);
          if (pair.cell.failure !== undefined || pair.cell.observedSeq !== through) pair.failed = true;
        } catch { pair.failed = true; }
        const elapsed = performance.now() - since;
        if (!work) firstSeq = i;
        work += through - i + 1;
        if (elapsed >= ms || work >= maxApplications) {
          stats.slices++;
          stats.maxSliceMs = Math.max(stats.maxSliceMs, elapsed);
          await yieldTurn();
          since = performance.now(); work = 0;
        }
      }
      if (!progressed) break;
    }
    if (!active()) return finish('interrupted');
    // Only whole cells of the same registration generation can become visible.
    // A reader that got there first wins. Failed keys retry via native first read.
    for (const pair of pending) {
      if (pair.failed || !live(pair) || pair.cell?.observedSeq !== end - 1) { stats.skipped++; continue; }
      pair.entry.cells.set(view, pair.cell);
      stats.prepared++;
    }
    stats.maxSliceMs = Math.max(stats.maxSliceMs, performance.now() - since);
    if (work) stats.slices++;
    return finish('complete');
  } catch { return finish('fallback'); }
}

/** Writable restore only. Never precompute unrelated keys for a read-only lookup. */
export function installRestoreWarmup(service, cfg, current, record) {
  if (!service || !persistedDataClass || !Object.isExtensible(service) || !supported(service.states)
    || !matches(service, 'openWrite', ['this.openHandle(id, "write", signal)', 'interruptedTurnClosers(read.events)',
      'return new PersistedSessionData(log, this,'])) return null;
  const original = service.openWrite;
  let installed = true;
  async function openWrite(id, signal) {
    const data = await original.call(this, id, signal);
    if (installed && data.seq >= floor) {
      const warmup = await warmStates(service, data, cfg, () => installed && current() && !signal?.aborted);
      if (installed) { try { record({ event: 'restore-warmup', events: data.seq, warmup }); } catch {} }
    }
    return data;
  }
  Object.defineProperty(service, 'openWrite', { value: openWrite, configurable: true, writable: true });
  return () => {
    installed = false;
    if (own(service, 'openWrite') === openWrite) delete service.openWrite;
  };
}
