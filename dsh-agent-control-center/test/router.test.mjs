import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentControlCenterRouter } from '../router-core.js';
import { domainSpec } from '../router-contracts.js';
import { installRouter } from '../router-host.js';
import { apply as installTool } from '../tool.js';

const fast = { provider: 'test', model: 'fast', reasoningEffort: 'off', allowedEfforts: ['off'] };
const deep = { provider: 'test', model: 'deep', reasoningEffort: 'high', allowedEfforts: ['off', 'high'] };
const route = ({ provider, model }) => ({ provider, model });
function fixture() {
  let stored = structuredClone(domainSpec.global.initial);
  const routes = new Map(), tools = new Map(), starts = [], hooks = {};
  const ctx = {
    storageDomain: { open: async () => ({ global: { get: () => stored, set: async next => { stored = structuredClone(next); } } }) },
    llm: {
      listProviders: () => [{ id: 'test', name: 'Test' }],
      listModels: async () => [{ id: 'fast' }, { id: 'deep' }],
      resolveModelInfo: async () => { await hooks.info?.(); return { reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] } }; },
      resolveCallConfig: async route => ({ ...route, reasoningEffort: route.reasoningEffort ?? 'off' }),
    },
    provide(name, value) { this[name] = value; }, effect(setup) { return setup(); }, on() {},
    connection: { fetch: { register: route => { routes.set(route.path, route); return () => {}; } } },
    tools: { register: tool => { tools.set(tool.name, tool); return () => tools.delete(tool.name); }, get: name => tools.get(name) },
    systemPrompt: { section() { assert.fail('Router must not inject system prompts'); }, getSectionOrder: () => 1 },
    subagents: { resolveMaxDepth: () => 1, getProvider: name => providers.get(name), startActivation: async spec => { starts.push(spec); return { name: spec.name ?? 'child' }; } },
  };
  const providers = new Map(['spawn', 'fork'].map(name => [name, { name, inheritsParentContext: name === 'fork', capabilities: { agentOptions: true, depthLimit: true, agentPreset: true } }]));
  const router = new AgentControlCenterRouter(ctx, { global: { get: () => stored, set: async next => { stored = structuredClone(next); } } });
  ctx.agentControlCenterRouter = router;
  return { ctx, router, routes, tools, starts, hooks, getStored: () => structuredClone(stored), setStored: value => { stored = structuredClone(value); } };
}
const draft = (revision = 0, defaultModel = fast) => ({ revision, default: route(defaultModel), tiers: [fast, deep] });

test('candidate set is unique and default must reference one of its routes', async () => {
  const { router } = fixture();
  for (const changes of [{ tiers: [] }, { tiers: [deep] }, { tiers: [fast, { ...fast, reasoningEffort: 'high' }] }]) {
    await assert.rejects(router.save({ ...draft(), ...changes }), { name: 'ZodError' });
  }
  assert.equal(router.settings().revision, 0);
  await assert.rejects(router.save({ ...draft(), default: { ...route(deep), reasoningEffort: 'off' } }), { name: 'ZodError' });
  await router.save(draft(0, deep));
  const models = await router.models({});
  assert.equal(models.models.length, 2, 'default must not add a duplicate candidate');
  assert.deepEqual(models.models.map(row => [row.model, row.default, row.capability]), [['fast', false, 1], ['deep', true, 2]]);
  assert.deepEqual(Object.keys(models), ['models']);
  assert.deepEqual(Object.keys(models.models[1]).sort(), ['provider', 'model', 'name', 'capability', 'default', 'reasoningEffort', 'efforts', 'available'].sort());
  assert.ok(models.models.every(row => !Object.hasOwn(row, 'difficulty')));
  assert.equal(models.models[1].reasoningEffort, 'high');
  assert.equal(models.models[1].defaultReasoningEffort, undefined);
  assert.equal((await router.choose({})).agentOptions.reasoningEffort, 'high');
  assert.equal((await router.choose({ capability: 2 })).agentOptions.reasoningEffort, 'high');
});

