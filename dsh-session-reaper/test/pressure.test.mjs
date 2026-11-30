import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldDeferHotReaping } from '../pressure.mjs';

test('ordinary pressure preserves the interactive hot window', () => {
  assert.equal(shouldDeferHotReaping({ hotUntil: 121000, now: 1000, underPressure: false }), true);
});

test('pressure bypasses even a fresh hot window', () => {
  assert.equal(shouldDeferHotReaping({ hotUntil: 121000, now: 1000, underPressure: true }), false);
});

test('expired and boundary hot windows never defer reaping', () => {
  for (const underPressure of [false, true]) {
    for (const hotUntil of [0, 999, 1000]) {
      assert.equal(shouldDeferHotReaping({ hotUntil, now: 1000, underPressure }), false);
    }
  }
});

test('a renewed open is deferred only while pressure stays below the threshold', () => {
  const reopened = { hotUntil: 241000, now: 121000 };
  assert.equal(shouldDeferHotReaping({ ...reopened, underPressure: false }), true);
  assert.equal(shouldDeferHotReaping({ ...reopened, underPressure: true }), false);
});
