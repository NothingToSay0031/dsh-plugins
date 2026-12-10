// A model picked in the UI is a durable `model/selection`, and `dsh-compaction-basic`
// never consults it: the summarizer stays on the model that last answered. These
// tests pin the re-route that makes the summary follow the Session's current model,
// including the guards that keep a summary from failing on a target too small for it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clampMaxTokens, decideReroute, installEnvelope, pickEffort } from '../envelope.js';

const ROUTED = { provider: 'magpie', model: 'codemaker/gpt-6.1-sol-hc-yd', reasoningEffort: 'max' };
const SELECTED = { provider: 'magpie', model: 'codemaker/deepseek-flash', reasoningEffort: 'high' };
const COMPACTION = {
  purpose: 'compaction',
  provider: ROUTED.provider,
  model: ROUTED.model,
  sessionId: 'session-1',
  messages: [],
  maxTokens: 64000,
};

function fakeLlm() {
  const seen = [];
  return {
    seen,
    async *stream(options) {
      seen.push(options);
      yield { type: 'text', text: 'ok' };
    },
  };
}

/** Install with a fixed selection and capability, and drain one call. */
async function run(callOptions, { selection = SELECTED, capability = {}, pressure, config = {}, cap } = {}) {
  const llm = fakeLlm();
  const installed = installEnvelope(llm, () => ROUTED, {
    config,
    follow: {
      current: () => selection,
      capability: async () => ({
        contextWindow: 1_000_000,
        defaultMaxTokens: 128_000,
        efforts: ['low', 'medium', 'high', 'max'],
        ...capability,
      }),
      pressure: () => pressure,
      ...cap === undefined ? {} : { cap },
    },
  });
  assert.equal(installed.status, 'installed');
  const call = { ...callOptions };
  for await (const _ of llm.stream(call)) void _;
  return { seen: llm.seen, stats: installed.stats, call, installed };
}

test('decideReroute asks for a re-route only when the selection names another model', () => {
  assert.deepEqual(
    decideReroute(COMPACTION, SELECTED),
    {
      reroute: true,
      reason: 'selection-differs',
      selection: { provider: SELECTED.provider, model: SELECTED.model, reasoningEffort: 'high' },
    },
  );
  assert.equal(decideReroute(COMPACTION, ROUTED).reason, 'already-current');
  assert.equal(decideReroute(COMPACTION, undefined).reason, 'no-selection');
  assert.equal(decideReroute({ ...COMPACTION, purpose: 'step' }, SELECTED).reason, 'other-purpose');
  assert.equal(decideReroute(COMPACTION, SELECTED, { followSelection: false }).reason, 'follow-disabled');
  assert.equal(decideReroute(COMPACTION, { provider: '', model: 'x' }).reason, 'no-selection');
});

test('pickEffort prefers the selection, keeps a compatible routed level, never invents one', () => {
  assert.equal(pickEffort(SELECTED, ROUTED, ['high', 'max']), 'high');
  assert.equal(pickEffort({ ...SELECTED, reasoningEffort: 'xhigh' }, ROUTED, ['high', 'max']), 'max', 'falls back to the routed level');
  assert.equal(pickEffort({ ...SELECTED, reasoningEffort: 'xhigh' }, { ...ROUTED, reasoningEffort: 'xhigh' }, ['high']), undefined);
  assert.equal(pickEffort(SELECTED, ROUTED, []), undefined, 'a model that advertises no level takes none');
});

test('clampMaxTokens never asks a model for more than its own cap', () => {
  assert.equal(clampMaxTokens(64000, 32768), 32768);
  assert.equal(clampMaxTokens(64000, 128000), 64000);
  assert.equal(clampMaxTokens(64000, undefined), 64000);
  assert.equal(clampMaxTokens(undefined, 128000), undefined);
  assert.equal(clampMaxTokens(0, 128000), undefined);
});