for (const provider of ['spawn', 'fork']) test(`${provider} uses current saved default without remounting and retains native identity`, async () => {
  const f = fixture();
  await f.router.save(draft());
  installTool(f.ctx, { provider, toolName: provider === 'fork' ? 'subagent_fork' : 'subagent', modelSelection: provider === 'spawn', modelDiscovery: provider === 'spawn', agentOptions: { maxTokens: 1234 } });
  const tool = f.tools.get(provider === 'fork' ? 'subagent_fork' : 'subagent');
  const exec = { agent: { id: 'parent' }, signal: new AbortController().signal };
  const call = args => tool.execute({ description: 'Child task', prompt: 'Task context', ...args }, exec);
  await call({});
  await f.router.save(draft(1, deep));
  const result = await call({});
  assert.deepEqual(result, { kind: 'activation', name: 'child' });
  assert.deepEqual(tool.output.render({}, result), [{ type: 'text', text: 'started subagent child' }]);
  assert.doesNotMatch(tool.description, /settings are read|prompt-cache|whitelist/);
  assert.deepEqual(f.starts.map(spec => spec.agentOptions.model), ['fast', 'deep']);
  assert.equal(f.starts[1].provider, provider);
  assert.strictEqual(f.starts[1].parent, exec.agent);
  assert.equal(f.starts[1].agentOptions.reasoningEffort, 'high');
  assert.equal(f.starts[1].agentOptions.maxTokens, 1234);
  if (provider === 'fork') {
    assert.match(tool.description, /inheriting completed turns/);
    for (const key of ['provider', 'model', 'capability', 'reasoning_effort']) assert.equal(tool.parameters.properties[key], undefined);
    await assert.rejects(call({ model: 'deep', provider: 'test' }), { code: 'MODEL_SELECTION_DISABLED' });
  } else {
    assert.ok(tool.parameters.properties.capability);
    assert.equal(tool.parameters.properties.difficulty, undefined);
    await call({ capability: 1 });
    assert.equal(f.starts[2].agentOptions.model, 'fast');
  }
});

test('unavailable candidate discovery omits internal settings and duplicate effort lists', async () => {
  const f = fixture();
  await f.router.save(draft());
  f.ctx.llm.resolveModelInfo = async () => { throw new Error('provider unavailable'); };
  const result = await f.router.models({});
  assert.deepEqual(Object.keys(result), ['models']);
  for (const row of result.models) {
    assert.equal(row.available, false);
    assert.deepEqual(row.efforts, []);
    assert.match(row.error, /provider unavailable/);
    assert.equal(Object.hasOwn(row, 'allowedEfforts'), false);
  }
});

test('new settings RPC saves live state, rejects stale or non-candidate defaults, and exposes no synthetic preset', async () => {
  const f = fixture();
  const service = await installRouter(f.ctx);
  assert.strictEqual(f.ctx.agentControlCenterRouter, service);
  assert.equal(service.constructor.name, 'AgentControlCenterRouter');
  assert.equal(domainSpec.name, 'local_agent_control_center');
  assert.equal(domainSpec.version, 1);
  assert.equal(domainSpec.layout, 'per-record');
  await assert.rejects(service.choose({}), { name: 'AgentControlCenterRouterError', code: 'SETUP_REQUIRED' });
  async function rpc(method, args) {
    const response = await f.routes.get('/api/agent-control-center/routing').fetch(new Request('http://localhost/api/agent-control-center/routing', { method: 'POST', body: JSON.stringify({ type: 'client-request', rpcId: 'test', method: 'agent-control-center/routing', payload: { method, args } }) }));
    return (await response.json()).result;
  }
  assert.equal((await rpc('save', draft())).ok, true);
  assert.equal((await rpc('save', draft())).error.code, 'REVISION_CONFLICT');
  assert.equal((await rpc('save', { ...draft(1), tiers: [deep] })).ok, false);
  assert.equal((await f.ctx.agentControlCenterRouter.choose({})).agentOptions.model, 'fast');
  const snapshot = (await rpc('snapshot', {})).value;
  assert.deepEqual(Object.keys(snapshot).sort(), ['failures', 'models', 'settings']);
});

