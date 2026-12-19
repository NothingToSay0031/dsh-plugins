import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './core.test.js';

const batch = () => ({ digest: 'shared summary', batch: [
  { target_session_id: 'b', text: 'one', request_id: 'group-one' },
  { target_session_id: 'b', text: 'two', request_id: 'group-two' },
] });

test('settled single and batch retries skip closed logs while checking request identity', async () => {
  const f = fixture();
  const args = { target_session_id: 'b', text: 'one', request_id: 'retry' };
  const first = await f.service.send(f.a, args);
  const sent = await f.service.send(f.a, batch());
  const second = f.requests.get(sent.items[1].id);
  await f.requests.put(second.id, { ...second, state: 'rejected', error: 'rejected before relay' });
  await f.b.dispose();
  let reads = 0;
  f.ctx.sessionQuery.observeSession = async () => { reads++; throw Error('unexpected cold open'); };
  assert.deepEqual(await f.service.send(f.a, args), first);
  await assert.rejects(f.service.send(f.a, { ...args, text: 'changed' }), error => error.code === 'IDEMPOTENCY_CONFLICT');
  const retried = await f.service.send(f.a, batch());
  assert.deepEqual(retried.items[0], sent.items[0]);
  assert.equal(retried.items[1].status, 'rejected');
  assert.equal(retried.items[1].error, 'rejected before relay');
  assert.equal(reads, 0);
  assert.equal(f.emitted.length, 2);
  await f.service.receipt(second);
  assert.equal(reads, 1, 'explicit evidence lookup still checks the log');
});

test('uncertain batch retries observe each closed target once and never steer again', async () => {
  const f = fixture();
  f.ctx.sessions.flush = async () => false;
  const args = { batch: Array.from({ length: 20 }, (_, i) => ({ target_session_id: 'b', text: `message ${i}`, request_id: `retry-${i}` })) };
  const first = await f.service.send(f.a, args);
  const events = f.b.session.snapshotEvents();
  await f.b.dispose();
  let reads = 0, disposals = 0;
  f.ctx.sessionQuery.observeSession = async () => {
    if (++reads === 1) throw Error('unavailable');
    return { events, [Symbol.dispose]() { disposals++; } };
  };
  const unknown = await f.service.send(f.a, args);
  assert.deepEqual(unknown, first);
  assert.equal(reads, 1);
  const confirmed = await f.service.send(f.a, args);
  assert.equal(reads, 2);
  assert.equal(disposals, 1);
  assert.equal(f.emitted.length, 1);
  for (const [i, item] of confirmed.items.entries()) {
    assert.equal(item.status, 'accepted');
    assert.equal(item.id, first.items[i].id);
    assert.deepEqual(f.requests.get(item.id).evidence, { acceptedSeq: 0, admittedSeq: null });
  }
});

test('one exact batch target gets one relay/flush and independent ids, receipts and replies', async () => {
  const f = fixture(), args = batch();
  const result = await f.service.send(f.a, args);
  assert.equal(f.emitted.length, 1); assert.equal(f.counts().flushes, 1);
  assert.equal(new Set(result.items.map(item => item.id)).size, 2);
  assert.deepEqual(result.items.map(item => item.request_id), ['group-one', 'group-two']);
  const records = result.items.map(item => f.requests.get(item.id));
  assert.equal(records[0].message.id, records[1].message.id);
  assert.equal(records[0].threadId, records[1].threadId);
  assert.ok(records[1].createdAt > records[0].createdAt);
  assert.equal(f.emitted[0][2].content[0].text.split('shared summary').length - 1, 1);
  for (const record of records) {
    assert.equal((await f.service.receipt(record)).accepted, true);
    assert.ok((await f.service.receipt(record)).evidence);
    assert.equal((await f.service.reply(f.b, { message_id: record.id, text: 'answer', request_id: `reply-${record.id}` })).status, 'accepted');
  }
  const before = f.emitted.length;
  await f.service.send(f.a, args); assert.equal(f.emitted.length, before);
});

test('batch partial retries only merge fresh items and thread membership is checked', async () => {
  const f = fixture(), args = batch();
  const initial = await f.service.send(f.a, args);
  const next = { digest: args.digest, batch: [args.batch[0], { target_session_id: 'b', text: 'three', request_id: 'group-three' }] };
  const result = await f.service.send(f.a, next);
  assert.equal(result.items[0].id, initial.items[0].id); assert.equal(f.emitted.length, 2);
  assert.ok(!f.emitted[1][2].content[0].text.includes(initial.items[0].id));
  const threadId = f.requests.get(initial.items[0].id).threadId;
  const more = await f.service.send(f.a, { batch: [{ target_session_id: 'b', thread_id: threadId, text: 'same thread', request_id: 'thread-follow' }] });
  assert.equal(f.requests.get(more.items[0].id).threadId, threadId);
  f.makeAgent('c', 'Other');
  const refused = await f.service.send(f.a, { batch: [{ target_session_id: 'c', thread_id: threadId, text: 'no', request_id: 'wrong-thread' }] });
  assert.equal(refused.items[0].code, 'INVALID_THREAD');
});

test('batch unknown flush never re-steers and cancellation does not deliver prepared input', async () => {
  const f = fixture(), args = batch();
  f.ctx.sessions.flush = async () => { throw new Error('disk'); };
  const unknown = await f.service.send(f.a, args);
  assert.ok(unknown.items.every(item => item.status === 'unknown'));
  await f.service.send(f.a, args); assert.equal(f.emitted.length, 1);
  f.ctx.sessions.flush = async () => true;
  const resolved = await f.service.send(f.a, args);
  assert.ok(resolved.items.every(item => item.status === 'accepted')); assert.equal(f.emitted.length, 1);
  const g = fixture(), abort = new AbortController(), put = g.requests.put;
  g.requests.put = async (id, value) => { await put(id, value); if (value.state === 'prepared') abort.abort(new Error('cancelled')); };
  await assert.rejects(g.service.send(g.a, args, abort.signal), /cancelled/);
  assert.equal(g.emitted.length, 0);
});

