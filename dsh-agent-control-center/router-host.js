import { z } from 'zod';
import { domainSpec } from './router-contracts.js';
import { AgentControlCenterRouter } from './router-core.js';

const envelopeSchema = z.object({
  type: z.literal('client-request'), rpcId: z.string().min(1), method: z.literal('agent-control-center/routing'),
  payload: z.object({ method: z.enum(['snapshot', 'save']), args: z.unknown() }).strict(),
}).strict();

// Routing settings own their domain; startup and model saves never write presets.
export async function installRouter(ctx) {
  // Release an unowned handle before mounting; an active service retains ownership.
  const existing = ctx.storageDomain.get?.(domainSpec.name);
  if (existing && !ctx.get?.('agentControlCenterRouter')) await existing.close();
  const domain = await ctx.storageDomain.open(domainSpec);
  const service = new AgentControlCenterRouter(ctx, domain);
  ctx.provide('agentControlCenterRouter', service);
  ctx.effect(() => async () => {
    service.close();
    await service.saves;
    await domain.close();
  });
  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: '/api/agent-control-center/routing', methods: ['POST'], requestBody: 'buffered',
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
          result = { ok: false, error: { code: error.code ?? 'AGENT_CONTROL_CENTER_ROUTER_ERROR', message: error.message ?? String(error) } };
        }
        return Response.json({ type: 'server-response', rpcId, result }, { headers: { 'cache-control': 'no-store' } });
      },
    });
    return () => {
      try { void dispose?.(); } catch { /* the Host owns route teardown */ }
    };
  }, 'agent-control-center: routing route');
  return service;
}