test('whitelist restricts overrides while catalog retains full supported efforts', async () => {
  const f = fixture();
  await f.router.save(draft());
  assert.deepEqual((await f.router.models({})).models.map(model => model.efforts), [['off'], ['off', 'high']]);
  assert.deepEqual((await f.router.catalog()).models[0].efforts.map(effort => effort.id), ['off', 'high']);
  await assert.rejects(f.router.choose({ reasoning_effort: 'high' }), { code: 'EFFORT_NOT_ALLOWED' });
  await assert.rejects(f.router.choose({ capability: 1, reasoning_effort: 'invalid' }), { code: 'EFFORT_NOT_ALLOWED' });
  assert.equal((await f.router.choose({ capability: 2, reasoning_effort: 'off' })).agentOptions.reasoningEffort, 'off');
  f.ctx.llm.resolveModelInfo = async () => ({ reasoning: { efforts: [{ id: 'off' }] } });
  await assert.rejects(f.router.choose({ capability: 2 }), { code: 'EFFORT_UNAVAILABLE' });
  assert.deepEqual((await f.router.models({ model: 'deep', provider: 'test' })).models[0].efforts, ['off']);
});

test('validate is strict, pure and does not guess missing defaults in new input', async () => {
  const f = fixture(), before = f.getStored();
  const parsed = await f.router.validate(draft());
  assert.deepEqual(parsed, draft());
  await assert.rejects(f.router.validate(draft(17)), { code: 'REVISION_CONFLICT' });
  assert.deepEqual(f.getStored(), before);
  for (const bad of [
    { ...draft(), version: 2 },
    { ...draft(), tiers: [{ ...fast, extra: true }, deep] },
    { ...draft(), tiers: [route(fast), deep] },
    { ...draft(), tiers: [{ ...fast, reasoningEffort: undefined }, deep] },
    { ...draft(), tiers: [{ ...fast, reasoningEffort: 'high' }, deep] },
  ]) await assert.rejects(f.router.validate(bad), { name: 'ZodError' });
  await assert.rejects(f.router.validate({ ...draft(), tiers: [{ ...route(fast), allowedEfforts: [] }, deep] }), { code: 'EFFORT_REQUIRED' });
  assert.deepEqual(f.getStored(), before);
});

test('models without reasoning require an empty whitelist and no default effort', async () => {
  const f = fixture();
  f.ctx.llm.resolveModelInfo = async () => ({});
  f.ctx.llm.resolveCallConfig = async selection => selection;
  const plain = { ...route(fast), allowedEfforts: [] };
  await f.router.save({ revision: 0, default: route(fast), tiers: [plain] });
  assert.deepEqual((await f.router.choose({})).agentOptions, { ...route(fast), reasoningEffort: undefined });
  assert.deepEqual((await f.router.models({})).models[0].efforts, []);
  await assert.rejects(f.router.choose({ reasoning_effort: 'off' }), { code: 'EFFORT_NOT_ALLOWED' });
  await assert.rejects(f.router.validate({ ...draft(1), tiers: [fast, deep] }), { code: 'EFFORT_UNAVAILABLE' });
});

test('legacy read merges default effort, restores missing route and deduplicates without writing', async () => {
  const f = fixture();
  const old = { version: 1, revision: 7, default: { ...route(deep), reasoningEffort: 'off' }, tiers: [{ ...route(deep), reasoningEffort: 'high' }, { ...route(deep), reasoningEffort: 'off' }] };
  f.setStored(old);
  assert.equal(domainSpec.global.schema.safeParse(old).success, true);
  const snapshot = await f.router.snapshot();
  assert.deepEqual(snapshot, { version: 2, revision: 7, default: route(deep), tiers: [{ ...route(deep), reasoningEffort: 'off', allowedEfforts: ['high', 'off'] }] });
  assert.equal((await f.router.choose({})).agentOptions.reasoningEffort, 'off');
  assert.deepEqual(f.getStored(), old);
  f.setStored({ ...old, tiers: [] });
  assert.deepEqual((await f.router.snapshot()).tiers, [{ ...route(deep), reasoningEffort: 'off', allowedEfforts: ['off'] }]);
});

