import { z } from 'zod';
import { domainSpec } from './router-contracts.js';
import { SubagentRouter } from './router-core.js';

const envelopeSchema = z.object({
  type: z.literal('client-request'), rpcId: z.string().min(1), method: z.literal('subagent-router'),
  payload: z.object({ method: z.enum(['snapshot', 'save']), args: z.unknown() }).strict(),
}).strict();

// The domain identity is intentionally retained from the standalone router.
// No preset or profile file is written at startup or by model-setting saves.
export async function installRouter(ctx) {
  // Recover the handle leaked by the pre-0.6 unload path, only when no live
  // router service owns it. Never close a domain owned by another active router.
  const orphan = ctx.storageDomain.get?.(domainSpec.name);
  if (orphan && !ctx.get?.('subagentRouter')) await orphan.close();
  const domain = await ctx.storageDomain.open(domainSpec);
  const service = new SubagentRouter(ctx, domain);
  ctx.provide('subagentRouter', service);
  ctx.effect(() => async () => {
    service.close();
    await service.saves;
    await domain.close();
  });
  ctx.connection.fetch.register({
    path: '/api/subagent-router', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      let body;
      try { body = await request.json(); } catch { return new Response('Invalid JSON', { status: 400 }); }
      const parsed = envelopeSchema.safeParse(body);
      if (!parsed.success) return new Response('Invalid subagent settings request', { status: 400 });
      const { rpcId, payload } = parsed.data;
      let result;
      try {
        if (payload.method === 'snapshot') z.object({}).strict().parse(payload.args);
        else await service.save(payload.args);
        result = { ok: true, value: { settings: await service.snapshot(), ...await service.catalog() } };
      } catch (error) {
        result = { ok: false, error: { code: error.code ?? 'SUBAGENT_ROUTER_ERROR', message: error.message ?? String(error) } };
      }
      return Response.json({ type: 'server-response', rpcId, result }, { headers: { 'cache-control': 'no-store' } });
    },
  });
  return service;
}
