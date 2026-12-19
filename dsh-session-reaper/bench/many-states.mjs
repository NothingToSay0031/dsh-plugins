// Run under the installed Electron-as-Node runtime. Synthetic memory-only data.
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { host } from '../test/installed-fixture.mjs';
import { warmStates } from '../state-warmup.mjs';

const { Context } = host('@deepseek-ai/cordis');
const { PersistedSessionDataService } = host('@deepseek-ai/dsh-session-data-persisted');
const n = 16384;
const events = Array.from({ length: n }, (_, seq) => Object.freeze({ type: 'turn/start', seq, time: seq, data: Object.freeze({ turn: seq }) }));
for (const keys of [4, 128]) {
  const ctx = new Context(), service = new PersistedSessionDataService(ctx);
  try {
    for (let k = 0; k < keys; k++) await service.register({ key: 'demo' + k, init: () => 0,
      apply: (state, e) => state + (e.type === 'turn/start' ? e.data.turn : 0) });
    for (let round = 0; round < 5; round++) {
      const data = await service.create(`offline-${keys}-${round}`);
      try {
        data.append(events);
        await tick();
        const report = await warmStates(service, data, { eventsPerSlice: 128, sliceBudgetMs: 8 }, () => true);
        assert.equal(report.prepared, keys);
        for (let k = 0; k < keys; k++) assert.equal(data.getState('demo' + k).value, n * (n - 1) / 2);
        console.log(JSON.stringify({ keys, round, n, ...report }));
      } finally { await data.close(); }
    }
  } finally { await ctx.fiber.dispose(); }
}
