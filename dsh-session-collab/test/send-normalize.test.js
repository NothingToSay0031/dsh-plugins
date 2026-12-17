import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, inputs } from '../index.js';
import { fixture } from './core.test.js';

async function toolHarness() {
  const f = fixture();
  const tools = [], disposers = [];
  const ctx = {
    ...f.ctx,
    storageDomain: { open: async () => f.domain },
    sessionProjections: {
      register: async definition => {
        assert.equal(definition.key, 'localSessionCollabReceipts');
        return {
          stateOf: session => f.states.get(session.header.id),
          readerFor: () => () => undefined,
          dispose: async () => {},
        };
      },
    },
    systemPrompt: { section: () => {} },
    tools: { register: tool => { tools.push(tool); return () => {}; } },
    connection: { fetch: { register: () => {} } },
    effect: callback => { const dispose = callback(); disposers.push(dispose); return dispose; },
    provide: (name, value) => { ctx[name] = value; },
    on: () => () => {},
  };
  await apply(ctx);
  const sendTool = tools.find(tool => tool.name === 'collab_send');
  assert.ok(sendTool, 'collab_send tool is registered');
  return {
    f,
    execute: raw => sendTool.execute(raw, { agent: f.a, signal: new AbortController().signal }),
    dispose: async () => { for (const dispose of disposers.reverse()) await dispose?.(); },
  };
}

test('collab_send drops blank optional strings from batch items without mutating the input', () => {
  const raw = {
    target_name: '', target_session_id: '   ', target_workspace: '', thread_id: '', text: '', request_id: '', digest: '  ',
    batch: [
      { target_name: 'Backend', target_session_id: '', target_workspace: '  ', thread_id: '', text: 'one', request_id: 'batch-one' },
      { target_name: '', target_session_id: 'b', target_workspace: '', thread_id: '   ', text: 'two', request_id: 'batch-two' },
    ],
  };
  const snapshot = structuredClone(raw);
  const parsed = inputs.collab_send.parse(raw);
  assert.deepEqual(parsed, {
    batch: [
      { target_name: 'Backend', text: 'one', request_id: 'batch-one' },
      { target_session_id: 'b', text: 'two', request_id: 'batch-two' },
    ],
  });
  assert.deepEqual(raw, snapshot, 'normalization must not mutate the caller object');

  assert.equal(inputs.collab_send.safeParse({ batch: [{ target_name: 'Backend', text: '', request_id: 'r' }] }).success, false);
  assert.equal(inputs.collab_send.safeParse({ batch: [{ target_name: 'Backend', text: 'x', request_id: '   ' }] }).success, false);
});

test('a non-empty batch wins over top-level single-message fields while digest is kept', () => {
  const parsed = inputs.collab_send.parse({
    target_name: 'Missing', target_session_id: '', target_workspace: 'wb', thread_id: 'thread', text: 'single', request_id: 'single', digest: 'shared summary',
    batch: [{ target_name: 'Backend', text: 'batched', request_id: 'batch-id' }],
  });
  assert.deepEqual(parsed, {
    digest: 'shared summary',
    batch: [{ target_name: 'Backend', text: 'batched', request_id: 'batch-id' }],
  });
});

test('an empty batch falls back to the top-level single send', () => {
  assert.deepEqual(inputs.collab_send.parse({
    target_name: 'Backend', target_workspace: '', text: 'single', request_id: 'single', digest: '  ', batch: [],
  }), { target_name: 'Backend', text: 'single', request_id: 'single' });
  assert.equal(inputs.collab_send.safeParse({ batch: [] }).success, false);
  assert.equal(inputs.collab_send.safeParse({ digest: 'only digest', batch: [] }).success, false);
});

