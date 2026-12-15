/** Opt-in integration checks using the installed DSH tool pipeline. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { AgentControlCenterRouter } from '../router-core.js';
import { installNativeAdapter } from '../subagent/adapter.js';

const anchor = process.env.DSH_TOOL_SCHEMA_TEST_ANCHOR;
const settings = () => ({ version: 2, revision: 1, default: { provider: 'test', model: 'fast' }, tiers: [
  { provider: 'test', model: 'fast', reasoningEffort: 'high', allowedEfforts: ['high', 'max'] },
  { provider: 'test', model: 'mini', allowedEfforts: [] },
] });

async function fixture() {
  const require = createRequire(path.join(anchor, 'package.json'));
  const load = spec => import(pathToFileURL(require.resolve(spec)).href);
  const [{ Context }, { ToolsService }, { ToolExecutionPipeline }, native, subagent] = await Promise.all([
    load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-tools'), load('@deepseek-ai/dsh-tools/pipeline'),
    load('@deepseek-ai/dsh-tool-subagent'), load('@deepseek-ai/dsh-subagent'),
  ]);
  const ctx = new Context();
  const starts = [], sections = [], contexts = [], projections = [];
  const hooks = {};
  let stored = settings();
  const llm = {
    listProviders: () => [{ id: 'test', name: 'Test' }],
    listModels: async () => [{ id: 'fast', name: 'Fast' }, { id: 'mini', name: 'Mini' }],
    resolveModelInfo: async (_provider, model) => {
      if (hooks.unavailable === model) throw new Error('unavailable');
      return { id: model, name: model, ...(model === 'mini' ? {} : { reasoning: { efforts: [{ id: 'high', name: 'High' }, { id: 'max', name: 'Max' }], defaultEffort: 'high' } }) };
    },
    resolveCallConfig: async selection => { await hooks.preflight?.(); return selection; },
  };
  const router = new AgentControlCenterRouter({ llm }, { global: { get: () => stored } });
  ctx.provide('agentControlCenterRouter', router);
  ctx.provide('systemPrompt', {
    section: section => { sections.push(section); return () => {}; },
    context: context => { contexts.push(context); return () => {}; },
    getSectionOrder: () => 10, getContextOrder: () => 20, tools: () => () => {},
  });
  ctx.provide('sessionProjections', { register: async definition => {
    projections.push(definition);
    return { stateOf: session => session.policy ?? null };
  } });
  ctx.provide('agents', { list: () => [], get: () => undefined });
  ctx.provide('sessions', { get: () => undefined });
  const providers = new Map(['spawn', 'fork'].map(name => [name, {
    name, inheritsParentContext: name === 'fork', prepareContinuable() {},
    capabilities: { agentOptions: true, depthLimit: true, agentPreset: name === 'spawn' },
  }]));
  ctx.provide('subagents', {
    getProvider: name => providers.get(name), resolveMaxDepth: configured => configured === 'provider-managed' ? undefined : configured ?? 1,
    startActivation: async spec => { starts.push(spec); return { name: `child-${starts.length}` }; },
  });
  ctx.provide('llm', llm);
  await ctx.plugin(ToolsService, {});
  const pipeline = new ToolExecutionPipeline(ctx);
  let id = 0;
  const parent = {
    id: 'parent', options: { provider: 'test', model: 'fast', reasoningEffort: 'max' },
    session: { policy: [{ provider: 'test', model: 'fast' }, { provider: 'test', model: 'mini' }],
      requestHeader: () => ({ config: { provider: 'test', model: 'fast', reasoningEffort: 'max' } }), header: { delegationDepth: 1 } },
  };
  const execute = async (name, args) => {
    const prepared = await pipeline.prepare({ name, arguments: args, callId: `compat-${++id}`, agent: parent, signal: new AbortController().signal });
    assert.equal(prepared.kind, 'dispatch');
    return pipeline.complete(prepared.exec, await pipeline.dispatch(prepared.exec));
  };
  return { ctx, native, runtime: { native, parentOptions: subagent.parentAgentOptionsForDelegation }, starts, sections, contexts, projections, providers, parent, hooks, execute,
    store: value => { stored = value; }, getStored: () => structuredClone(stored), close: () => ctx.fiber.dispose() };
}
const task = { description: 'Routing task', prompt: 'x'.repeat(20000), cwd: '.', name: 'reviewer' };

test('same-name adapter changes only candidate routing wording and leaves native task contracts and prompts intact', { skip: !anchor }, async () => {
  const native = await fixture(), adapted = await fixture();
  const replacement = await import('../tool.js');
  assert.strictEqual(replacement.Config, native.native.Config, 'the public module exports the installed native Config');
  assert.deepEqual(replacement.inject, [...native.native.inject, 'agentControlCenterRouter']);
  try {
    for (const f of [native, adapted]) {
      for (const provider of ['spawn', 'fork']) {
        const config = { provider, toolName: provider === 'spawn' ? 'subagent' : 'subagent_fork', modelSelection: true, modelDiscovery: provider === 'spawn', maxDepth: 1 };
        if (f === native) await f.native.apply(f.ctx, config);
        else await replacement.apply(f.ctx, config);
      }
    }
    assert.deepEqual(adapted.ctx.tools.definitions().map(tool => tool.name), ['list_subagent_models', 'subagent', 'subagent_fork']);
    for (const tool of native.ctx.tools.definitions()) {
      const actual = adapted.ctx.tools.get(tool.name);
      const parameters = structuredClone(actual.parameters);
      if (tool.name !== 'list_subagent_models') {
        assert.equal(parameters.properties.capability.type, 'integer');
        delete parameters.properties.capability;
        assert.equal(actual.description, tool.description.replace(
          ' Omit `provider`, `model`, and `reasoning_effort` to use child defaults, falling back to ',
          ' Omit `capability`, `provider`, and `model` to use the saved default candidate. Without saved routing, use child defaults, falling back to ',
        ));
        assert.match(parameters.properties.reasoning_effort.description, /chosen or default candidate/);
        parameters.properties.reasoning_effort.description = tool.parameters.properties.reasoning_effort.description;
      } else {
        assert.match(actual.description, /Session-authorized candidates/);
      }
      assert.deepEqual(parameters, tool.parameters, 'only capability and reasoning_effort wording change');
      assert.deepEqual(actual.output.schema, tool.output.schema);
      assert.equal(actual.parameters.properties.prompt?.maxLength, undefined);
    }
    assert.deepEqual(adapted.sections.map(row => row.name), native.sections.map(row => row.name));
    for (let index = 0; index < native.sections.length; index++) assert.equal(adapted.sections[index].text({}), native.sections[index].text({}));
    for (let index = 0; index < native.contexts.length; index++) {
      assert.equal(adapted.contexts[index].text({ agent: adapted.parent }), native.contexts[index].text({ agent: native.parent }));
    }
    assert.deepEqual(adapted.projections.map(row => [row.key, row.stateVersion]), native.projections.map(row => [row.key, row.stateVersion]));
  } finally { await native.close(); await adapted.close(); }
});

test('installed native activation handles new/default routing, authorization and unconfigured fallback', { skip: !anchor }, async () => {
  const f = await fixture();
  try {
    await installNativeAdapter(f.ctx, { provider: 'spawn', toolName: 'subagent', modelSelection: true, modelDiscovery: true, agentOptions: { maxTokens: 1234 } }, f.runtime);
    const first = await f.execute('subagent', task);
    assert.equal(first.isError, false, JSON.stringify(first));
    assert.deepEqual(first.value, { kind: 'activation', name: 'child-1' });
    assert.deepEqual(first.meta, first.value, 'native activation presentation metadata survives');
    assert.equal(f.starts[0].agentOptions.maxTokens, 1234);
    assert.equal(f.starts[0].agentOptions.model, 'fast');
    assert.equal(f.starts[0].agentOptions.reasoningEffort, 'high');
    assert.equal(f.starts[0].prompt[0].text.length, 20000);
    assert.equal(f.starts[0].delivery, 'parent');
    const explicit = await f.execute('subagent', { ...task, capability: 2 });
    assert.equal(explicit.isError, false, JSON.stringify(explicit));
    assert.equal(f.starts[1].agentOptions.model, 'mini');
    assert.equal(f.starts[1].agentOptions.reasoningEffort, undefined);
    const denied = await f.execute('subagent', { ...task, provider: 'test', model: 'outside' });
    assert.equal(denied.isError, true);
    f.parent.session.policy = [{ provider: 'test', model: 'mini' }];
    const unauthorizedDefault = await f.execute('subagent', task);
    assert.equal(unauthorizedDefault.isError, true, 'saved default does not bypass native Session authorization');
    assert.equal(f.starts.length, 2);
    f.parent.session.policy = undefined;
    assert.equal((await f.execute('subagent', task)).isError, false, 'without policy, native accepts only the current parent route');
    f.store({ version: 2, revision: 2, default: null, tiers: [] });
    assert.equal((await f.execute('subagent', task)).isError, false);
    assert.deepEqual(f.starts.at(-1).agentOptions, { maxTokens: 1234 }, 'unconfigured extension keeps native child defaults/parent inheritance');
  } finally { await f.close(); }
});

test('native disabled selection, provider replacement and unload semantics survive adaptation', { skip: !anchor }, async () => {
  const f = await fixture();
  try {
    await installNativeAdapter(f.ctx, { provider: 'fork', toolName: 'subagent_fork' }, f.runtime);
    const tool = f.ctx.tools.get('subagent_fork');
    assert.equal(tool.parameters.properties.capability, undefined);
    assert.equal((await f.execute('subagent_fork', task)).isError, false);
    assert.equal(f.starts[0].agentOptions, undefined);
    assert.equal((await f.execute('subagent_fork', { ...task, capability: 1 })).isError, true);
    assert.equal((await f.execute('subagent_fork', { ...task, provider: 'test', model: 'fast' })).isError, true);
    f.providers.delete('fork');
    f.ctx.emit('subagent/provider-removed', 'fork');
    assert.equal(f.ctx.tools.get('subagent_fork'), undefined);
    const replacement = { name: 'fork', inheritsParentContext: true, capabilities: { agentOptions: true, depthLimit: true } };
    f.providers.set('fork', replacement);
    f.ctx.emit('subagent/provider-added', replacement);
    assert.ok(f.ctx.tools.get('subagent_fork'));
  } finally { await f.close(); }
  assert.equal(f.ctx.get('tools'), undefined, 'disposing the composition releases its tools service and registrations');
});

test('candidate discovery stays native-shaped and filters unavailable or unauthorized models', { skip: !anchor }, async () => {
  const f = await fixture();
  try {
    await installNativeAdapter(f.ctx, { provider: 'spawn', modelSelection: true, modelDiscovery: true }, f.runtime);
    assert.equal((await f.execute('list_subagent_models', {})).value, 'test — Test');
    const models = await f.execute('list_subagent_models', { provider: 'test' });
    assert.equal(models.isError, false, JSON.stringify(models));
    assert.match(models.value, /Candidate: 1 \(saved default\)/);
    assert.match(models.value, /Candidate: 2/);
    assert.match(models.value, /Reasoning efforts: high \(default\), max/);
    f.hooks.unavailable = 'mini';
    const available = await f.execute('list_subagent_models', { provider: 'test' });
    assert.doesNotMatch(available.value, /mini/);
    f.parent.session.policy = [{ provider: 'test', model: 'fast' }];
    const model = await f.execute('list_subagent_models', { provider: 'test', model: 'fast' });
    assert.match(model.value, /Reasoning efforts: high \(default\), max/);
    assert.equal((await f.execute('list_subagent_models', { provider: 'test', model: 'mini' })).isError, true);
    f.parent.session.policy = undefined;
    f.hooks.unavailable = 'fast';
    assert.equal((await f.execute('list_subagent_models', { provider: 'test' })).value, '(no available subagent models)');
    assert.equal((await f.execute('list_subagent_models', { model: 'fast' })).isError, true);
  } finally { await f.close(); }
});

test('Spawn and Fork execute default, capability and explicit routes with saved or overridden efforts', { skip: !anchor }, async () => {
  for (const provider of ['spawn', 'fork']) {
    const f = await fixture();
    const toolName = provider === 'spawn' ? 'subagent' : 'subagent_fork';
    try {
      await installNativeAdapter(f.ctx, { provider, toolName, modelSelection: true }, f.runtime);
      for (const [request, model, effort] of [
        [{}, 'fast', 'high'],
        [{ reasoning_effort: 'max' }, 'fast', 'max'],
        [{ capability: 1, reasoning_effort: 'max' }, 'fast', 'max'],
        [{ provider: 'test', model: 'fast' }, 'fast', 'high'],
        [{ provider: 'test', model: 'fast', reasoning_effort: 'max' }, 'fast', 'max'],
        [{ capability: 2 }, 'mini', undefined],
      ]) {
        const result = await f.execute(toolName, { ...task, ...request });
        assert.equal(result.isError, false, JSON.stringify(result));
        assert.equal(f.starts.at(-1).provider, provider);
        assert.equal(f.starts.at(-1).agentOptions.model, model);
        assert.equal(f.starts.at(-1).agentOptions.reasoningEffort, effort);
      }
      for (const request of [
        { provider: 'test' }, { model: 'fast' }, { capability: 0 }, { capability: 1.5 },
        { capability: 3 }, { capability: 1, provider: 'test', model: 'fast' },
        { reasoning_effort: 'unsupported' },
      ]) assert.equal((await f.execute(toolName, { ...task, ...request })).isError, true);
      assert.equal(f.starts.length, 6);
    } finally { await f.close(); }
  }
});

test('modelSelection and modelDiscovery independently control each native instance', { skip: !anchor }, async () => {
  for (const provider of ['spawn', 'fork']) {
    for (const modelSelection of [false, true]) {
      for (const modelDiscovery of [false, true]) {
        const f = await fixture();
        try {
          const config = { provider, toolName: 'custom_delegate', modelSelection, modelDiscovery };
          await installNativeAdapter(f.ctx, config, f.runtime);
          const tool = f.ctx.tools.get(config.toolName);
          assert.equal(!!tool.parameters.properties.capability, modelSelection);
          assert.equal(!!f.ctx.tools.get('list_subagent_models'), modelDiscovery);
          if (!modelSelection) {
            const original = await fixture();
            try {
              await original.native.apply(original.ctx, config);
              assert.equal(tool.description, original.ctx.tools.get(config.toolName).description);
              assert.deepEqual(tool.parameters, original.ctx.tools.get(config.toolName).parameters);
            } finally { await original.close(); }
          }
          assert.equal((await f.execute(config.toolName, task)).isError, false);
          assert.equal(f.starts[0].agentOptions?.model, modelSelection ? 'fast' : undefined);
          assert.equal((await f.execute(config.toolName, { ...task, capability: 2 })).isError, !modelSelection);
          if (modelDiscovery) assert.equal((await f.execute('list_subagent_models', { provider: 'test' })).isError, false);
        } finally { await f.close(); }
      }
    }
  }
});

test('unconfigured discovery and explicit calls use native defaults; discovery has one owner per scope', { skip: !anchor }, async () => {
  const f = await fixture();
  try {
    f.store({ version: 2, revision: 2, default: null, tiers: [] });
    await installNativeAdapter(f.ctx, { provider: 'spawn', modelSelection: true, modelDiscovery: true }, f.runtime);
    const models = await f.execute('list_subagent_models', { provider: 'test' });
    assert.equal(models.value, 'test/fast — Fast\ntest/mini — Mini');
    assert.doesNotMatch(models.value, /Candidate:/);
    assert.equal((await f.execute('subagent', { ...task, provider: 'test', model: 'fast' })).isError, false);
    assert.equal(f.starts[0].agentOptions.reasoningEffort, undefined, 'omission uses native model default');
    assert.equal((await f.execute('subagent', { ...task, reasoning_effort: 'max' })).isError, true);
    assert.equal((await f.execute('subagent', { ...task, capability: 1 })).isError, true);
    await assert.rejects(installNativeAdapter(f.ctx, { provider: 'fork', toolName: 'subagent_fork', modelSelection: true, modelDiscovery: true }, f.runtime), /duplicate|registered|already/i);
  } finally { await f.close(); }
});

test('settings changes during native preflight cannot create a stale child', { skip: !anchor }, async () => {
  const f = await fixture();
  try {
    await installNativeAdapter(f.ctx, { provider: 'spawn', modelSelection: true }, f.runtime);
    let preflights = 0;
    f.hooks.preflight = () => {
      if (++preflights === 2) f.store({ ...f.getStored(), revision: 2 });
    };
    const result = await f.execute('subagent', task);
    assert.equal(result.isError, true);
    assert.match(result.error.message, /settings changed/i);
    assert.equal(f.starts.length, 0);
  } finally { await f.close(); }
});
