import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { apply, rewindPoints as projection } from '../index.js';

const message = (id, text = id) => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
const enqueue = m => ['agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [m] }];
const claim = ['agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }];
const begin = turn => ['turn/start', { turn }];
const end = turn => ['turn/end', { turn, reason: { kind: 'completed' } }];
const human = m => ['user/message', m, 'append'];
const first = message('one');
const second = message('two', '第二条\n');
second.content.push({ type: 'image' }, { type: 'text', text: '尾行  ' });
const prefix = [enqueue(first), begin(1), claim, human(first), end(1), ['model/selected', {}]];
const history = [...prefix, enqueue(second), begin(2), claim, human(second), end(2)];
const events = rows => rows.map(([type, data, surfaceOp], seq) => ({ type, seq, data, time: seq, ...(surfaceOp ? { surfaceOp } : {}) }));
const fold = rows => events(rows).reduce(projection.apply, projection.init());

test('registers a validated non-summary projection that holds no prompt text', async () => {
  let unit;
  await apply({ sessionProjections: { register: async value => { unit = value; } } });
  assert.equal(unit, projection);
  const state = fold(history);
  assert.deepEqual(unit.stateSchema.parse(state), state);
  assert.equal(unit.wire.summary, false);
  assert.deepEqual(unit.wire.viewSchema.parse(unit.wire.view(state)), [[3, -1], [9, 5]]);
  assert(!JSON.stringify(state).includes('第二条'));
});

test('preserves a real zero boundary and supports an unfinished target turn', () => {
  assert.deepEqual(fold([['session/end-seed', {}], ...history.slice(0, 4)]).points, [[4, 0]]);
  assert.deepEqual(fold(history.slice(0, -1)).points, [[3, -1], [9, 5]]);
});

test('refuses a cut with pending work and recovers on the next clean turn', () => {
  const queued = [...history.slice(0, 4), enqueue(second), end(1), begin(2), claim, human(second), end(2)];
  const state = fold([...queued, begin(3), human(message('three'))]);
  assert.deepEqual(state.points, [[3, -1], [8, null], [11, 9]]);
});

test('ignores injected context, refuses another input in one turn, and supports checkpoint replay', () => {
  const rows = [begin(1), human({ ...first, source: { kind: 'context' } }), human(first), human(second), end(1)];
  const checkpoint = projection.stateSchema.parse(fold(rows.slice(0, 3)));
  assert.deepEqual(events(rows).slice(3).reduce(projection.apply, checkpoint), fold(rows));
  assert.deepEqual(fold(rows).points, [[2, -1], [3, null]]);
});

// The desktop runtime can resolve the installed DSH modules and React from ASAR.
// Exercise service operations without a renderer, a live session or a model.
if (process.versions.electron && process.env.DSH_INSTALL_DIR) {
  const runtime = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
  const { buildForkSeed } = runtime('@deepseek-ai/dsh-session');
  const { Context } = runtime('@deepseek-ai/cordis');
  const { Session } = runtime('@deepseek-ai/dsh-session-store');
  const { ArraySessionData, buildForkCreation } = runtime('@deepseek-ai/dsh-session-data');
  const { buildSessionHeader } = runtime('@deepseek-ai/dsh-session');
  let plugin;
  globalThis.window = { __ModuleLoader__: { load(definition) {
    assert.equal(definition.id, '@local/dsh-branch-here');
    plugin = definition.factory(runtime);
  } } };
  await import('../client.js');

  function fixture(options = {}) {
    const slots = new Map();
    const calls = [];
    const rows = options.rows ?? history;
    const points = fold(rows).points;
    const cleanup = [];
    const input = { draft: '', draftRev: 0, phase: 'plain', attachmentIds: [], queue: [], ...options.input };
    const access = new Set(options.denied);
    const workspaces = options.ungrouped ? [] : [{ workspaceId: 'ws', sessionIds: ['original'] }];
    let revokeGlobal;
    let navigation = new AbortController();
    const commands = new Map();
    let trigger;
    let picked;
    let archived = false;
    let switched = false;
    const source = {
      sessionId: 'original', ctx: 'original',
      eventSource: { getSnapshot: () => ({ entries: [
        ...events(rows).map(event => ({ type: 'event', event })),
        { type: 'transient', event: { type: 'assistant/live-chunk', seq: 999 } },
      ] }) },
      session: {
        projections: { faceOf: key => ({ getSnapshot: () => {
          if (key === 'agentPreset') return 'default';
          assert.equal(key, projection.key);
          return options.cold ? undefined : options.cachedPoints ?? points;
        } }) },
        getSnapshot: () => ({ running: !!options.running, pendingSubmissions: options.submissions ?? [] }),
      },
    };
    const child = { sessionId: 'child', ctx: 'child', session: { getSnapshot: () => ({ openState: 'open', ...options.child }) } };
    const ctx = {
      inputTriggers: options.inputTriggers ?? { registerSource(src) { trigger = src; return () => { trigger = undefined; }; } },
      slots: { inject: (_, setup) => setup(), register: entry => { slots.set(entry.name, entry); return () => slots.delete(entry.name); } },
      commandUi: options.commandUi ?? { register(command) { commands.set(command.name, command); return () => commands.delete(command.name); } },
      remoteAccess: {
        source(kind, id, endpoint) {
          const resource = endpoint === 'session/create' ? ['workspace', 'ws'] : ['session', 'original'];
          assert.deepEqual([kind, id], resource);
          return { getSnapshot: () => !access.has(endpoint) };
        },
        whenAccess(endpoint, allowed) {
          assert.equal(endpoint, 'session/create');
          if (!options.denyGlobal) revokeGlobal = allowed();
          cleanup.push(() => revokeGlobal?.());
        },
      },
      effect: setup => cleanup.push(setup()),
      locale: options.locale ?? { register: () => () => {}, bind: () => key => key },
      logger: { warn() {} },
      layout: {
        beginNavigation() { navigation.abort(); navigation = new AbortController(); return navigation.signal; },
        panelInfo: { getSnapshot: () => ({ activePanelId: null }) },
      },
      workspaces: { list: { getSnapshot: () => ({
        items: workspaces, archivedSessionIds: archived ? ['original'] : [],
      }) } },
      remote: { session: { projections: async () => ({ ok: true, value: { kind: 'sequenced', values: { [projection.key]: points } } }) } },
      sessions: {
        list: { getSnapshot: () => ({ byId: {
          original: { id: 'original', cwd: '/project', origin: options.origin, retainedBy: archived ? {} : { mainView: 1 } },
          other: { id: 'other', retainedBy: switched ? { mainView: 1 } : {} },
        } }) },
        binding: id => id === 'original' ? (archived ? undefined : source) : child,
        create: async opts => {
          calls.push(['create', opts]);
          if (options.createError) throw Object.assign(Error('create'), { rpcError: options.rpcError });
          return 'child';
        },
        using: async (id, opts, fn) => { assert.equal(id, 'child'); opts.signal.throwIfAborted(); return fn({ binding: child }); },
      },
      conversation: { input: {
        for: id => ({ state: { getSnapshot: () => input }, focus: () => calls.push(['focus', id]),
          beginCommand(claim, span) { picked = claim; return span.draftRev === input.draftRev; },
          notify: (level, text) => calls.push(['notice', id, level, text]) }),
        requestDraftInitialization(binding, opts) {
          calls.push(['draft', binding.sessionId, opts]);
          return options.init ?? 'applied';
        },
      } },
      uiWorkspace: {
        async forkSession(id, created, opts) {
          calls.push(['fork', id, opts]);
          if (options.fork) return options.fork(id, created, opts);
          if (options.forkError) throw Error('failed');
          created('child');
          if (options.partial) throw Error('rename');
          if (options.switchDuringFork) navigation.abort();
          return 'child';
        },
        openSession(id) {
          calls.push(['open', id]);
          if (options.openError && id === 'child') throw Error('open');
          navigation.abort();
        },
        async archiveSession(id, opts) {
          calls.push(['archive', id, opts]);
          if (options.archiveError) throw Error('busy');
          // Mirror uiWorkspace.clearMain() dropping the main view and superseding navigation.
          archived = true;
          navigation.abort();
          if (options.switchDuringArchive) switched = true;
          await options.pauseArchive;
        },
        async unarchiveSession(id) {
          calls.push(['unarchive', id]);
          if (options.restoreError) throw Error('restore');
          archived = false;
        },
      },
    };
    plugin.apply(ctx);
    const { requestRewind } = slots.get('conversation.chat.user-actions').inject('original');
    const { focusDraft } = slots.get('conversation.composer.dock').inject('child');
    const { hooks, onConfirm, onClose } = slots.get('shell.overlay').inject();
    const view = hooks.rewindDialog.getSnapshot;
    const confirm = (snapshot = view()) => onConfirm(snapshot);
    const close = () => onClose(view());
    return {
      calls, view, requestRewind, confirm, close, access, focusDraft, input, workspaces, revokeGlobal,
      switchAway: () => navigation.abort(), branch: () => commands.get('fork-here').ui.run(source),
      commands, source, trigger, picked: () => picked,
      submit: args => trigger.matchSpace(source, '/fork-from-seq').claim.submit(args, source.ctx, []),
      dispose: () => cleanup.reverse().forEach(off => off()),
    };
  }

  test('installed fork seed keeps tool results before the cut and excludes the selected input and its queue entry', () => {
    const step = { turn: 1, step: 1 };
    const call = { type: 'tool-call', id: 'call-1', name: 'read', arguments: {} };
    const result = {
      id: 'result-1', role: 'tool', source: { kind: 'tool', callId: call.id }, toolCallId: call.id,
      content: [{ type: 'text', text: 'previous output' }], isError: false,
    };
    const rows = [...history.slice(0, 4), ['step/start', step],
      ['assistant/message', { ...step, message: { id: 'assistant-1', role: 'assistant', content: [call] } }, 'append'],
      ['tool/call', { ...step, callId: call.id }], ['tool/result', { ...step, message: result }, 'append'],
      ['step/end', step], ...history.slice(4)];
    const seed = buildForkSeed(events(rows), fold(rows).points[1][1]);
    assert.equal(seed.at(-1).type, 'session/end-seed');
    assert.deepEqual(seed.filter(e => e.type === 'user/message').map(e => e.data.id), ['one']);
    assert(seed.some(e => e.type === 'tool/result'));
    assert.equal(seed.reduce(projection.apply, projection.init()).pending, 0);
    assert(!JSON.stringify(seed).includes('第二条'));
  });

  // Execute the installed menu and trigger controllers without mounting UI.
  // Only the snapshot container, editor boundary and remote transport are local.
  function clientModule(name) {
    let definition;
    window.__ModuleLoader__.load = value => { definition = value; };
    runtime(`@deepseek-ai/dsh-client-${name}/client`);
    return definition.factory(key => {
      if (key.endsWith('ui-primitives/client')) return {};
      if (key.endsWith('dsh-client-store')) return { createSnapshotStore: value => ({
        getSnapshot: () => value, set: next => { value = next; }, subscribe: () => () => {},
      }) };
      return runtime(key);
    });
  }
  const { CommandUiRuntime } = clientModule('ui-commands');
  const { InputTriggerController } = clientModule('ui-input-trigger');

  test('desktop menu and pasted command create an actual child through event 205847', async () => {
    const sources = [];
    const inputTriggers = { registerSource(src) { sources.push(src); return () => sources.splice(sources.indexOf(src), 1); } };
    const ctx = new Context();
    const actx = { bail(_scope, event, request) {
      assert.equal(event, 'slash/input-consume-token');
      assert.equal(request.guard.kind, 'span');
      queueMicrotask(() => { f.input.draft = ''; f.input.draftRev++; });
      return true;
    } };
    const locale = { bind: () => key => key, register: () => () => {} };
    const sessions = { subagentAddress() {}, binding: () => binding, scope: () => actx,
      using: async (_id, _opts, fn) => fn({ binding }) };
    const binding = { session: { getSnapshot: () => ({ openState: 'open' }) } };
    for (const [key, service] of Object.entries({ sessions, inputTriggers, locale,
      remote: { $on() {}, commands: { list: async () => ({ ok: true, value: [] }) } },
    })) ctx.provide(key, service);
    const commandUi = new CommandUiRuntime(ctx);
    const log = Array.from({ length: 205850 }, (_, seq) => ({ type: 'model/selection', seq, time: seq, data: { model: 'test' } }));
    const parent = new ArraySessionData({ header: buildSessionHeader('original'), events: log, inheritedEventCount: 0 });
    const children = [];
    const f = fixture({ commandUi, inputTriggers, locale, input: { draft: '/fork' }, async fork(id, created, { atSeq }) {
      const { header, options } = buildForkCreation(parent, `child-${children.length}`, { at: atSeq, meta: { parentSession: id } });
      const data = new ArraySessionData({ header, events: options.seed, inheritedEventCount: options.inheritedEventCount });
      const session = Session.fromData(data, { mode: 'create' });
      children.push(session);
      created(session.id);
      return session.id;
    } });
    f.source.eventSource.getSnapshot = () => ({ entries: [{ type: 'event', event: log.at(-1) }] });
    const controller = new InputTriggerController({ actx, sessionId: 'original', roster: {
      all: () => sources, sources: trigger => sources.filter(src => src.trigger === trigger),
    } });
    try {
      controller.track('/fork', 5, { tier: 'plain' }, 0);
      await new Promise(resolve => setImmediate(resolve));
      const rows = controller.menu.getSnapshot().groups.find(group => group.source === 'command').items;
      const selected = rows.findIndex(row => row.name === 'fork-from-seq');
      assert(selected >= 0);
      assert.equal(rows[selected].icon, rows.find(row => row.name === 'fork-here').icon);
      assert.equal(rows[selected].label, 'sequenceAction');
      controller.pick('command', selected);
      await new Promise(resolve => setTimeout(resolve, 0));
      const claim = f.picked();
      assert.equal(claim.token, '/fork-from-seq ');
      assert.equal((await claim.submit('205847', actx, [])).kind, 'success');
      assert.equal(children[0].inheritedEventCount, 205848);
      assert.equal((await children[0].readEvents(205847, 205849))[1].type, 'session/end-seed');
      const pasted = await controller.adjudicate('/fork-from-seq 0', new AbortController().signal, { attachments: 0 });
      assert.equal((await pasted.claim.submit('0', actx, [])).kind, 'success');
      assert.equal(children[1].inheritedEventCount, 1);
      assert.equal(parent.seq, 205850);
      assert.deepEqual(f.calls.filter(c => c[0] === 'open'), [['open', 'child-0'], ['open', 'child-1']]);
    } finally { controller.dispose(); f.dispose(); }
  });

  test('steering retracts before enqueue, keeping prior work without replaying the follow-up', async () => {
    const step = { turn: 1, step: 1 };
    const rows = [...history.slice(0, 4), ['step/start', step],
      ['assistant/message', { ...step, message: { id: 'a', role: 'assistant', content: [{ type: 'text', text: 'working' }] } }, 'append'],
      ['agent/inbox/spliced', { ...enqueue(second)[1], target: 'next-step' }], ['step/end', step],
      ['agent/inbox/spliced', { ...claim[1], target: 'next-step' }], human(second)];
    const f = fixture({ rows, running: true, cachedPoints: [[3, -1], [9, null]] });
    await f.requestRewind('two');
    assert.equal(f.view()?.stage, 'question');
    assert.deepEqual(f.calls, []);
    await f.confirm();
    assert.deepEqual(f.calls[1], ['fork', 'original', { atSeq: 5, allowMigration: false }]);
    const seed = buildForkSeed(events(rows), f.calls[1][2].atSeq);
    assert.equal(seed.at(-1).type, 'turn/end');
    assert.equal(seed[5].type, 'assistant/message');
    assert.equal(seed.reduce(projection.apply, projection.init()).pending, 0);
    assert(!JSON.stringify(seed).includes('第二条'));
    assert.equal(f.calls[2][2].prompt, '第二条\n尾行  ');
  });

  test('ordinary /fork-here branches at the latest durable event without archiving or asking', async () => {
    const f = fixture();
    f.branch(); f.branch();
    await Promise.resolve();
    assert.deepEqual(f.calls, [['fork', 'original', { atSeq: 10, allowMigration: false }], ['open', 'child']]);
    assert.equal(f.view(), null);
  });

  test('sequence input rejects invalid coordinates, conflicts and attachments before forking', async () => {
    const f = fixture();
    for (const text of ['', ' ', '-1', '-0', '+1', '0x1', '2e0', '2.5', '3 4', '11', '99999999999999999999']) {
      assert.equal((await f.submit(text)).kind, 'error', text);
    }
    assert.equal(await f.trigger.matchEnter(f.source, '/fork-from-sequences 0'), undefined);
    assert.equal(f.trigger.matchSpace(f.source, '/fork-here'), undefined);
    f.input.attachmentIds.push('test');
    assert.equal((await f.submit('4')).kind, 'error');
    assert.deepEqual(f.calls, []);
    f.input.attachmentIds.pop();
    const restored = await f.trigger.matchClaim(f.source, '/fork-from-seq');
    assert.equal((await restored.submit(' 00010 ', f.source.ctx, [])).kind, 'success');
    assert.deepEqual(f.calls, [['fork', 'original', { atSeq: 10, allowMigration: false }], ['open', 'child']]);
  });

  test('the submit result waits for creation and propagates failures for correction', async () => {
    const gate = Promise.withResolvers();
    const f = fixture({ fork: () => gate.promise });
    const pending = f.submit('4');
    assert.equal((await f.submit('4')).kind, 'error');
    assert.deepEqual(f.calls.map(c => c[0]), ['fork']);
    gate.reject(Error('failed'));
    assert.deepEqual(await pending, { kind: 'error', text: 'forkFailed' });
    const partial = fixture({ partial: true });
    assert.equal((await partial.submit('3')).kind, 'success');
    assert.deepEqual(partial.calls.map(c => c[0]), ['fork', 'open', 'notice']);
  });

  test('denied access or navigation never opens the wrong branch', async () => {
    const denied = fixture({ denied: ['session/fork'] });
    assert.deepEqual(await denied.submit('4'), { kind: 'error', text: 'forkDenied' });
    assert.deepEqual(denied.calls, []);
    const f = fixture({ switchDuringFork: true });
    await f.submit('4');
    assert.deepEqual(f.calls.map(c => c[0]), ['fork']);
  });

  test('cancel, stale confirmation, navigation and teardown leave the source untouched', async () => {
    for (const running of [true, false]) {
      const f = fixture({ running });
      await f.requestRewind('two');
      const stale = f.view();
      assert.equal(stale.stage, 'question');
      f.close();
      await f.requestRewind('one');
      await f.confirm(stale);
      assert.deepEqual(f.calls, []);
      f.switchAway();
      assert.equal(f.view(), null);
      await f.requestRewind('one');
      f.dispose();
      assert.equal(f.view(), null);
      assert.deepEqual(f.calls, []);
    }
  });

  test('confirmation waits for archive before forking, restores exact text once, and handles source release', async () => {
    const paused = Promise.withResolvers();
    const f = fixture({ cold: true, pauseArchive: paused.promise, input: { draft: 'keep this' } });
    await Promise.all([f.requestRewind('two'), f.requestRewind('one')]);
    const view = f.view();
    assert.deepEqual(view, { stage: 'question', hasDraft: true, attachments: true });
    assert.deepEqual(f.calls, []);
    const task = f.confirm(view);
    f.close(); f.branch(); await f.confirm(view);
    assert.equal(f.view().stage, 'archiving');
    assert.deepEqual(f.calls, [['archive', 'original', { stopActivity: true }]]);
    paused.resolve();
    await task;
    f.focusDraft(); f.focusDraft();
    assert.deepEqual(f.calls, [
      ['archive', 'original', { stopActivity: true }], ['fork', 'original', { atSeq: 5, allowMigration: false }],
      ['draft', 'child', { prompt: '第二条\n尾行  ', whenDraftExists: 'keep' }],
      ['open', 'child'], ['notice', 'child', 'info', 'attachments'], ['focus', 'child'],
    ]);
    assert.equal(f.input.draft, 'keep this');
    assert.equal(f.view(), null);
  });

  test('first input with no prefix archives before creating a blank in the same workspace and preset', async () => {
    const f = fixture({ running: true, denyGlobal: true });
    await f.requestRewind('one');
    assert.deepEqual(f.calls, []);
    await f.confirm();
    assert.deepEqual(f.calls, [
      ['archive', 'original', { stopActivity: true }], ['create', { workspaceId: 'ws', agentPreset: 'default' }],
      ['draft', 'child', { prompt: 'one', whenDraftExists: 'keep' }], ['open', 'child'],
    ]);
  });

  test('checks the relevant create permission before asking and immediately before archiving', async () => {
    for (const ungrouped of [false, true]) {
      const denied = fixture(ungrouped ? { ungrouped, denyGlobal: true } : { denied: ['session/create'] });
      await denied.requestRewind('one');
      assert.equal(denied.view(), null);
      assert.deepEqual(denied.calls, [['notice', 'original', 'info', 'createAccess']]);
      const f = fixture({ ungrouped });
      await f.requestRewind('one');
      assert.equal(f.view().stage, 'question');
      if (ungrouped) f.revokeGlobal();
      else f.access.add('session/create');
      await f.confirm();
      assert.equal(f.view(), null);
      assert.deepEqual(f.calls, [['notice', 'original', 'info', 'createAccess']]);
    }
  });

  test('uses the original cwd for an ungrouped session and refuses a stale workspace', async () => {
    const f = fixture({ ungrouped: true, denied: ['session/create'] });
    await f.requestRewind('one'); await f.confirm();
    assert.deepEqual(f.calls[1], ['create', { cwd: '/project', agentPreset: 'default' }]);
    const moved = fixture();
    await moved.requestRewind('one');
    moved.workspaces.pop();
    await moved.confirm();
    assert.deepEqual(moved.calls, [['notice', 'original', 'info', 'changed']]);
  });

  test('a normal fork does not require permission to create a blank', async () => {
    const f = fixture({ denied: ['session/create'], denyGlobal: true });
    await f.requestRewind('two'); await f.confirm();
    assert.deepEqual(f.calls.map(c => c[0]), ['archive', 'fork', 'draft', 'open', 'notice']);
  });

  test('recovers a published blank after attachment failure without creating another session', async () => {
    const rpcError = { code: 'session/workspace-attach-failed', details: { sessionId: 'child', workspaceId: 'ws' } };
    const f = fixture({ createError: true, rpcError });
    await f.requestRewind('one'); await f.confirm();
    assert.deepEqual(f.calls.map(c => c[0]), ['archive', 'create', 'draft', 'open', 'notice']);
    assert.deepEqual(f.calls.at(-1), ['notice', 'child', 'error', 'unattached']);
    assert.equal(f.view(), null);
    for (const error of [{ ...rpcError, code: 'other' }, { ...rpcError, details: { sessionId: 'original' } }]) {
      const invalid = fixture({ createError: true, rpcError: error });
      await invalid.requestRewind('one'); await invalid.confirm();
      assert.deepEqual(invalid.calls.map(c => c[0]), ['archive', 'create', 'unarchive', 'open']);
    }
  });

  test('unsafe and unauthorized operations stop before an archive request', async () => {
    for (const [opts, reason] of [
      [{ rows: [begin(1), human(first), human(second)] }, 'unavailable'],
      [{ rows: [begin(1), human(message('two', ' '))] }, 'empty'],
      [{ input: { attachmentIds: ['unsent'] } }, 'unsaved'], [{ input: { queue: [1] } }, 'queued'],
      [{ input: { phase: 'sending' } }, 'sending'], [{ submissions: ['pending'] }, 'sending'],
      [{ origin: 'subagent' }, 'changed'], [{ origin: 'side' }, 'changed'],
      [{ denied: ['workspace/unarchiveSession'] }, 'access'],
    ]) {
      const f = fixture(opts);
      await f.requestRewind('two');
      assert.equal(f.view(), null);
      assert.deepEqual(f.calls, [['notice', 'original', 'info', reason]]);
    }
  });

  test('rechecks draft, permissions and pending work after the dialog opens', async () => {
    for (const change of [f => { f.input.draftRev++; }, f => f.access.add('session/fork'), f => f.input.queue.push(1)]) {
      const f = fixture();
      await f.requestRewind('two');
      change(f);
      await f.confirm();
      assert.equal(f.view(), null);
      assert.deepEqual(f.calls.map(c => c[0]), ['notice']);
    }
  });

  test('archive refusal creates no child and permits another attempt after dismissal', async () => {
    const f = fixture({ archiveError: true });
    await f.requestRewind('two'); await f.confirm();
    assert.deepEqual(f.calls.map(c => c[0]), ['archive']);
    assert.deepEqual(f.view(), { stage: 'failed', messages: ['archiveFailed'] });
    f.close(); await f.requestRewind('two');
    assert.equal(f.view().stage, 'question');
  });

  test('failed create, fork, draft or open restores the source without repeating creation', async () => {
    for (const opts of [{ createError: true }, { forkError: true }, { init: 'blocked' }, { init: 'preserved' },
      { child: { openState: 'error' } }, { child: { running: true } }, { openError: true }]) {
      const f = fixture(opts);
      await f.requestRewind(opts.createError ? 'one' : 'two'); await f.confirm();
      assert.deepEqual(f.calls.slice(-2), [['unarchive', 'original'], ['open', 'original']]);
      assert.equal(f.calls.filter(c => ['fork', 'create'].includes(c[0])).length, 1);
      assert(f.view().messages.includes('restored'));
    }
  });

  test('failed restoration leaves recovery guidance on the overlay', async () => {
    const f = fixture({ forkError: true, restoreError: true });
    await f.requestRewind('two'); await f.confirm();
    assert.deepEqual(f.view(), { stage: 'failed', messages: ['restoreFailed'] });
    assert.deepEqual(f.calls.map(c => c[0]), ['archive', 'fork', 'unarchive']);
  });

  test('a published child with a failed rename still opens once with its draft', async () => {
    const f = fixture({ partial: true });
    await f.requestRewind('two'); await f.confirm();
    assert.deepEqual(f.calls.map(c => c[0]), ['archive', 'fork', 'draft', 'open', 'notice']);
    assert.equal(f.calls.at(-1)[3], 'partial attachments');
    assert.equal(f.view(), null);
  });

  test('a later navigation never gets overwritten, even during the archive or fork', async () => {
    for (const opts of [{ switchDuringFork: true }, { switchDuringArchive: true }]) {
      const f = fixture(opts);
      await f.requestRewind('two'); await f.confirm();
      assert(!f.calls.some(c => ['draft', 'open'].includes(c[0])));
      assert.deepEqual(f.calls.at(-1), ['unarchive', 'original']);
    }
  });
}
