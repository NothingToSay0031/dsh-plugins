/** Opt-in smoke against the installed DSH pipeline; no live profile is loaded. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import * as listPolicy from '../index.js';

const anchor = process.env.DSH_LIST_POLICY_TEST_ANCHOR;

test('installed metadata reader accepts the bundle and list policy locales without errors',
  { skip: !anchor }, async () => {
    const require = createRequire(path.join(anchor, 'package.json'));
    const { readPluginMeta } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href);
    const parentURL = new URL('../index.js', import.meta.url).href;
    for (const [specifier, english, chinese] of [
      ['@local/dsh-model-list-policy', 'Model tool list filtering', '模型工具列表精简'],
    ]) {
      const meta = readPluginMeta(specifier, parentURL);
      assert.ok(meta, specifier);
      assert.equal(meta.error, undefined, JSON.stringify(meta));
      assert.equal(meta.title.en, english);
      assert.equal(meta.title.zh, chinese);
      assert.match(meta.icon, /^data:image\/svg\+xml;base64,/);
    }
  });

test('installed DSH dispatch filters canonical value, model text and durable log; disposal restores native output',
  { skip: !anchor }, async () => {
    const require = createRequire(path.join(anchor, 'package.json'));
    const load = spec => import(pathToFileURL(require.resolve(spec)).href);
    const { Context } = await load('@deepseek-ai/cordis');
    const { ToolExecutionPipeline, executeToolBatch } = await load('@deepseek-ai/dsh-tools/pipeline');
    const ctx = new Context();
    const entries = [
      { name: 'lead', status: 'running', description: 'root agent' },
      { name: 'expired-worker', status: 'inactive', description: 'old task' },
      { name: 'recent-worker', status: 'inactive', description: 'new task' },
    ];
    const tool = {
      name: 'list_agents', description: 'fixture native list', parameters: {},
      output: {
        schema: { type: 'array', items: { type: 'object', properties: {
          name: { type: 'string' }, status: { type: 'string' }, description: { type: 'string' },
        }, required: ['name', 'status'] } },
        render: (_args, value) => [{ type: 'text', text: value.map(entry =>
          `${entry.name} [${entry.status}] — ${entry.description}`).join('\n') }],
      },
      execute: async () => entries,
    };
    // Only tool lookup and cold observations are fixtures; dispatch, result
    // validation/rendering, scoped events and batch logging are shipped DSH code.
    const tools = {
      executable: name => name === tool.name ? tool : undefined,
      get: name => name === tool.name ? tool : undefined,
      checkGuards: () => undefined,
    };
    ctx.provide('tools', tools);
    ctx.provide('agents', { get: () => undefined });
    ctx.provide('subagents', { resolveName: async (_agent, name) => name });
    let released = 0;
    ctx.provide('sessionQuery', { observeSession: async id => ({
      header: { createdAt: Date.now() - (id === 'expired-worker' ? 48 : 1) * 3_600_000 },
      events: [], inheritedEventCount: 0,
      [Symbol.dispose]() { released++; },
    }) });
    const policy = ctx.plugin(listPolicy, { inactiveHours: 24 });
    await policy;
    try {
      const pipeline = new ToolExecutionPipeline(ctx, ctx.tools);
      const exec = { name: 'list_agents', arguments: {}, callId: 'canonical-test',
        agent: { id: 'root' }, signal: new AbortController().signal };
      const prepared = await pipeline.prepare(exec);
      assert.equal(prepared.kind, 'dispatch');
      const canonical = await pipeline.complete(prepared.exec, await pipeline.dispatch(prepared.exec));
      assert.equal(canonical.isError, false, JSON.stringify(canonical));
      assert.deepEqual(canonical.value.map(row => row.name), ['lead', 'recent-worker']);
      assert.doesNotMatch(JSON.stringify(canonical.content), /expired-worker/);
      assert.deepEqual(entries.map(row => row.name), ['lead', 'expired-worker', 'recent-worker']);

      // PTC sub-dispatches carry a parent token and consume the canonical JSON value.
      const nested = await pipeline.prepare({ ...exec, callId: 'nested-call', parent: Symbol('ptc-parent') });
      const nestedResult = await pipeline.complete(nested.exec, await pipeline.dispatch(nested.exec));
      assert.equal(nestedResult.isError, false);
      assert.deepEqual(nestedResult.value.map(row => row.name), ['lead', 'recent-worker']);

      const events = [];
      const agent = { id: 'root', session: { append(type, data) {
        events.push({ type, data }); return { seq: events.length - 1 };
      } } };
      const batch = await executeToolBatch({
        calls: [{ type: 'tool-call', id: 'model-call', name: 'list_agents', arguments: '{}' }],
        agent, signal: new AbortController().signal, log: { turn: 1, step: 1 },
      }, pipeline, () => 1);
      assert.equal(batch.results.length, 1);
      assert.equal(events.filter(event => event.type === 'tool/result').length, 1);
      assert.doesNotMatch(JSON.stringify(batch), /expired-worker/);
      assert.doesNotMatch(JSON.stringify(events.find(event => event.type === 'tool/result')), /expired-worker/);
      assert.match(JSON.stringify(batch), /recent-worker/);
      assert.equal(released, 6);

      // Plugin disposal removes the Host listener; native values return unchanged.
      await policy.dispose();
      const restored = await pipeline.prepare({ ...exec, callId: 'after-disposal' });
      const result = await pipeline.complete(restored.exec, await pipeline.dispatch(restored.exec));
      assert.equal(result.value.length, 3);
      assert.match(JSON.stringify(result.content), /expired-worker/);
    } finally {
      await ctx.fiber.dispose();
    }
  });

test('installed list_agents preserves the capacity envelope without extra membership or history calls',
  { skip: !anchor }, async () => {
    const require = createRequire(path.join(anchor, 'package.json'));
    const { Context } = require('@deepseek-ai/cordis');
    const { ToolExecutionPipeline } = require('@deepseek-ai/dsh-tools/pipeline');
    const native = require('@deepseek-ai/dsh-tool-subagent-control');
    const ctx = new Context(), definitions = new Map();
    let extra = 0, traversals = 0;
    ctx.provide('tools', {
      register(tool) { definitions.set(tool.name, tool); return () => definitions.delete(tool.name); },
      get: name => definitions.get(name), checkGuards: () => undefined,
    });
    ctx.provide('agents', { get: id => id === 'root' ? { status: 'running' } : undefined });
    ctx.provide('subagents', {
      rootOf: agent => agent, capacityOf: () => ({ running: 1, limit: 128 }),
      async listDescendants() {
        traversals++;
        return Array.from({ length: 128 }, (_, i) => ({ kind: 'child', id: `c${i}`, mode: 'continuable', label: 'test' }));
      },
      resolveName() { extra++; },
    });
    ctx.provide('sessionQuery', { observeSession() { extra++; } });
    ctx.provide('systemPrompt', { context: () => () => {}, getContextOrder: () => 1 });
    try {
      await ctx.plugin(native, {});
      await ctx.plugin(listPolicy, {});
      const pipeline = new ToolExecutionPipeline(ctx, ctx.tools);
      const prepared = await pipeline.prepare({ name: 'list_agents', callId: 'test', arguments: {},
        agent: { id: 'root' }, signal: new AbortController().signal });
      assert.equal(prepared.kind, 'dispatch');
      const result = await pipeline.complete(prepared.exec, await pipeline.dispatch(prepared.exec));
      assert.equal(result.isError, false, JSON.stringify(result.error));
      assert.equal(result.value.running, 1);
      assert.equal(result.value.limit, 128);
      assert.equal(result.value.agents.length, 129);
      assert.equal(traversals, 1);
      assert.equal(extra, 0);
    } finally { await ctx.fiber.dispose(); }
  });

test('installed native job_list omits 6h terminal jobs from value, nested results and model log without deleting jobs',
  { skip: !anchor }, async () => {
    const require = createRequire(path.join(anchor, 'package.json'));
    const load = spec => import(pathToFileURL(require.resolve(spec)).href);
    const { Context } = await load('@deepseek-ai/cordis');
    const { ToolExecutionPipeline, executeToolBatch } = await load('@deepseek-ai/dsh-tools/pipeline');
    const nativeJobs = await load('@deepseek-ai/dsh-tool-jobs');
    const ctx = new Context();
    const definitions = new Map();
    ctx.provide('tools', {
      register(tool) { definitions.set(tool.name, tool); return () => definitions.delete(tool.name); },
      executable: name => definitions.get(name), get: name => definitions.get(name),
      checkGuards: () => undefined,
    });
    const now = Date.now();
    const jobs = [
      ['expired-job', 'completed', now - 7 * 3_600_000],
      ['recent-job', 'failed', now - 3_600_000],
      ['running-job', 'running', undefined],
      ['stopping-job', 'stopping', undefined],
    ].map(([id, status, finishedAt]) => ({
      id, status, kind: 'pwsh', label: id, startedAt: now - 48 * 3_600_000,
      ...(finishedAt === undefined ? {} : { finishedAt }),
      output: { total: 0, earliest: 0 },
    }));
    ctx.provide('jobs', {
      list(caller) { assert.equal(caller, 'owner'); return jobs; },
      attachController: () => () => {}, events: { subscribe: () => () => {} },
    });
    ctx.provide('agents', { get: () => undefined });
    ctx.provide('subagents', {});
    ctx.provide('sessionQuery', {});
    ctx.provide('systemPrompt', { section: () => () => {}, getSectionOrder: () => 1 });
    const controller = ctx.plugin(nativeJobs, {});
    const policy = ctx.plugin(listPolicy, {});
    await controller;
    await policy;
    try {
      assert.ok(definitions.has('job_list'), 'shipped job_list registered');
      const pipeline = new ToolExecutionPipeline(ctx, ctx.tools);
      const events = [];
      const agent = { id: 'owner', session: { append(type, data) {
        events.push({ type, data }); return { seq: events.length - 1 };
      } } };
      const batch = await executeToolBatch({
        calls: [{ type: 'tool-call', id: 'job-model-call', name: 'job_list', arguments: '{}' }],
        agent, signal: new AbortController().signal, log: { turn: 1, step: 1 },
      }, pipeline, () => 1);
      assert.equal(batch.results[0].result.isError, false, JSON.stringify(batch));
      assert.deepEqual(batch.results[0].result.value.map(row => row.id), ['recent-job', 'running-job', 'stopping-job']);
      assert.doesNotMatch(JSON.stringify(batch), /expired-job/);
      const logged = events.find(event => event.type === 'tool/result');
      assert.ok(logged);
      assert.doesNotMatch(JSON.stringify(logged), /expired-job/);
      assert.match(JSON.stringify(logged), /recent-job/);
      assert.equal(jobs.length, 4);
      const exec = { name: 'job_list', arguments: {}, callId: 'nested-job-call',
        agent, signal: new AbortController().signal, parent: Symbol('ptc-parent') };
      const nested = await pipeline.prepare(exec);
      const result = await pipeline.complete(nested.exec, await pipeline.dispatch(nested.exec));
      assert.equal(result.isError, false);
      assert.equal(result.value.length, 3);
      await policy.dispose();
      const restored = await pipeline.prepare({ ...exec, callId: 'restored-job-call' });
      const original = await pipeline.complete(restored.exec, await pipeline.dispatch(restored.exec));
      assert.equal(original.value.length, 4);
      assert.match(JSON.stringify(original.content), /expired-job/);
    } finally {
      await ctx.fiber.dispose();
    }
  });
