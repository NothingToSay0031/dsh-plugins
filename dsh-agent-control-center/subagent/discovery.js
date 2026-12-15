import { z } from 'zod';
import { routeKey, fail } from '../router-contracts.js';

const requestSchema = z.object({
  provider: z.string().min(1).optional(), model: z.string().min(1).optional(),
}).refine(input => input.model === undefined || input.provider !== undefined, 'model requires provider');

/** Read available candidates at the native provider/model query levels. */
export async function discoverCandidates(nativeExecute, raw, exec, router, policyHandle, parentOptions, llm) {
  const settings = router.settings();
  if (settings.default === null || !exec.agent) return nativeExecute(raw, exec);
  const args = requestSchema.parse(raw);
  const policy = policyHandle.stateOf(exec.agent.session);
  const parent = parentOptions(exec.agent);
  const allowed = policy ?? [{ provider: parent.provider, model: parent.model }];
  const keys = new Set(allowed.map(routeKey));
  if (args.provider !== undefined && !allowed.some(route => route.provider === args.provider)) {
    fail('MODEL_NOT_ALLOWED', `Provider "${args.provider}" is not authorized for this Session.`);
  }
  if (args.model !== undefined && !keys.has(routeKey(args))) {
    fail('MODEL_NOT_ALLOWED', `Model "${args.provider}/${args.model}" is not authorized for this Session.`);
  }
  const { models } = await router.models(args, exec.signal);
  const visible = models.filter(row => keys.has(routeKey(row)));
  router.assertCurrent(settings.revision);
  if (args.provider === undefined) {
    const providers = llm?.listProviders() ?? [];
    const available = providers.filter(provider => visible.some(row => row.provider === provider.id));
    return available.length ? available.map(provider => `${provider.id} — ${provider.name}`).join('\n') : '(no LLM providers)';
  }
  if (args.model !== undefined && !visible.length) fail('MODEL_UNAVAILABLE', `Model "${args.provider}/${args.model}" is unavailable for this Session.`);
  if (!visible.length) return '(no available subagent models)';
  return visible.map(row => {
    const line = `${row.provider}/${row.model} — ${row.name}\nCandidate: ${row.capability}${row.default ? ' (saved default)' : ''}`;
    const efforts = row.efforts.map(effort => `${effort}${effort === row.reasoningEffort ? ' (default)' : ''}`).join(', ') || '(model default)';
    return `${line}\nReasoning efforts: ${efforts}`;
  }).join('\n');
}