test('batch budget and individual failed targets do not bypass boundaries', async () => {
  const f = fixture();
  await assert.rejects(f.service.send(f.a, { batch: [{ target_session_id: 'b', text: 'x'.repeat(9000), request_id: 'budget-one' }, { target_session_id: 'b', text: 'x'.repeat(9000), request_id: 'budget-two' }] }), error => error.code === 'INVALID_INPUT');
  assert.equal(f.emitted.length, 0);
  const result = await f.service.send(f.a, { batch: [{ target_session_id: 'missing', text: 'no', request_id: 'missing' }, { target_session_id: 'b', text: 'yes', request_id: 'present' }] });
  assert.equal(result.items[0].status, 'rejected'); assert.equal(result.items[1].status, 'accepted');
  assert.equal(f.emitted.length, 1);
});

test('a steer failure after insertion stays unknown and never re-delivers', async () => {
  for (const grouped of [false, true]) {
    const f = fixture(), steer = f.b.steer;
    f.b.steer = message => { steer(message); throw new Error('after insertion'); };
    const args = grouped ? batch() : { target_session_id: 'b', text: 'one', request_id: 'steer-once' };
    const first = await f.service.send(f.a, args);
    assert.ok((grouped ? first.items : [first]).every(item => item.status === 'unknown'));
    const retried = await f.service.send(f.a, args);
    assert.ok((grouped ? retried.items : [retried]).every(item => item.status === 'accepted'));
    assert.equal(f.emitted.length, 1);
  }
});

test('failed batch preparation never sends a partial relay; settled records are durable', async () => {
  const f = fixture(), args = batch(), put = f.requests.put;
  let prepared = 0;
  f.requests.put = async (id, record) => {
    if (record.state === 'prepared' && ++prepared === 2) throw new Error('prepare disk error');
    return put(id, record);
  };
  const first = await f.service.send(f.a, args);
  assert.ok(first.items.every(item => item.status === 'rejected'));
  assert.equal(f.emitted.length, 0);
  assert.equal([...f.requests.entries()][0][1].state, 'rejected');
  f.requests.put = put;
  const retried = await f.service.send(f.a, args);
  assert.equal(retried.items[0].status, 'rejected');
  assert.equal(retried.items[1].status, 'accepted');
  assert.equal(f.emitted.length, 1);
  assert.ok(!f.emitted[0][2].content[0].text.includes(first.items[0].id));
});

test('post-delivery persistence failure preserves identities and retries do not steer again', async () => {
  const f = fixture(), args = batch(), put = f.requests.put;
  f.requests.put = async (id, record) => {
    if (record.state === 'accepted') throw new Error('receipt disk error');
    return put(id, record);
  };
  await assert.rejects(f.service.send(f.a, args), /receipt disk error/);
  assert.equal(f.emitted.length, 1);
  f.requests.put = put;
  assert.ok((await f.service.send(f.a, args)).items.every(item => item.status === 'accepted'));
  assert.equal(f.emitted.length, 1);
});

test('receipt reconciliation failure never misreports a delivered batch item as rejected', async () => {
  const f = fixture(), args = batch(), put = f.requests.put;
  f.ctx.sessions.flush = async () => { throw new Error('flush disk error'); };
  await f.service.send(f.a, args);
  f.ctx.sessions.flush = async () => true;
  f.requests.put = async (id, record) => {
    if (record.state === 'accepted') throw new Error('receipt disk error');
    return put(id, record);
  };
  const retried = await f.service.send(f.a, args);
  assert.ok(retried.items.every(item => item.status === 'unknown' && item.error.includes('receipt disk error')));
  assert.equal(f.emitted.length, 1);
});

test('history incremental pages retain same-millisecond sends and enforce ownership and filters', async t => {
  t.mock.method(Date, 'now', () => 1000000);
  const f = fixture();
  const sent = [];
  for (let index = 0; index < 5; index++) sent.push(await f.service.send(f.a,
    { target_session_id: 'b', text: `body-${index}`, request_id: `increment-${index}` }));
  const first = await f.service.history(f.a, { after: sent[0].id, limit: 2, peer_session_id: 'b' });
  assert.deepEqual(first.items.map(item => item.id), [sent[1].id, sent[2].id]);
  assert.equal(first.hasMore, true);
  const next = await f.service.history(f.a, { after: first.nextCursor, limit: 2, peer_session_id: 'b' });
  assert.deepEqual(next.items.map(item => item.id), [sent[3].id, sent[4].id]);
  assert.equal(next.hasMore, false);
  const empty = await f.service.history(f.a, { after: next.nextCursor });
  assert.equal(empty.items.length, 0); assert.equal(empty.nextCursor, next.nextCursor);
  const outsider = f.makeAgent('c', 'Other');
  await assert.rejects(f.service.history(outsider, { message_id: sent[0].id }), error => error.code === 'TARGET_NOT_FOUND');
  await assert.rejects(f.service.history(f.a, { after: sent[0].id, peer_session_id: 'c' }), error => error.code === 'INVALID_CURSOR');
  await assert.rejects(f.service.history(f.a, { before: sent[0].id, cursor: sent[1].id }), error => error.code === 'INVALID_CURSOR');
});