test('legacy missing effort resolves metadata default or highest without persisting or widening whitelist', async () => {
  const f = fixture();
  const old = { version: 1, revision: 3, default: route(fast), tiers: [route(fast)] };
  f.setStored(old);
  f.ctx.llm.resolveModelInfo = async () => ({ reasoning: { efforts: [{ id: 'off' }, { id: 'high' }], defaultEffort: 'off' } });
  assert.deepEqual((await f.router.snapshot()).tiers, [fast]);
  f.ctx.llm.resolveModelInfo = async () => ({ reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] } });
  const snapshot = await f.router.snapshot();
  assert.deepEqual(snapshot.tiers, [{ ...route(fast), reasoningEffort: 'high', allowedEfforts: ['high'] }]);
  assert.deepEqual(f.getStored(), old);
  await f.router.save({ revision: snapshot.revision, default: snapshot.default, tiers: snapshot.tiers });
  assert.equal(f.getStored().version, 2);
  assert.equal(f.getStored().revision, 4);
});

test('legacy unknown capabilities fail without guessing or rewriting stored controls', async () => {
  const f = fixture();
  const old = { version: 1, revision: 3, default: route(fast), tiers: [route(fast)] };
  f.setStored(old);
  f.ctx.llm.resolveModelInfo = async () => { throw new Error('provider unavailable'); };
  await assert.rejects(f.router.snapshot(), /provider unavailable/);
  await assert.rejects(f.router.choose({}), /provider unavailable/);
  assert.deepEqual(f.getStored(), old);
});

test('new input does not synthesize highest efforts and rejects duplicate whitelist entries', async () => {
  const f = fixture();
  await assert.rejects(f.router.validate({ ...draft(), tiers: [{ ...fast, allowedEfforts: ['off', 'off'] }, deep] }), { name: 'ZodError' });
  await assert.rejects(f.router.validate({ ...draft(), tiers: [{ ...route(fast), allowedEfforts: ['off', 'high'] }, deep] }), { name: 'ZodError' });
  assert.equal(f.getStored().revision, 0);
});

test('revisions must be safe integers and cannot overflow on save', async () => {
  const f = fixture();
  await assert.rejects(f.router.validate(draft(Number.MAX_SAFE_INTEGER + 1)), { name: 'ZodError' });
  assert.equal(domainSpec.global.schema.safeParse({ ...f.getStored(), revision: Number.MAX_SAFE_INTEGER + 1 }).success, false);
  f.setStored({ ...f.getStored(), revision: Number.MAX_SAFE_INTEGER });
  await assert.rejects(f.router.validate(draft(Number.MAX_SAFE_INTEGER)), { code: 'REVISION_EXHAUSTED' });
  await assert.rejects(f.router.save(draft(Number.MAX_SAFE_INTEGER)), { code: 'REVISION_EXHAUSTED' });
  assert.equal(f.getStored().revision, Number.MAX_SAFE_INTEGER);
});

test('queued saves preserve optimistic revision and validate never writes', async () => {
  const f = fixture();
  const results = await Promise.allSettled([f.router.save(draft()), f.router.save(draft())]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].reason.code, 'REVISION_CONFLICT');
  const before = f.getStored();
  await assert.rejects(f.router.validate(draft(0)), { code: 'REVISION_CONFLICT' });
  await f.router.validate(draft(1));
  assert.deepEqual(f.getStored(), before);
});

test('validation failures do not persist and route changes during preflight reject stale creation', async () => {
  const f = fixture();
  await f.router.save(draft());
  await assert.rejects(f.router.save({ ...draft(1), tiers: [{ ...fast, allowedEfforts: ['off', 'invalid'] }, deep] }), { code: 'EFFORT_UNAVAILABLE' });
  assert.equal(f.router.settings().revision, 1);
  await assert.rejects(f.router.choose({ provider: 'test', model: 'other' }), { code: 'MODEL_NOT_ALLOWED' });
  let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  f.hooks.info = async () => { entered(); await gate; };
  const pending = assert.rejects(f.router.choose({}), { code: 'SETTINGS_CHANGED' });
  await waiting;
  delete f.hooks.info;
  await f.router.save(draft(1, deep));
  release();
  await pending;
});
