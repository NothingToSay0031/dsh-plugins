import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './core.test.js';
import { inputs } from '../index.js';
import { Collaboration } from '../core.js';

const createdId = f => [...f.agents.keys()].find(id => id.startsWith('session-collab-'));

test('creator archives its idle collaborator by name and it leaves collaboration', async () => {
  const f = fixture();
  const made = await f.service.createSession(f.a, { title: 'Helper', capability: 1, request_id: 'make' });
  assert.equal(made.status, 'created');
  const id = createdId(f);
  const before = f.requests.size;
  const result = await f.service.archive(f.a, { name: 'Helper' });
  assert.deepEqual(result, { sessionId: id, name: 'Helper', status: 'archived' });
  assert.ok(f.archivedIds.includes(id));
  assert.equal(f.requests.size, before, 'archive writes no delivery record');
  assert.equal((await f.service.discover(f.a)).sessions.some(row => row.sessionId === id), false);
  await assert.rejects(f.service.send(f.a, { target_session_id: id, text: 'x', request_id: 'after-archive' }), e => e.code === 'TARGET_NOT_FOUND');
});

test('only the creator can archive; peers, self and unrelated sessions are refused', async () => {
  const f = fixture();
  await f.service.createSession(f.a, { title: 'Helper', capability: 1, request_id: 'make' });
  const id = createdId(f);
  await assert.rejects(f.service.archive(f.b, { session_id: id }), e => e.code === 'NOT_CREATOR');
  await assert.rejects(f.service.archive(f.b, { name: 'Helper' }), e => e.code === 'NOT_CREATOR');
  await assert.rejects(f.service.archive(f.a, { session_id: 'b' }), e => e.code === 'NOT_CREATOR');
  await assert.rejects(f.service.archive(f.a, { session_id: 'a' }), e => e.code === 'NOT_CREATOR');
  assert.deepEqual(f.archivedIds, []);
});

test('a running collaborator is refused with its activity, never force-stopped', async () => {
  const f = fixture();
  await f.service.createSession(f.a, { title: 'Helper', capability: 1, request_id: 'make' });
  const id = createdId(f);
  f.agents.get(id).status = 'running';
  await assert.rejects(f.service.archive(f.a, { name: 'Helper' }), e => e.code === 'PEER_ACTIVE' && e.message.includes('turn'));
  assert.deepEqual(f.archivedIds, []);
  f.agents.get(id).status = 'idle';
  assert.equal((await f.service.archive(f.a, { name: 'Helper' })).status, 'archived');
});

test('a closed collaborator archives from persistence without waking it', async () => {
  const f = fixture();
  await f.service.createSession(f.a, { title: 'Helper', capability: 1, request_id: 'make' });
  const id = createdId(f);
  const agent = f.agents.get(id);
  f.agents.delete(id);
  f.closedSessions.set(id, { header: agent.session.header });
  const result = await f.service.archive(f.a, { name: 'Helper' });
  assert.equal(result.status, 'archived');
  assert.equal(f.agents.has(id), false, 'archive must not wake a closed collaborator');
  assert.ok(f.archivedIds.includes(id));
});

test('retrying an archive is idempotent by name and by id', async () => {
  const f = fixture();
  await f.service.createSession(f.a, { title: 'Helper', capability: 1, request_id: 'make' });
  const id = createdId(f);
  assert.equal((await f.service.archive(f.a, { name: 'Helper' })).status, 'archived');
  assert.deepEqual(await f.service.archive(f.a, { name: 'Helper' }), { sessionId: id, name: 'Helper', status: 'already-archived' });
  assert.deepEqual(await f.service.archive(f.a, { session_id: id }), { sessionId: id, name: 'Helper', status: 'already-archived' });
});

test('ownership survives send-record pruning', async () => {
  const f = fixture();
  await f.service.createSession(f.a, { title: 'Helper', capability: 1, request_id: 'make' });
  const id = createdId(f);
  const old = Date.now() - 120000;
  for (let i = 0; i < 2100; i++) await f.requests.put(`collab-send-old-${i}`, { id: `collab-send-old-${i}`, kind: 'send', from: 'a', to: 'b', fingerprint: `fp-${i}`, state: 'accepted', createdAt: old, updatedAt: old, body: 'x', threadId: 't' });
  await f.service.pruneRequests();
  assert.ok([...f.requests.entries()].some(([, r]) => r.kind === 'create' && r.to === id), 'the create record is the durable ownership grant');
  assert.equal((await f.service.archive(f.a, { session_id: id })).status, 'archived');
});

