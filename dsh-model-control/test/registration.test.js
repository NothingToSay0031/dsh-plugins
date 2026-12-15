import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, inject } from '../index.js';

test('the plugin awaits registration of only the reply provenance projection', async () => {
  const projections = [];
  let resolveRegistration;
  let ready = false;
  const registration = new Promise(resolve => { resolveRegistration = resolve; });
  const ctx = { sessionProjections: { register: projection => { projections.push(projection); return registration.then(() => { ready = true; }); } } };
  const applying = apply(ctx);
  assert.deepEqual(inject, ['sessionProjections']);
  assert.equal(projections.length, 1);
  assert.equal(projections[0].key, 'localModelReplyProvenance');
  assert.equal(ready, false);
  let applied = false;
  void applying.then(() => { applied = true; });
  await Promise.resolve();
  assert.equal(applied, false, 'activation remains pending until registration is ready');
  resolveRegistration();
  await applying;
  assert.equal(ready, true);
});

test('the plugin no longer touches provider configuration or model budgets', () => {
  assert.deepEqual(inject, ['sessionProjections']);
});
