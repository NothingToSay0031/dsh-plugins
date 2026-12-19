import test from 'node:test';
import assert from 'node:assert/strict';
import { createLedger, updateLedger, refreshResidency, tailWindow, planGlobalBudget, coldResidency, VIEW_BYTES, noteSubstitution } from '../budget.mjs';
import { eventBytes, lazyEvent, measureEventBytes } from '../lazy.mjs';
import { normalizeConfig, Config } from '../config.mjs';
import { createSliceRunner } from '../scheduler.mjs';

const finish = iterator => { let out; do { out = iterator.next(); } while (!out.done); return out.value; };
const event = (seq, length = 2048) => Object.freeze({ type: 'tool/result', seq, data: { text: 'x'.repeat(length) } });
const known = (derived = [], projected = []) => ({ cacheInfo: () => ({ derivedExact: true, projectedExact: true,
  derivedMessages: derived.length, derivedNodes: derived.length, derivedGeneration: 0, contentGeneration: 0,
  projectedMessages: projected.length, projectedSeqs: projected.values(), derivedNodeSeqs: derived.values() }) });

function setup(count = 1000) {
  const session = { id: 'test', log: Array.from({ length: count }, (_, seq) => event(seq)) };
  const entry = createLedger(session, 1, false);
  assert.equal(finish(updateLedger(entry, session)), true);
  return { session, entry };
}

test('incremental ledger weighs every short event once and updates only the appended tail', () => {
  const { session, entry } = setup(900);
  assert.equal(entry.measuredTo, 900);
  assert.equal(entry.originalBytes, session.log.reduce((sum, item) => sum + eventBytes(item), 0));
  finish(updateLedger(entry, session));
  assert.equal(entry.measuredEvents, 900);
  session.log.push(event(900, 4000));
  finish(updateLedger(entry, session));
  assert.equal(entry.measuredEvents, 901);
});

test('lazy prefix accounting falls but derived/projected aliases are never counted twice or declared freed', () => {
  const { session, entry } = setup(10000);
  const original = [...session.log], bytes = entry.originalBytes;
  for (let at = 0; at < 9000; at++) session.log[at] = Object.freeze(lazyEvent(original[at], at, seq => original[seq]));
  finish(refreshResidency(entry, session, known()));
  assert.equal(entry.lazyEvents, 9000);
  assert.equal(entry.residentBytes, bytes / 10 + 9000 * VIEW_BYTES);
  finish(refreshResidency(entry, session, known([0, 1], [1, 2])));
  assert.equal(entry.residentBytes, bytes / 10 + 8997 * VIEW_BYTES + 3 * entry.weights[0]);
  assert.equal(entry.pinnedBytes, entry.weights[0] * 3);
});

test('mixed substitution, rebinding, truncation and pin changes match full reconciliation', () => {
  const { session, entry } = setup(750);
  finish(refreshResidency(entry, session, known()));
  for (let round = 0; round < 70; round++) {
    if (round === 41) session.log.length = 400;
    if (round === 55) session.log = Array.from({ length: 700 }, (_, i) => event(i, 150));
    session.log.push(event(session.log.length, round));
    finish(updateLedger(entry, session));
    for (let j = 0; j < 22; j++) {
      const seq = (round * 83 + j * 7) % session.log.length;
      const previous = session.log[seq];
      session.log[seq] = { __lazy: true, __bytes: entry.weights[seq], seq };
      noteSubstitution(entry, seq, previous);
    }
    const pins = [round, 2 * round, 3 * round];
    const cap = round % 7 === 1 ? null : known(pins.slice(1), pins.slice(0, 2));
    assert.ok(finish(refreshResidency(entry, session, cap)));
    let bytes = 0, count = 0, pinned = 0;
    for (const item of session.log) {
      const size = entry.weights[item.seq];
      if (!item.__lazy) bytes += size;
      else {
        count++;
        if (!cap || pins.includes(item.seq)) { pinned += size; bytes += Math.max(size, VIEW_BYTES); }
        else bytes += VIEW_BYTES;
      }
    }
    assert.deepEqual([entry.residentBytes, entry.lazyEvents, entry.pinnedBytes], [bytes, count, pinned]);
  }
});

test('unaccounted replacements force a rescan and cancellation cannot publish partial pins', () => {
  const { session, entry } = setup();
  finish(refreshResidency(entry, session, known()));
  session.log[0] = { __lazy: true };
  entry.residencyRevision = 1;
  const pins = known(Array.from({ length: 300 }, (_, i) => i));
  let valid = true;
  const change = refreshResidency(entry, session, pins, () => valid);
  while (change.next().value === 'residency') {}
  valid = false;
  assert.equal(finish(change), false);
  assert.equal(entry.pinned.size, 0);
  finish(refreshResidency(entry, session, pins));
  assert.equal(entry.pinnedBytes, entry.weights[0]);
  assert.equal(entry.lazyEvents, 1);
  session.log = session.log.slice();
  assert.equal(finish(refreshResidency(entry, session, pins)), false);
});