test('an exact session id takes precedence over a peer name at both levels', () => {
  assert.deepEqual(inputs.collab_send.parse({
    target_name: 'Backend', target_session_id: 'b', text: 'x', request_id: 'r',
  }), { target_session_id: 'b', text: 'x', request_id: 'r' });
  assert.deepEqual(inputs.collab_send.parse({
    target_name: 'Backend', target_session_id: '   ', text: 'x', request_id: 'r',
  }), { target_name: 'Backend', text: 'x', request_id: 'r' });
  assert.deepEqual(inputs.collab_send.parse({
    batch: [{ target_name: 'Backend', target_session_id: 'b', text: 'x', request_id: 'r' }],
  }), { batch: [{ target_session_id: 'b', text: 'x', request_id: 'r' }] });
  assert.deepEqual(inputs.collab_send.parse({
    batch: [{ target_name: 'Backend', target_session_id: '', text: 'x', request_id: 'r' }],
  }), { batch: [{ target_name: 'Backend', text: 'x', request_id: 'r' }] });
});

test('normalization still rejects inputs that are genuinely invalid', () => {
  const invalid = [
    {},
    null,
    [],
    { batch: [] },
    { text: 'x', request_id: 'r' },
    { target_name: 'Backend', request_id: 'r' },
    { target_name: 'Backend', text: 'x' },
    { target_name: 'Backend', text: '   ', request_id: 'r' },
    { target_name: '', target_session_id: '', text: 'x', request_id: 'r' },
    { target_name: 'Backend', text: 'x', request_id: 'r', extra: true },
    { batch: [{ text: 'x', request_id: 'r' }] },
    { batch: [{ target_name: '', target_session_id: '', text: 'x', request_id: 'r' }] },
    { batch: [{ target_name: 'Backend', text: '   ', request_id: 'r' }] },
    { batch: [{ target_name: 'Backend', text: 'x', request_id: 'r', extra: true }] },
    { target_name: 'Backend', text: 'single', request_id: 'single', batch: [{ text: 'no target', request_id: 'r' }] },
  ];
  for (const args of invalid) {
    assert.equal(inputs.collab_send.safeParse(args).success, false, `must reject: ${JSON.stringify(args)}`);
  }
});

test('collab_send tool execute normalizes a batch and ignores stray single-message fields', async () => {
  const h = await toolHarness();
  try {
    const result = await h.execute({
      target_name: 'Nonexistent', target_workspace: 'wb', thread_id: '', text: 'single body', request_id: 'single-request', digest: 'shared summary',
      batch: [
        { target_name: 'Backend', target_session_id: '', target_workspace: '', thread_id: '  ', text: 'batch body', request_id: 'batch-request' },
      ],
    });
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].request_id, 'batch-request');
    assert.equal(result.items[0].status, 'accepted');
    assert.equal(h.f.emitted.length, 1);
    assert.equal(h.f.emitted[0][1], 'b');
    assert.ok(h.f.emitted[0][2].content[0].text.includes('batch body'));
    assert.ok(!h.f.emitted[0][2].content[0].text.includes('single body'));
    assert.deepEqual(h.f.requests.get(result.items[0].id).targetSelector, { sessionId: null, name: 'Backend', workspace: null });
  } finally {
    await h.dispose();
  }
});

test('collab_send tool execute sends a single message when batch is empty and honors session id precedence', async () => {
  const h = await toolHarness();
  try {
    const single = await h.execute({
      target_name: 'Nonexistent', target_session_id: 'b', target_workspace: '', text: 'single body', request_id: 'single-request', batch: [],
    });
    assert.equal(single.peer, 'Backend');
    assert.equal(single.status, 'accepted');
    assert.equal(h.f.emitted.length, 1);
    assert.ok(h.f.emitted[0][2].content[0].text.includes('single body'));
    assert.deepEqual(h.f.requests.get(single.id).targetSelector, { sessionId: 'b', name: null, workspace: null });
  } finally {
    await h.dispose();
  }
});

test('collab_send tool execute still fails Zod validation for invalid normalized input', async () => {
  const h = await toolHarness();
  try {
    await assert.rejects(h.execute({ target_name: 'Backend', text: '   ', request_id: 'r' }), error => Array.isArray(error.issues));
    await assert.rejects(h.execute({ batch: [] }), error => Array.isArray(error.issues));
    await assert.rejects(h.execute({ batch: [{ target_name: 'Backend', text: 'x', request_id: '' }] }), error => Array.isArray(error.issues));
    assert.equal(h.f.emitted.length, 0);
  } finally {
    await h.dispose();
  }
});
