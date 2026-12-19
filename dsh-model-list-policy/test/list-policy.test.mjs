import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, Config, lastActivity } from '../index.js';

const hour = 3_600_000;
const now = 1_800_000_000_000;
const row = (name, status = 'inactive') => ({ name, status, description: name });
const event = (seq, type, time, data = {}) => ({ seq, type, time, data });
const observation = (time, events = [], inheritedEventCount = 0) => ({
  header: { createdAt: time }, events, inheritedEventCount,
});

function fixture(t, documents = new Map(), config = {}) {
  t.mock.method(Date, 'now', () => now);
  let listener;
  const reads = [], released = [], warnings = [], live = new Map();
  const ctx = {
    on(name, handler) {
      assert.equal(name, 'tools/post-execute'); listener = handler;
      return () => { listener = undefined; };
    },
    agents: { get: id => live.get(id) },
    subagents: { resolveName: async (_agent, name, signal) => { signal.throwIfAborted(); return name; } },
    sessionQuery: { async observeSession(id, options) {
      assert.equal(options.projectionMode, 'none'); options.signal.throwIfAborted();
      reads.push(id);
      const value = documents.get(id);
      if (value instanceof Error) throw value;
      assert.ok(value, `unexpected observation: ${id}`);
      return { ...value, [Symbol.dispose]() { released.push(id); } };
    } },
    logger: { warn: (...args) => warnings.push(args) },
  };
  apply(ctx, config);
  async function run(value, options = {}) {
    let nextCalls = 0;
    const decision = options.decision ?? { kind: 'accept' };
    const result = { isError: false, value, content: [], ...options.result };
    const exec = { name: 'list_agents', agent: { id: 'self' }, signal: new AbortController().signal, ...options.exec };
    const output = await listener(exec, result, async () => { nextCalls++; return decision; });
    assert.equal(nextCalls, 1);
    return { decision: output, value: Object.hasOwn(output, 'value') ? output.value : value };
  }
  return { ctx, run, reads, released, warnings, live };
}

test('24h cutoff removes only old inactive members; root, self, running and diagnostics survive', async t => {
  const f = fixture(t, new Map([
    ['old', observation(now - 24 * hour - 1)],
    ['boundary', observation(now - 24 * hour)],
    ['recent', observation(now - hour)],
    ['live-race', observation(now - 48 * hour)],
  ]));
  f.live.set('live-race', { status: 'running' });
  const entries = [row('lead'), row('self'), row('old'), row('boundary'), row('recent'),
    row('running', 'running'), row('live-race'), row('bad', 'corrupt'),
    row('missing', 'unavailable'), row('unknown', 'unsupported')];
  const frozen = Object.freeze(entries.map(Object.freeze));
  const result = await f.run(frozen);
  assert.deepEqual(result.value.map(item => item.name), entries.filter(item => item.name !== 'old').map(item => item.name));
  assert.equal(frozen.length, 10);
  assert.deepEqual(f.reads, ['old', 'boundary', 'recent']);
  assert.deepEqual(f.released, f.reads);
});

test('expired parent does not suppress active descendant or alter order', async t => {
  const f = fixture(t, new Map([
    ['parent', observation(now - 48 * hour)],
    ['parent/child', observation(now - 48 * hour, [event(0, 'tool/result', now - hour)])],
  ]));
  const result = await f.run([row('lead'), row('parent'), row('parent/child')]);
  assert.deepEqual(result.value.map(item => item.name), ['lead', 'parent/child']);
});

test('activity includes execution and inserted input, excludes inherited events and title edits', () => {
  const old = now - 48 * hour;
  assert.equal(lastActivity(observation(old, [
    event(0, 'assistant/message', now),
    event(1, 'turn/end', old),
    event(2, 'session/title', now),
    event(3, 'agent/inbox/spliced', now, { inserted: [] }),
  ], 1)), old);
  for (const type of ['user/message', 'assistant/message', 'assistant/attempt', 'tool/call',
    'tool/result', 'turn/start', 'turn/end', 'step/start', 'step/end']) {
    assert.equal(lastActivity(observation(old, [event(0, type, now - hour)])), now - hour);
  }
  assert.equal(lastActivity(observation(old, [event(0, 'agent/inbox/spliced', now, { inserted: [{}] })])), now);
  assert.equal(lastActivity(observation(old)), old);
  assert.equal(lastActivity(observation(old, [event(0, 'tool/result', now), event(1, 'turn/end', old)])), now);
});