test('one cold prediction is reused only with matching policy, tail and pin generation', () => {
  const { session, entry } = setup();
  finish(refreshResidency(entry, session, known()));
  const predict = (from = 990, drop = false) => coldResidency(entry, from, '*', drop);
  const initial = finish(predict());
  assert.deepEqual(predict().next(), { done: true, value: initial });
  assert.notEqual(finish(predict(970)), initial);
  finish(refreshResidency(entry, session, known([0], [1])));
  assert.equal(finish(predict()), initial + 2 * (entry.weights[0] - VIEW_BYTES));
  assert.equal(finish(predict(990, true)), initial + entry.weights[0] - VIEW_BYTES);
  let live = true;
  const cancelled = coldResidency(entry, 900, '*', true, () => live);
  assert.equal(cancelled.next().done, false);
  live = false;
  assert.equal(finish(cancelled), entry.residentBytes);
  assert.equal(predict(900, true).next().done, false);
});

test('unknown accessors stay uncalled and the budget cannot claim completeness', () => {
  let reads = 0;
  const unknown = { type: 'tool/result', seq: 0, get data() { reads++; return 'bad'; } };
  assert.equal(finish(measureEventBytes(unknown)), Infinity);
  const session = { id: 'unknown', log: [unknown] }, entry = createLedger(session, 1);
  finish(updateLedger(entry, session));
  finish(refreshResidency(entry, session, known()));
  assert.equal(entry.unknownEvents, 1);
  assert.equal(entry.cacheStateKnown, false);
  assert.equal(reads, 0);
  assert.equal(finish(coldResidency(entry, 1, '*', true)), entry.residentBytes);
});

test('a changing derived snapshot across a yield falls back to unknown', () => {
  const { session, entry } = setup(1000);
  let changed = false;
  const cap = { cacheInfo() { return known(changed ? [0] : []).cacheInfo(); } };
  const iterator = refreshResidency(entry, session, cap);
  assert.equal(iterator.next().done, false);
  changed = true;
  finish(iterator);
  assert.equal(entry.cacheStateKnown, false);
});

test('cold prediction honors actual byte cut, excluded types, and non-reclaimable projected pins', () => {
  const { session, entry } = setup(1000);
  finish(refreshResidency(entry, session, known([0, 1, 2], [1])));
  const window = tailWindow(entry, 256, entry.weights[0] * 10);
  assert.equal(window.from, 990);
  const predicted = finish(coldResidency(entry, window.from, ['tool/result'], true));
  assert.equal(predicted, entry.weights[0] * 11 + VIEW_BYTES * 989);
  assert.equal(finish(coldResidency(entry, 990, ['other/type'], true)), entry.originalBytes);
});

test('tail windows preserve the newest oversized event and permit zero-count tails', () => {
  const { entry } = setup(3);
  assert.equal(tailWindow(entry, 2, 1).from, 2);
  assert.equal(tailWindow(entry, 0, 0).from, 3);
});

test('global high/low water selects cold oldest first, protects active rows, and disables at zero', () => {
  const rows = [
    { id: 'active', residentBytes: 300, coldBytes: 0, cold: true, protected: true, lastActivity: 0 },
    { id: 'new', residentBytes: 300, coldBytes: 100, cold: true, lastActivity: 2 },
    { id: 'old', residentBytes: 300, coldBytes: 100, cold: true, lastActivity: 1 },
  ];
  assert.deepEqual([...planGlobalBudget(rows, 800).selected], ['old', 'new']);
  assert.equal(planGlobalBudget(rows, 1000).selected.size, 0);
  assert.equal(planGlobalBudget(rows, 0).selected.size, 0);
  assert.equal(planGlobalBudget(rows, 100).plannedOverage > 0, true);
  // Once triggered, quota-limited work must continue below the high watermark to the low one.
  assert.equal(planGlobalBudget(rows, 1000, 0.8, false, true).selected.size, 1);
  assert.equal(planGlobalBudget(rows, 1200, 0.8, false, true).selected.size, 0);
});

test('cooperative runner yields, refuses overlap, cancels, and silences superseded callbacks', () => {
  const queue = new Map(); let id = 0, clock = 0, steps = 0, done = 0;
  const runner = createSliceRunner({ budgetMs: 2, maxSteps: 2, now: () => clock++,
    schedule: job => { queue.set(++id, job); return id; }, unschedule: key => queue.delete(key),
    onDone: () => done++ });
  function* work() { for (let at = 0; at < 8; at++) { steps++; yield; } return 'ok'; }
  const pump = () => { const [key, job] = queue.entries().next().value; queue.delete(key); job(); };
  assert.equal(runner.start(work), true);
  assert.equal(runner.start(work), false);
  pump(); assert.ok(steps < 8); assert.equal(done, 0);
  while (queue.size) pump();
  assert.equal(done, 1); assert.equal(runner.running, false);
  runner.start(work); runner.close(); assert.equal(queue.size, 0);
});

test('Config retains explicit zero switches and rejects invalid budgets', () => {
  const cfg = normalizeConfig({ globalResidentMB: 0, coldAfterMs: 0 });
  assert.equal(cfg.globalResidentMB, 0); assert.equal(cfg.coldAfterMs, 0);
  assert.throws(() => normalizeConfig({ sliceBudgetMs: -1 }), /sliceBudgetMs/);
  assert.throws(() => normalizeConfig({ globalTargetRatio: 1 }), /globalTargetRatio/);
  assert.ok(Config['~standard'].validate({ types: [] }).issues.length);
});
