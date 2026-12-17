import { z } from 'zod';
import { Collaboration } from './core.js';
import { domainSpec, receiptProjection, toolSchemas, COLLAB_PROMPT, saveModelsSchema } from './contracts.js';

export const name = 'local-session-collab';
export const inject = ['agents', 'sessions', 'sessionController', 'sessionQuery', 'sessionProjections', 'workspaceRegistry', 'storageDomain', 'tools', 'systemPrompt', 'llm', 'agentPresets', 'connection', 'sessionTitle'];
const string = z.string().trim().min(1);
const isBlankString = value => typeof value === 'string' && value.trim() === '';
const optionalTopLevelFields = ['target_name', 'target_session_id', 'target_workspace', 'thread_id', 'text', 'request_id', 'digest'];
const optionalBatchFields = ['target_name', 'target_session_id', 'target_workspace', 'thread_id'];
const singleMessageFields = ['target_name', 'target_session_id', 'target_workspace', 'thread_id', 'text', 'request_id'];
/**
 * Accept the parameter shapes models actually emit without loosening validation:
 * empty optional strings mean "omitted", an empty batch falls back to a single send,
 * a non-empty batch wins over stray single-message fields, and an exact session id
 * wins over a peer name. The input is copied, never mutated.
 */
function normalizeCollabSend(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const input = { ...raw };
  for (const field of optionalTopLevelFields) if (isBlankString(input[field])) delete input[field];
  if (Array.isArray(input.batch)) {
    input.batch = input.batch.map(item => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
      const normalized = { ...item };
      for (const field of optionalBatchFields) if (isBlankString(normalized[field])) delete normalized[field];
      if (typeof normalized.target_name === 'string' && typeof normalized.target_session_id === 'string') delete normalized.target_name;
      return normalized;
    });
    if (input.batch.length === 0) delete input.batch;
  }
  if (Array.isArray(input.batch)) {
    for (const field of singleMessageFields) delete input[field];
  } else if (typeof input.target_name === 'string' && typeof input.target_session_id === 'string') {
    delete input.target_name;
  }
  return input;
}
export const inputs = {
  // `include_blank` is accepted but no longer advertised: blank Sessions never list, and an exact id still addresses them.
  collab_discover: z.object({ query: z.string().max(200).optional(), name: string.max(100).optional(), session_id: string.max(200).optional(), workspace: string.max(1000).optional(), offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(), limit: z.number().int().min(1).max(100).optional(), include_workspaces: z.boolean().optional(), include_blank: z.boolean().optional() }).strict(),
  collab_send: z.preprocess(normalizeCollabSend, z.object({ target_name: string.max(100).optional(), target_session_id: string.max(200).optional(), target_workspace: string.max(1000).optional(), thread_id: string.max(200).optional(), text: string.max(16000).optional(), request_id: string.max(160).optional(), digest: string.max(2000).optional(), batch: z.array(z.object({ target_name: string.max(100).optional(), target_session_id: string.max(200).optional(), target_workspace: string.max(1000).optional(), thread_id: string.max(200).optional(), text: string.max(16000), request_id: string.max(160) }).strict()).min(1).max(20).optional() }).strict()
    .superRefine((value, ctx) => {
      if (value.batch !== undefined) {
        if (value.text !== undefined || value.request_id !== undefined || value.target_name !== undefined || value.target_session_id !== undefined || value.target_workspace !== undefined || value.thread_id !== undefined) ctx.addIssue({ code: 'custom', path: ['batch'], message: 'batch cannot be combined with single-message fields' });
        for (const [index, item] of (value.batch ?? []).entries()) if ((item.target_name === undefined) === (item.target_session_id === undefined)) ctx.addIssue({ code: 'custom', path: ['batch', index], message: 'Supply exactly one of target_name or target_session_id' });
        return;
      }
      if (value.text === undefined || value.request_id === undefined) ctx.addIssue({ code: 'custom', path: ['text'], message: 'text and request_id are required' });
      if ((value.target_name === undefined) === (value.target_session_id === undefined)) ctx.addIssue({ code: 'custom', path: ['target_name'], message: 'Supply exactly one of target_name or target_session_id' });
    })),

  collab_reply: z.object({ message_id: string.max(200), text: string.max(16000), request_id: string.max(160) }).strict(),
  collab_history: z.object({ before: string.max(200).optional(), cursor: string.max(200).optional(), after: string.max(200).optional(), limit: z.number().int().min(1).max(50).optional(), thread_id: string.max(200).optional(), peer_session_id: string.max(200).optional(), message_id: string.max(200).optional() }).strict(),
  // `include_efforts` is accepted but no longer advertised: allowed efforts are always listed.
  collab_models: z.object({ include_efforts: z.boolean().optional(), include_presets: z.boolean().optional() }).strict(),
  collab_create_session: z.object({ workspace_id: string.optional(), title: string.max(100), capability: z.number().int().min(1).optional(), model: string.max(300).optional(), reasoning_effort: string.max(100).optional(), request_id: string.max(160), prompt: string.max(16000).optional(), agent_preset: string.max(100).optional() }).strict()
    .refine(value => !(value.capability !== undefined && value.model !== undefined), 'Choose capability or model, not both'),
  collab_archive: z.object({ session_id: string.max(200).optional(), name: string.max(100).optional() }).strict()
    .refine(value => (value.session_id === undefined) !== (value.name === undefined), 'Supply exactly one of session_id or name'),
};
const methods = { collab_discover: 'discover', collab_send: 'send', collab_reply: 'reply', collab_history: 'history', collab_models: 'models', collab_create_session: 'createSession', collab_archive: 'archive' };
const wire = value => JSON.parse(JSON.stringify(value));
const toolNames = toolSchemas.map(schema => schema.name);