test('failure to resolve/read one member keeps it and does not stop filtering siblings', async t => {
  const f = fixture(t, new Map([['missing', new Error('offline')], ['old', observation(now - 48 * hour)]]));
  const resolve = f.ctx.subagents.resolveName;
  f.ctx.subagents.resolveName = async (...args) => {
    if (args[1] === 'unresolved') throw new Error('cannot resolve');
    return resolve(...args);
  };
  const result = await f.run([row('missing'), row('unresolved'), row('old')]);
  assert.deepEqual(result.value.map(item => item.name), ['missing', 'unresolved']);
  assert.equal(f.warnings.length, 2);
  assert.deepEqual(f.released, ['old']);
});

test('read-time wake preserves member and releases observation', async t => {
  const f = fixture(t, new Map([['wake', observation(now - 48 * hour)]]));
  const observe = f.ctx.sessionQuery.observeSession;
  f.ctx.sessionQuery.observeSession = async (...args) => {
    const result = await observe(...args);
    f.live.set('wake', { status: 'running' });
    return result;
  };
  assert.deepEqual((await f.run([row('wake')])).value, [row('wake')]);
  assert.deepEqual(f.released, ['wake']);
});

test('next decision is respected, replacement values filtered, additional contexts preserved', async t => {
  const f = fixture(t, new Map([['old', observation(now - 48 * hour)]]));
  const additionalContexts = [{ role: 'user', content: [] }];
  const decision = { kind: 'accept', value: [row('lead'), row('old')], additionalContexts };
  const result = await f.run([row('lead')], { decision });
  assert.deepEqual(result.decision, { ...decision, value: [row('lead')] });
  assert.equal(result.decision.additionalContexts, additionalContexts);
  assert.equal(decision.value.length, 2);
});

test('non-target tools, failures, agent-less calls, blocks and content redactions pass through', async t => {
  const f = fixture(t);
  const block = { kind: 'block', feedback: [{ type: 'text', text: 'denied' }] };
  const redaction = { kind: 'accept', content: [{ type: 'text', text: 'redacted' }] };
  for (const options of [
    { exec: { name: 'collab_discover' } }, { result: { isError: true } },
    { exec: { agent: undefined } }, { decision: block }, { decision: redaction },
  ]) {
    const result = await f.run([row('old')], options);
    assert.deepEqual(result.decision, options.decision ?? { kind: 'accept' });
    assert.deepEqual(result.value, [row('old')]);
  }
  assert.deepEqual(f.reads, []);
});

test('unrecognized result formats pass through without guesses or dropped fields', async t => {
  const f = fixture(t);
  for (const value of [{ agents: [] }, [{ id: 'old' }], [row('lead'), { name: 'new', status: 'new-status' }]]) {
    assert.equal((await f.run(value)).value, value);
  }
  assert.deepEqual(f.reads, []);
});

test('capacity envelope passes through without name resolution or cold reads', async t => {
  const f = fixture(t);
  let resolutions = 0;
  f.ctx.subagents.resolveName = async () => { resolutions++; };
  const value = { running: 1, limit: 128, agents: [row('lead'), ...Array.from({ length: 1000 }, (_, i) => row(String(i)))] };
  assert.equal((await f.run(value)).value, value);
  assert.equal(resolutions, 0);
  assert.equal(f.reads.length, 0);
});