test('duplicate collaborator names require an exact session id', async () => {
  const f = fixture();
  await f.service.createSession(f.a, { title: 'Helper', capability: 1, request_id: 'make' });
  const id = createdId(f);
  f.makeClosed('other-helper', 'Helper', 'C:\\test\\wb');
  await assert.rejects(f.service.archive(f.a, { name: 'Helper' }), e => e.code === 'AMBIGUOUS_TARGET' && e.message.includes('session_id'));
  assert.equal((await f.service.archive(f.a, { session_id: id })).status, 'archived');
});

test('unknown ids and native children are not archive targets', async () => {
  const f = fixture();
  f.makeAgent('child', 'child', 'subagent');
  await assert.rejects(f.service.archive(f.a, { session_id: 'missing' }), e => e.code === 'TARGET_NOT_FOUND');
  await assert.rejects(f.service.archive(f.a, { session_id: 'child' }), e => e.code === 'TARGET_NOT_FOUND');
  await assert.rejects(f.service.archive(f.a, { name: 'Nonexistent' }), e => e.code === 'TARGET_NOT_FOUND');
  assert.deepEqual(f.archivedIds, []);
});

test('archive input requires exactly one of session_id or name', () => {
  assert.equal(inputs.collab_archive.safeParse({ name: 'Helper' }).success, true);
  assert.equal(inputs.collab_archive.safeParse({ session_id: 'x' }).success, true);
  assert.equal(inputs.collab_archive.safeParse({}).success, false);
  assert.equal(inputs.collab_archive.safeParse({ name: 'Helper', session_id: 'x' }).success, false);
  assert.equal(inputs.collab_archive.safeParse({ name: 'Helper', stop: true }).success, false);
});

test('discover reports running, idle, closed and blank status', async () => {
  const f = fixture();
  f.makeClosed('cold', 'Cold peer');
  f.makeClosed('blank', 'Blank peer');
  f.markBlank('blank');
  const rows = (await f.service.discover(f.a, { limit: 100 })).sessions;
  const byId = Object.fromEntries(rows.map(row => [row.sessionId, row.status]));
  assert.equal(byId.b, 'idle');
  assert.equal(byId.cold, 'closed');
  assert.equal((await f.service.discover(f.a, { session_id: 'blank' })).sessions[0].status, 'blank');
  f.b.status = 'running';
  assert.equal((await f.service.discover(f.a, { session_id: 'b' })).sessions[0].status, 'running');
});

test('creation is never capped; above the soft threshold the result reminds to archive or reuse', async () => {
  const f = fixture();
  const service = new Collaboration(f.ctx, f.domain, { createdLimit: 2, perMinute: 1000 });
  const a = await service.createSession(f.a, { title: 'One', capability: 1, request_id: 's1' });
  const b = await service.createSession(f.a, { title: 'Two', capability: 1, request_id: 's2' });
  assert.equal(a.status, 'created');
  assert.equal(Object.hasOwn(a, 'hint'), false);
  assert.equal(Object.hasOwn(b, 'hint'), false);
  const c = await service.createSession(f.a, { title: 'Three', capability: 1, request_id: 's3' });
  assert.equal(c.status, 'created', 'no hard cap: creation succeeds past the soft limit');
  assert.match(c.hint, /3 active collaborators/);
  assert.match(c.hint, /collab_archive/);
  assert.match(c.hint, /reuse/);
  await service.archive(f.a, { name: 'One' });
  await service.archive(f.a, { name: 'Two' });
  assert.equal(service.activeCreatedCount(f.a.id), 1, 'archived collaborators stop counting');
  const d = await service.createSession(f.a, { title: 'Four', capability: 1, request_id: 's4' });
  assert.equal(d.status, 'created');
  assert.equal(Object.hasOwn(d, 'hint'), false, 'active count is back to 2 (Three + Four)');
});

test('the default soft threshold is 64', () => {
  const f = fixture();
  assert.equal(f.service.createdLimit, 64);
});