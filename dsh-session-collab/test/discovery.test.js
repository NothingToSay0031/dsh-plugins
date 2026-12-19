import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './core.test.js';
import { inputs } from '../index.js';
import { toolSchemas } from '../contracts.js';

test('discover pages the entire unarchived independent corpus without waking Sessions', async () => {
  const f = fixture();
  for (let i = 0; i < 225; i++) f.makeClosed(`cold-${String(i).padStart(3, '0')}`, `History ${i}`);
  f.makeClosed('archived', 'Hidden');
  f.ctx.workspaceRegistry.archivedSessionIds.push('archived');
  f.makeClosed('native-child', 'Hidden child', 'C:\\test\\wa', 'subagent');
  const ids = [];
  let offset = 0;
  do {
    const page = await f.service.discover(f.a, { offset });
    assert.equal(page.total, 226);
    assert.equal(page.limit, 20);
    assert.equal(page.offset, offset);
    assert.ok(page.sessions.length <= 20);
    ids.push(...page.sessions.map(row => row.sessionId));
    offset = page.nextOffset;
  } while (offset !== null);
  assert.equal(new Set(ids).size, 226);
  assert.ok(ids.includes('cold-000'));
  assert.ok(ids.includes('cold-224'));
  assert.equal(f.agents.size, 2);
  assert.equal(f.emitted.length, 0);
  const end = await f.service.discover(f.a, { offset: 999 });
  assert.deepEqual(end.sessions, []);
  assert.equal(end.total, 226);
  assert.equal(end.nextOffset, null);
});

test('cold Sessions participate in workspace, name, and text filters before pagination', async () => {
  const f = fixture();
  f.makeClosed('cold', '梳理整体工作流与三个目标流程');
  f.makeClosed('other', 'Other', 'C:\\test\\wb');
  for (const filter of [{ workspace: 'wa' }, { workspace: 'C:/test/wa/' }, { query: '整体工作流' }, { name: '梳理整体工作流与三个目标流程' }]) {
    const found = await f.service.discover(f.a, { ...filter, limit: 1, include_workspaces: true });
    assert.deepEqual(found.sessions.map(row => row.sessionId), ['cold']);
    assert.equal(found.total, 1);
    assert.equal(found.nextOffset, null);
    assert.equal(found.workspaces.length, 2);
  }
  // Membership, not a similar cwd prefix, determines workspace accounting.
  f.spaces.get('wa').sessionIds = f.spaces.get('wa').sessionIds.filter(id => id !== 'cold');
  f.spaces.get('wb').sessionIds.push('cold');
  assert.equal((await f.service.discover(f.a, { workspace: 'wb', query: '整体工作流' })).total, 1);
});

test('routing by cold id only fetches that title, preserving discovery disambiguation', async () => {
  const f = fixture(), reads = [];
  for (let i = 0; i < 1000; i++) f.makeClosed(`cold-${i}`, 'Same name');
  const read = f.ctx.sessionQuery.readTitleSnapshots;
  f.ctx.sessionQuery.readTitleSnapshots = async ids => { reads.push(...ids); return read(ids); };
  assert.equal((await f.service.closedCandidateById('cold-800')).name, 'Same name');
  assert.equal(await f.service.closedCandidateById('missing'), undefined);
  f.ctx.workspaceRegistry.archivedSessionIds.push('cold-801');
  assert.equal(await f.service.closedCandidateById('cold-801'), undefined);
  assert.deepEqual(reads, ['cold-800']);
  assert.equal((await f.service.discover(f.a, { session_id: 'cold-800' })).sessions[0].ambiguous, true);
});

test('exact id ignores unrelated selectors, but never returns self, archived or native children', async () => {
  const f = fixture();
  f.makeClosed('cold', 'Cold');
  assert.equal((await f.service.discover(f.a, { session_id: 'cold', workspace: 'Z:\\missing', name: 'Wrong', query: 'Wrong' })).total, 1);
  f.makeClosed('child', 'Child', 'C:\\test\\wa', 'subagent');
  f.ctx.workspaceRegistry.archivedSessionIds.push('cold');
  for (const id of ['cold', 'child', 'a', 'missing']) assert.equal((await f.service.discover(f.a, { session_id: id })).total, 0);
});

test('Session records remain discoverable when live without a locally registered Agent', async () => {
  const f = fixture();
  f.makeClosed('detached', 'Detached');
  const list = f.ctx.sessionQuery.listSessions;
  f.ctx.sessionQuery.listSessions = async () => (await list()).map(record => record.header.id === 'detached' ? { ...record, live: true } : record);
  assert.equal((await f.service.discover(f.a, { query: 'Detached' })).total, 1);
});

test('discovery pagination validation and advertised schema agree', async () => {
  const f = fixture();
  const schema = toolSchemas.find(tool => tool.name === 'collab_discover').parameters;
  assert.equal(schema.properties.limit.maximum, undefined);
  assert.equal(schema.properties.offset.minimum, undefined);
  assert.equal(Object.hasOwn(schema.properties, 'include_blank'), false);
  assert.equal(inputs.collab_discover.safeParse({ include_blank: true }).success, true, 'the old flag stays accepted but is not advertised');
  for (const args of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { offset: -1 }, { offset: 0.5 }, { offset: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.equal(inputs.collab_discover.safeParse(args).success, false);
    await assert.rejects(f.service.discover(f.a, args), error => error.code === 'INVALID_INPUT');
  }
});

test('blank Sessions stay out of discovery and never make a visible name look duplicated', async () => {
  const f = fixture();
  f.makeClosed('blank', 'Backend');
  f.markBlank('blank');
  assert.deepEqual((await f.service.discover(f.a)).sessions, [{ sessionId: 'b', name: 'Backend', workspace: 'wb', status: 'idle' }]);
  assert.equal((await f.service.discover(f.a, { name: 'Backend' })).total, 1);
});

test('an explicit blank Session id stays exact and labelled', async () => {
  const f = fixture();
  f.makeClosed('blank', 'Placeholder');
  f.markBlank('blank');
  const exact = await f.service.discover(f.a, { session_id: 'blank', name: 'Wrong', workspace: 'Z:\\missing' });
  assert.equal(exact.total, 1);
  assert.deepEqual(exact.sessions, [{ sessionId: 'blank', name: 'Placeholder', workspace: 'wa', status: 'blank' }]);
});
