// No disk or profile access. Exercise the actual ledger, including pin changes.
import assert from 'node:assert/strict';
import { createLedger, updateLedger, refreshResidency, coldResidency, VIEW_BYTES } from '../budget.mjs';

const n = 120000, rounds = 60;
const lazy = seq => ({ seq, type: 'tool/result', __lazy: true, __bytes: 2048 });
const session = { id: 'bench', log: Array.from({ length: n }, (_, i) => lazy(i)) };
const record = createLedger(session, 0);
const types = ['tool/result'];
let nodes = 64, checks = 0;
const valid = () => { checks++; return true; };
const capability = { cacheInfo: () => ({ derivedExact: true, projectedExact: true,
  derivedMessages: nodes, derivedNodes: nodes, derivedGeneration: 1, contentGeneration: 1,
  projectedMessages: 1, projectedSeqs: [0], derivedNodeSeqs: Array.from({ length: nodes }, (_, i) => i) }) };
function run(gen) { let r; do { r = gen.next(); } while (!r.done); return r.value; }
function refresh() {
  assert.ok(run(updateLedger(record, session, valid)));
  assert.ok(run(refreshResidency(record, session, capability, valid)));
  assert.equal(record.residentBytes, session.log.length * VIEW_BYTES + nodes * (2048 - VIEW_BYTES));
}
refresh();
function time(label, fn) {
  const times = []; checks = 0;
  for (let i = 0; i < rounds; i++) {
    const start = performance.now(); fn(i); times.push(performance.now() - start);
  }
  times.sort((a,b) => a-b);
  console.log(JSON.stringify({ label, n, rounds, checks, medianMs: times[rounds / 2], p95Ms: times[56] }));
}
time('append+pin', i => { session.log.push(lazy(n+i)); nodes++; refresh(); });
const from = session.log.length - 256;
const cold = () => run(coldResidency(record, from, types, true, valid));
const expected = cold();
time('unchanged cold estimate', () => assert.equal(cold(), expected));