function coldFixture(t, size) {
  const entries = Array.from({ length: size }, (_, i) => row(`child-${i}`));
  const documents = new Map(entries.map(({ name }) => [name, {
    source: 'prepared', revision: 'r1', header: { id: name, createdAt: now - 48 * hour },
    inheritedEventCount: 0, events: [event(0, 'turn/end', now - 25 * hour)],
  }]));
  const f = fixture(t, documents);
  const sessions = new Map();
  const stats = [];
  const persistence = { identity: Symbol(), async stat(id, { signal }) {
    signal.throwIfAborted(); stats.push(id);
    const { header, revision } = documents.get(id);
    return { header, revision };
  } };
  f.ctx.get = key => ({ sessions, sessionPersistence: persistence })[key];
  return { ...f, entries, documents, sessions, persistence, stats };
}

test('128 cold members reuse only unchanged revisions, replace providers, and honor new activity', async t => {
  const f = coldFixture(t, 128);
  assert.deepEqual((await f.run(f.entries)).value, []);
  assert.equal(f.reads.length, 128);
  assert.deepEqual((await f.run(f.entries)).value, []);
  assert.equal(f.stats.length, 256);
  assert.equal(f.reads.length, 128);
  const changed = f.documents.get('child-4');
  changed.revision = 'r2';
  changed.events.push(event(1, 'turn/end', now));
  assert.deepEqual((await f.run(f.entries)).value, [f.entries[4]]);
  assert.equal(f.reads.length, 129);
  f.persistence.identity = Symbol();
  assert.deepEqual((await f.run(f.entries)).value, [f.entries[4]]);
  assert.equal(f.reads.length, 257);
  assert.deepEqual(f.released, f.reads);
});

test('activity cache is bounded and expiration is recomputed even on a hit', async t => {
  const f = coldFixture(t, 513);
  f.documents.get('child-512').events.push(event(1, 'step/end', now - 24 * hour));
  assert.deepEqual((await f.run(f.entries)).value, [f.entries[512]]);
  Date.now.mock.mockImplementation(() => now + 1);
  assert.deepEqual((await f.run([f.entries[512], f.entries[0]])).value, []);
  assert.deepEqual(f.stats.slice(-2), ['child-512', 'child-0']);
  assert.equal(f.reads.length, 514);
});

test('attachment or wake during revision lookup takes precedence over an expired cached time', async t => {
  const f = coldFixture(t, 2);
  await f.run(f.entries);
  const stat = f.persistence.stat;
  f.persistence.stat = async (id, options) => {
    if (id === 'child-0') {
      f.sessions.set(id, { header: { createdAt: now - 48 * hour } });
      const doc = f.documents.get(id);
      doc.source = 'live'; doc.events.push(event(1, 'step/start', now));
    } else f.live.set(id, { status: 'running' });
    return stat(id, options);
  };
  assert.deepEqual((await f.run(f.entries)).value, f.entries);
  assert.equal(f.reads.length, 3);
  assert.equal(f.warnings.length, 0);
});

test('recent live and cold headers need no full observations', async t => {
  const f = coldFixture(t, 128);
  for (const doc of f.documents.values()) doc.header.createdAt = now - hour;
  f.sessions.set('child-0', { header: { createdAt: now - 24 * hour } });
  assert.equal((await f.run(f.entries)).value, f.entries);
  assert.equal(f.reads.length, 0);
  assert.equal(f.stats.length, 127);
});

test('configuration is validated; custom threshold changes filtering', async t => {
  assert.deepEqual(Config.parse({}), { inactiveHours: 24, finishedJobHours: 6 });
  for (const inactiveHours of [0, -1, Infinity, '24']) assert.throws(() => Config.parse({ inactiveHours }));
  assert.throws(() => Config.parse({ typo: 24 }));
  const f = fixture(t, new Map([['old', observation(now - 2 * hour)]]), { inactiveHours: 1 });
  assert.deepEqual((await f.run([row('old')])).value, []);
});

