// Offline benchmark. No runtime services, real logs, user messages or disk I/O.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { receiptFold } from '../contracts.js';
import { Collaboration } from '../core.js';

const events = [];
for (let i = 0; i < 1000; i++) {
  const message = { id: `collab-message-${i}` };
  events.push({ type: 'agent/inbox/spliced', seq: events.length, data: { inserted: [message] } });
  events.push({ type: 'user/message', seq: events.length, data: message });
}
let enumerations = 0;
const receipts = new Proxy({}, { ownKeys(target) { enumerations++; return Reflect.ownKeys(target); } });
const folded = events.reduce(receiptFold, { receipts });
assert.equal(folded.receipts['collab-message-999'].admittedSeq, 1999);
const history = [...Array(98000).fill({ type: 'turn/end' }), ...events];
const foldTimes = [];
for (let i = 0; i < 5; i++) {
  const start = performance.now();
  const state = events.reduce(receiptFold, { receipts: {} });
  foldTimes.push(performance.now() - start);
  assert.equal(state.receipts['collab-message-999'].admittedSeq, 1999);
}
let opens = 0, disposals = 0;
const table = new Map();
const service = new Collaboration({
  sessions: { get() {} },
  sessionQuery: { async observeSession() { opens++; return { events: history, [Symbol.dispose]() { disposals++; } }; } },
}, { table: () => table });
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const samples = [], firstTurn = [];
for (let i = 0; i < 5; i++) {
  const record = { id: `r-${i}`, kind: 'send', to: 'closed', state: 'accepted', message: { id: `collab-message-${i}` } };
  await service.reconcile(record);
  const start = performance.now();
  const probe = yieldTurn().then(() => performance.now() - start);
  const found = await service.readEvidenceFor('closed', [record]);
  samples.push(performance.now() - start);
  firstTurn.push(await probe);
  assert.deepEqual(found.get(record.id), { acceptedSeq: i * 2, admittedSeq: i * 2 + 1 });
}
assert.equal(disposals, opens);
console.log(JSON.stringify({ events: history.length, enumerations, settledReads: opens - 5,
  receiptsMedianMs: median(foldTimes), logMedianMs: median(samples), firstTurnMedianMs: median(firstTurn) }));