test('a compaction call follows the session selection instead of the routed model', async () => {
  const { seen, stats, call } = await run(COMPACTION);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].provider, SELECTED.provider);
  assert.equal(seen[0].model, SELECTED.model);
  assert.equal(seen[0].reasoningEffort, 'high', 'the selection effort is sent');
  assert.equal(stats.rerouted, 1);
  assert.equal(stats.lastReroute.from, `${ROUTED.provider}/${ROUTED.model}`);
  assert.equal(stats.lastReroute.to, `${SELECTED.provider}/${SELECTED.model}`);
  // The caller's object is rewritten too: dsh-compaction-basic records the durable
  // `compaction/summary` envelope from the object it passed in.
  assert.equal(call.provider, SELECTED.provider);
  assert.equal(call.model, SELECTED.model);
});

test('the summary budget follows the target model, capped by what it can produce', async () => {
  // `dsh-compaction-basic` prices the summary from the target's own policy row;
  // a switched-to model must not inherit the routed model's number.
  const ownRow = await run(COMPACTION, { cap: () => 128_000 });
  assert.equal(ownRow.seen[0].maxTokens, 128_000, 'the target policy row wins over the routed budget');

  // The output cap still bounds whatever the policy asks for.
  const overCap = await run(COMPACTION, {
    cap: () => 128_000,
    capability: { defaultMaxTokens: 32768 },
  });
  assert.equal(overCap.seen[0].maxTokens, 32768);
  assert.equal(overCap.stats.lastReroute.policyCap, 128_000);
});

test('the summary cap is clamped to the new model', async () => {
  const { seen, call } = await run(COMPACTION, { capability: { defaultMaxTokens: 32768 } });
  assert.equal(seen[0].maxTokens, 32768);
  // Only the route is recorded back on the caller's object; the cap is not a field
  // `dsh-compaction-basic` reads from it.
  assert.equal(call.maxTokens, 64000);
  assert.equal(call.model, SELECTED.model);
});

test('an effort the new model rejects falls back to a compatible routed level, then to none', async () => {
  // The UI's level does not exist on the new model; the routed level does, so the
  // user's routed intent is kept on a level that model accepts.
  const routedLevel = await run(COMPACTION, { selection: { ...SELECTED, reasoningEffort: 'xhigh' } });
  assert.equal(routedLevel.seen[0].reasoningEffort, 'max');

  // Neither level exists on the new model: send none and let the adapter default.
  const none = await run(COMPACTION, {
    selection: { ...SELECTED, reasoningEffort: 'xhigh' },
    capability: { efforts: ['high'] },
  });
  assert.equal('reasoningEffort' in none.seen[0], false);
});

test('a target too small for the conversation keeps the routed summary', async () => {
  const { seen, stats } = await run(COMPACTION, { pressure: 900_000, capability: { contextWindow: 200_000 } });
  assert.equal(seen[0].model, ROUTED.model, 'the routed model still summarizes');
  assert.equal(stats.rerouted, 0);
  assert.equal(stats.skipped['window-too-small'], 1);
});

test('a selection that cannot be prepared keeps the routed summary', async () => {
  const llm = fakeLlm();
  const installed = installEnvelope(llm, () => ROUTED, {
    follow: {
      current: () => SELECTED,
      capability: async () => {
        throw new Error('not advertised');
      },
    },
  });
  for await (const _ of llm.stream({ ...COMPACTION })) void _;
  assert.equal(llm.seen[0].model, ROUTED.model);
  assert.equal(installed.stats.skipped['reroute-error'], 1);
  assert.equal(installed.stats.rerouted, 0);
});

test('a same-route call keeps the routed effort and is not re-routed', async () => {
  const { seen, stats } = await run(COMPACTION, { selection: { provider: ROUTED.provider, model: ROUTED.model } });
  assert.equal(seen[0].model, ROUTED.model);
  assert.equal(stats.rerouted, 0);
  // No reasoningEffort was supplied by the caller, so the routed level is injected.
  assert.equal(seen[0].reasoningEffort, 'max');
});

test('non-compaction calls are untouched, and so are calls with followSelection off', async () => {
  const step = await run({ ...COMPACTION, purpose: 'step' });
  assert.equal(step.seen[0].model, ROUTED.model);
  assert.equal(step.stats.rerouted, 0);

  const disabled = await run(COMPACTION, { config: { followSelection: false } });
  assert.equal(disabled.seen[0].model, ROUTED.model);
  assert.equal(disabled.stats.rerouted, 0);
  assert.equal(disabled.stats.skipped['follow-disabled'], undefined, 'a disabled feature is not a skip');
});
