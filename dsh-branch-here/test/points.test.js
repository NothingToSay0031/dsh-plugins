import test from 'node:test';
import assert from 'node:assert/strict';
import { rewindPoints as projection } from '../index.js';

const message = (id, source = { kind: 'user' }) => ({
  id, role: 'user', source, content: [{ type: 'text', text: id }],
});
const splice = (target, inserted, extra = {}) => [
  'agent/inbox/spliced', { target, start: 0, inserted, ...extra },
];
const enqueue = (target, id) => splice(target, [message(id)]);
const remove = (target, extra = {}) => splice(target, [], { removedCount: 1, ...extra });
const begin = turn => ['turn/start', { turn }];
const end = turn => ['turn/end', { turn, reason: { kind: 'completed' } }];
const human = (id, source) => ['user/message', message(id, source), 'append'];
const events = rows => rows.map(([type, data, surfaceOp], seq) => ({
  type, seq, data, time: seq, ...(surfaceOp ? { surfaceOp } : {}),
}));
const fold = rows => events(rows).reduce(projection.apply, projection.init());

test('keeps a candidate through a normal next-step claim', () => {
  const rows = [
    enqueue('next-turn', 'first'), begin(1), remove('next-turn'), human('first'),
    enqueue('next-step', 'steer'), remove('next-step'), human('steer'),
  ];
  assert.deepEqual(fold(rows).points, [[3, -1], [6, 3]]);
});

test('rejects a steering cut when another next-step message is pending', () => {
  const rows = [
    enqueue('next-turn', 'first'), begin(1), remove('next-turn'), human('first'),
    enqueue('next-step', 'steer'), enqueue('next-step', 'second'),
    remove('next-step'), human('steer'),
  ];
  assert.deepEqual(fold(rows).points, [[3, -1], [7, null]]);
});

test('supports canceling a next-turn item before steering it', () => {
  const rows = [
    enqueue('next-turn', 'first'), begin(1), remove('next-turn'), human('first'),
    enqueue('next-turn', 'queued'), remove('next-turn', { outcome: 'canceled' }),
    enqueue('next-step', 'steer'), remove('next-step'), human('steer'),
  ];
  assert.deepEqual(fold(rows).points, [[3, -1], [8, 5]]);
});

test('does not let an injected message consume a user steering candidate', () => {
  const rows = [
    enqueue('next-turn', 'first'), begin(1), remove('next-turn'), human('first'),
    enqueue('next-step', 'steer'),
    human('context', { kind: 'runtime-context' }), human('steer'),
  ];
  assert.deepEqual(fold(rows).points, [[3, -1], [6, null]]);
  assert.equal(fold(rows).pending, 1);
});

test('records no unsafe point after steering cancellation', () => {
  const rows = [
    enqueue('next-turn', 'first'), begin(1), remove('next-turn'), human('first'),
    enqueue('next-step', 'steer'), remove('next-step', { outcome: 'canceled' }), end(1),
  ];
  const state = fold(rows);
  assert.deepEqual(state.points, [[3, -1]]);
  assert.equal(state.steering, null);
  assert.equal(state.cut, 6);
});
