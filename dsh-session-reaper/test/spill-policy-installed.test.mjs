/**
 * Installed-runtime integration coverage for @deepseek-ai/dsh-spill-policy.
 *
 * The package is loaded from the exact installation the Desktop process resolved
 * from DSH_INSTALL_DIR / DSH_HOST_ANCHOR, then driven through the two waterfall
 * listeners the installed plugin registers: `tools/post-execute` and
 * `tools/ptc-dispatch-log`. Plain Node cannot traverse app.asar, so every case
 * is skipped there by design; `test/run-installed.mjs` requires zero skips under
 * the Desktop Electron runtime.
 *
 * The spill backend is a structural stub that honors the SpillStore contract:
 * `saveText` persists the complete input and rejects on a real storage failure.
 * That keeps the test offline while asserting the installed policy's replacement,
 * canonical-value, `read`, PTC-log, and best-effort failure behavior.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const CAP = 256;
const BODY = `HEAD-MARKER-${'a'.repeat(4000)}-MIDDLE-${'b'.repeat(4000)}-TAIL-MARKER`;
const ACCEPT = Object.freeze({ kind: 'accept' });

const hostAnchor = process.env.DSH_HOST_ANCHOR;
const installDir = process.env.DSH_INSTALL_DIR;
const anchor = hostAnchor ?? (installDir === undefined ? undefined : path.join(installDir, 'package.json'));

function isFile(target) {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

const installedRuntime = Boolean(process.versions.electron) && anchor !== undefined && isFile(anchor);
const installedTest = installedRuntime ? test : test.skip;

let loaded;
function loadInstalled() {
  loaded ??= (async () => {
    assert.ok(process.versions.electron, 'installed spill-policy tests require the Desktop Electron runtime');
    assert.ok(anchor !== undefined && isFile(anchor), 'DSH_INSTALL_DIR/DSH_HOST_ANCHOR must point inside the installed app.asar');
    const require = createRequire(anchor);
    const importSpec = spec => import(pathToFileURL(require.resolve(spec)).href);
    const [policy, estimate] = await Promise.all([
      importSpec('@deepseek-ai/dsh-spill-policy'),
      importSpec('@deepseek-ai/dsh-token-meter/estimate'),
    ]);
    const manifest = require('@deepseek-ai/dsh-spill-policy/package.json');
    return {
      policy,
      estimateContent: estimate.estimateContent,
      version: manifest.version,
      resolved: require.resolve('@deepseek-ai/dsh-spill-policy'),
    };
  })();
  return loaded;
}

class StubStore {
  saves = [];
  fail = false;

  async saveText(input) {
    if (this.fail) throw new Error('disk full');
    this.saves.push(input);
    return {
      locator: `/spill/${input.suggestedName}`,
      bytes: Buffer.byteLength(input.content, 'utf8'),
      retrievalHint: 'Use read with offset/limit to inspect this spill file.',
    };
  }
}

async function createHarness({ maxInlineTokens = CAP, store = new StubStore(), withSpill = true } = {}) {
  const { policy } = await loadInstalled();
  const listeners = new Map();
  const services = new Map();
  const warnings = [];
  if (withSpill) services.set('spillStore', store);
  const ctx = {
    on(event, listener) {
      listeners.set(event, listener);
      return () => { listeners.delete(event); };
    },
    get(name) {
      return services.get(name);
    },
    logger: {
      warn(message) {
        warnings.push(String(message));
      },
    },
  };
  policy.apply(ctx, { maxInlineTokens });
  const listener = (event) => {
    const found = listeners.get(event);
    assert.equal(typeof found, 'function', `installed spill-policy registered no ${event} listener`);
    return found;
  };
  return {
    store,
    warnings,
    postExecute(exec, result, next = async () => ACCEPT) {
      return listener('tools/post-execute')(exec, result, next);
    },
    ptcDispatchLog(dispatch, next) {
      return listener('tools/ptc-dispatch-log')(dispatch, next);
    },
  };
}

const SIGNAL = new AbortController().signal;

function execution(name, { sessionId = 'session-1', parent } = {}) {
  return {
    callId: `call-${name}`,
    name,
    arguments: {},
    signal: SIGNAL,
    agent: { session: { header: { id: sessionId } } },
    ...(parent === undefined ? {} : { parent }),
  };
}

function textResult(text, value = { ok: true }) {
  return { isError: false, value, content: [{ type: 'text', text }] };
}

function textOf(content) {
  return content.filter(block => block.type === 'text').map(block => block.text).join('');
}

installedTest('resolves the installed spill-policy package and exposes the loader plugin surface', async () => {
  const { policy, version, resolved } = await loadInstalled();
  assert.equal(policy.name, 'spill-policy');
  assert.deepEqual(policy.inject, ['tools']);
  assert.equal(typeof policy.apply, 'function');
  assert.notEqual(policy.Config, undefined);
  assert.match(version, /^\d+\.\d+\.\d+/);
  const root = path.resolve(hostAnchor === undefined ? installDir : path.dirname(hostAnchor));
  assert.ok(
    path.resolve(resolved).toLowerCase().startsWith(`${root.toLowerCase()}${path.sep}`),
    `resolved spill-policy outside the installation: ${resolved}`,
  );
});

installedTest('stores the complete oversized text and returns a head/tail preview plus a spill notice', async () => {
  const { estimateContent } = await loadInstalled();
  const store = new StubStore();
  const harness = await createHarness({ store });
  const result = textResult(BODY);
  const decision = await harness.postExecute(execution('big'), result);

  assert.equal(decision.kind, 'accept');
  assert.equal(store.saves.length, 1);
  const save = store.saves[0];
  assert.equal(save.content, BODY);
  assert.deepEqual(save.source, { kind: 'tool', toolName: 'big', callId: 'call-big', label: 'result' });
  assert.equal(save.suggestedName, 'big.txt');
  assert.deepEqual(save.owner, { sessionId: 'session-1' });
  assert.equal(result.content[0].text, BODY);

  const content = decision.content;
  assert.ok(Array.isArray(content));
  const text = textOf(content);
  assert.ok(text.startsWith('HEAD-MARKER-'), 'the head of the result must be retained');
  assert.ok(text.includes('-TAIL-MARKER'), 'the tail of the result must be retained');
  const noticeIndex = text.indexOf('(Omitted ');
  assert.ok(noticeIndex > text.indexOf('-TAIL-MARKER'), 'the notice must follow the retained tail');
  assert.ok(text.includes('Full formatted result stored at: /spill/big.txt.'));
  assert.ok(text.includes('Use read with offset/limit to inspect this spill file.'));
  assert.ok(estimateContent(content) <= CAP, 'the replacement must stay within maxInlineTokens');
});

installedTest('keeps the canonical value intact when only the model-facing content is spilled', async () => {
  const store = new StubStore();
  const harness = await createHarness({ store });
  const canonical = { rows: [1, 2, 3] };
  const result = textResult(BODY, canonical);
  const decision = await harness.postExecute(execution('big'), result);

  assert.equal(result.value, canonical);
  assert.equal(decision.kind, 'accept');
  assert.ok(!Object.hasOwn(decision, 'value'));
  assert.equal(store.saves.length, 1);
});

installedTest('passes an accept decision carrying a canonical value through untouched', async () => {
  const store = new StubStore();
  const harness = await createHarness({ store });
  const replacement = { canonical: 'value' };
  const valueDecision = { kind: 'accept', value: replacement };
  const decision = await harness.postExecute(
    execution('big'),
    textResult(BODY),
    async () => valueDecision,
  );

  assert.equal(decision, valueDecision);
  assert.equal(decision.value, replacement);
  assert.equal(store.saves.length, 0);
});

installedTest('exempts read results from spilling', async () => {
  const store = new StubStore();
  const harness = await createHarness({ store });
  const decision = await harness.postExecute(execution('read'), textResult(BODY));

  assert.equal(decision, ACCEPT);
  assert.equal(store.saves.length, 0);
});

installedTest('bounds a text-only PTC sub-result only in its dispatch log copy', async () => {
  const { estimateContent } = await loadInstalled();
  const store = new StubStore();
  const harness = await createHarness({ store });
  const parent = execution('run_code', { parent: Symbol('outer') });
  const content = [{ type: 'text', text: BODY }];

  const postDecision = await harness.postExecute(parent, { isError: false, content });
  assert.equal(postDecision, ACCEPT);
  assert.equal(store.saves.length, 0);

  const dispatch = {
    exec: parent,
    agent: parent.agent,
    subCallId: 'call-run_code:ptc:1',
    name: 'subtool',
    isError: false,
    content,
  };
  const logged = await harness.ptcDispatchLog(dispatch, async () => dispatch.content);
  assert.equal(store.saves.length, 1);
  const save = store.saves[0];
  assert.equal(save.content, BODY);
  assert.deepEqual(save.source, {
    kind: 'tool',
    toolName: 'subtool',
    callId: 'call-run_code:ptc:1',
    label: 'dispatch',
  });
  assert.equal(save.suggestedName, 'subtool.txt');
  const text = textOf(logged);
  assert.ok(text.startsWith('HEAD-MARKER-'));
  assert.ok(text.includes('-TAIL-MARKER'));
  assert.ok(text.includes('Full formatted result stored at: /spill/subtool.txt.'));
  assert.ok(estimateContent(logged) <= CAP);
  assert.equal(dispatch.content[0].text, BODY, 'the dispatch input must not be mutated');
});

installedTest('keeps the original result when spill storage rejects', async () => {
  const store = new StubStore();
  store.fail = true;
  const harness = await createHarness({ store });
  const result = textResult(BODY);
  const decision = await harness.postExecute(execution('big'), result);

  assert.equal(decision, ACCEPT);
  assert.equal(result.content[0].text, BODY);
  assert.equal(store.saves.length, 0);
  assert.equal(harness.warnings.length, 1);
  assert.match(harness.warnings[0], /spill-policy/);
  assert.match(harness.warnings[0], /disk full/);
  assert.match(harness.warnings[0], /keeping the inline content/);
});

installedTest('keeps the original result when no spill backend is loaded', async () => {
  const harness = await createHarness({ withSpill: false });
  const result = textResult(BODY);
  const decision = await harness.postExecute(execution('big'), result);

  assert.equal(decision, ACCEPT);
  assert.equal(result.content[0].text, BODY);
  assert.equal(harness.store.saves.length, 0);
  assert.equal(harness.warnings.length, 1);
  assert.match(harness.warnings[0], /no ctx\.spillStore backend loaded/);
});
