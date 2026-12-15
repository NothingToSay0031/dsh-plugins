import { z } from 'zod';

const requestSchema = z.object({ compaction: z.record(z.string(), z.unknown()), routing: z.unknown() }).strict();

// Validate both stores, serialize writes, and report each persisted result.
export function createCombinedSaver({ router, applyCompaction, snapshotRouting }) {
  let queue = Promise.resolve();
  function save(raw) {
    const operation = queue.then(async () => {
      let compaction;
      try {
        const input = requestSchema.parse(raw);
        const validated = await router.validate(input.routing);
        await applyCompaction(input.compaction, { validateOnly: true });
        router.assertCurrent(validated.revision);
        compaction = await applyCompaction(input.compaction);
        await router.save(validated);
        let routing;
        try { routing = await snapshotRouting(); }
        catch (error) {
          return { ok: false, error: { code: 'REFRESH_FAILED', message: `Both settings were saved, but reading the result failed: ${error.message ?? String(error)}` }, partial: { compactionSaved: true, routingSaved: true, compaction } };
        }
        return { ok: true, compaction, routing };
      } catch (error) {
        return {
          ok: false,
          error: { code: error.code ?? 'AGENT_CONTROL_SAVE_FAILED', message: error.message ?? String(error), ...(error.details ? { details: error.details } : {}) },
          ...(error.details?.rollback === 'failed' ? { partial: { compactionSaved: 'unknown', routingSaved: false, recoveryRequired: true, backupPath: error.details.backupPath } } : {}),
          ...(compaction ? { partial: { compactionSaved: true, routingSaved: false, compaction } } : {}),
        };
      }
    });
    queue = operation.catch(() => {});
    return operation;
  }
  return save;
}