export async function apply(ctx) {
  const domain = await ctx.storageDomain.open(domainSpec);
  const service = new Collaboration(ctx, domain);
  ctx.effect(() => () => service.close());
  await service.initialize();
  const receiptProjectionHandle = await ctx.sessionProjections.register(receiptProjection);
  service.setReceiptProjectionHandle(receiptProjectionHandle);
  ctx.provide('sessionCollaboration', service);
  ctx.systemPrompt.section({
    name: 'local:session-collaboration', order: 71,
    text: context => !context.agent || service.ordinary(context.agent) ? COLLAB_PROMPT : '',
  });
  ctx.on('agent/disposed', ({ agent }) => { service.handles.delete(agent.id); });
  // Subagents are not collaborators: hide these definitions from their scope instead of leaving tools
  // they can only call to be refused. A restriction is scoped to one agent context and dies with it.
  ctx.on('agent/created', ({ agent }) => {
    try {
      if (!agent || service.ordinary(agent)) return;
      if (typeof agent.ctx?.tools?.restrict === 'function') agent.ctx.tools.restrict({ deny: toolNames });
    } catch { /* Older host without scoped tool restrictions; every call path still refuses subagents. */ }
  });

  for (const schema of toolSchemas) ctx.tools.register({
    ...schema,
    output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(raw, exec) {
      return wire(await service.run(() => service[methods[schema.name]](exec.agent, inputs[schema.name].parse(raw), exec.signal)));
    },
    isConcurrencySafe: () => ['collab_discover', 'collab_models', 'collab_history'].includes(schema.name),
  });

  // Desktop and Web share the same authenticated owner-only /api exact-Fetch carrier.
  // No UI endpoint can send, reply, create, or edit participation. Humans only order models.
  ctx.connection.fetch.register({
    path: '/api/session-collab', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      let envelope;
      try { envelope = await request.json(); } catch { return new Response('Invalid JSON', { status: 400 }); }
      const parsed = z.object({
        type: z.literal('client-request'), rpcId: string, method: z.literal('session-collab'),
        payload: z.object({ method: string, args: z.unknown() }).strict(),
      }).strict().safeParse(envelope);
      if (!parsed.success) return new Response('Invalid collaboration request', { status: 400 });
      const { method, args } = parsed.data.payload;
      const response = result => Response.json({ type: 'server-response', rpcId: parsed.data.rpcId, result });
      try {
        const value = await service.run(async () => {
          if (method === 'snapshot') { z.object({}).strict().parse(args); return service.snapshot(); }
          if (method === 'models') { await service.saveModels(saveModelsSchema.parse(args)); return service.snapshot(); }
          if (method === 'archive-blank') { z.object({}).strict().parse(args); return service.archiveBlank(); }
          throw new Error(`Unknown collaboration endpoint: ${method}`);
        });
        return response({ ok: true, value: wire(value) });
      } catch (error) {
        return response({ ok: false, error: { code: error.code ?? 'COLLAB_ERROR', message: error.message ?? String(error), details: {} } });
      }
    },
  });
}