test('cancellation propagates instead of hiding lookup errors and releases acquired observations', async t => {
  const f = fixture(t, new Map([['old', observation(now - 48 * hour)]]));
  const controller = new AbortController();
  const observe = f.ctx.sessionQuery.observeSession;
  f.ctx.sessionQuery.observeSession = async (...args) => {
    const result = await observe(...args);
    controller.abort(new Error('cancelled'));
    return result;
  };
  await assert.rejects(f.run([row('old')], { exec: { signal: controller.signal } }), /cancelled/);
  assert.deepEqual(f.released, ['old']);
  assert.equal(f.warnings.length, 0);
});

test('historical logs work immediately after plugin restart and renewed activity restores member', async t => {
  const documents = new Map([['old', observation(now - 48 * hour)]]);
  assert.deepEqual((await fixture(t, documents).run([row('old')])).value, []);
  documents.get('old').events.push(event(0, 'turn/end', now));
  assert.deepEqual((await fixture(t, documents).run([row('old')])).value, [row('old')]);
});

const jobRow = (id, status, finishedAt) => ({
  id, kind: 'pwsh', label: id, status, startedAt: now - 72 * hour,
  ...(finishedAt === undefined ? {} : { finishedAt }),
});

test('job_list drops completed, killed and failed jobs only after 6h since finish, never start time', async t => {
  const f = fixture(t);
  const entries = Object.freeze([
    jobRow('old-done', 'completed', now - 6 * hour - 1),
    jobRow('old-killed', 'killed', now - 7 * hour),
    jobRow('old-failed', 'failed', now - 7 * hour),
    jobRow('boundary', 'completed', now - 6 * hour),
    jobRow('recent-long-run', 'completed', now - hour),
    jobRow('still-running', 'running', now - 10 * hour),
    jobRow('still-stopping', 'stopping', now - 10 * hour),
    jobRow('no-finish', 'failed'),
    jobRow('future-finish', 'completed', now + hour),
  ].map(Object.freeze));
  const result = await f.run(entries, { exec: { name: 'job_list' } });
  assert.deepEqual(result.value.map(row => row.id), ['boundary', 'recent-long-run', 'still-running',
    'still-stopping', 'no-finish', 'future-finish']);
  assert.equal(entries.length, 9);
  assert.equal(result.value[0], entries[3]);
  assert.deepEqual(f.reads, []);
});

test('job filtering keeps malformed/unknown entries individually and uses configurable finish age', async t => {
  const f = fixture(t, new Map(), { finishedJobHours: 1 });
  const entries = [jobRow('expired', 'completed', now - 2 * hour),
    jobRow('unknown', 'new-status', now - 10 * hour),
    jobRow('invalid-time', 'failed', -1), { id: 'missing-status' }, null];
  assert.deepEqual((await f.run(entries, { exec: { name: 'job_list' } })).value, entries.slice(1));
  for (const finishedJobHours of [0, -1, Infinity, '6']) assert.throws(() => Config.parse({ finishedJobHours }));
});

test('job policy composes with value replacement, preserves blocks/redactions/errors and leaves output/kill alone', async t => {
  const f = fixture(t);
  const old = jobRow('old', 'completed', now - 10 * hour);
  const recent = jobRow('recent', 'completed', now);
  const additionalContexts = [{ role: 'user', content: [] }];
  const replaced = await f.run([], { exec: { name: 'job_list' },
    decision: { kind: 'accept', value: [old, recent], additionalContexts } });
  assert.deepEqual(replaced.decision, { kind: 'accept', value: [recent], additionalContexts });
  for (const options of [
    { exec: { name: 'job_output' } }, { exec: { name: 'job_kill' } },
    { exec: { name: 'job_list' }, result: { isError: true } },
    { exec: { name: 'job_list' }, decision: { kind: 'block', feedback: [] } },
    { exec: { name: 'job_list' }, decision: { kind: 'accept', content: [] } },
  ]) assert.deepEqual((await f.run([old], options)).value, [old]);
  const value = { jobs: [old] };
  assert.equal((await f.run(value, { exec: { name: 'job_list' } })).value, value);
  const controller = new AbortController();
  controller.abort(new Error('cancelled'));
  await assert.rejects(f.run([old], { exec: { name: 'job_list', signal: controller.signal } }), /cancelled/);
});
