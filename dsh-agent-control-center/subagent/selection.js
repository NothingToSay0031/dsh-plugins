import { z } from 'zod';
import { fail } from '../router-contracts.js';

// Candidate routing fields; task fields are validated by the native tool.
const routeRequest = z.object({
  capability: z.number().int().min(1).max(100).optional(),
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  reasoning_effort: z.string().min(1).optional(),
}).superRefine((input, ctx) => {
  if ((input.provider === undefined) !== (input.model === undefined)) ctx.addIssue({ code: 'custom', message: 'Supply provider and model together.' });
  if (input.capability !== undefined && input.provider !== undefined) ctx.addIssue({ code: 'custom', message: 'Choose capability or provider/model, not both.' });
});

export const capabilityParameter = {
  type: 'integer',
  description: 'Candidate number from list_subagent_models (1-based), instead of provider/model. Omit all selectors to use the saved default.',
};

/** Resolve a candidate into the native model arguments. */
export async function selectNativeArguments(raw, config, router, signal) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { args: raw };
  if (config.modelSelection !== true) {
    if (raw.capability !== undefined) fail('MODEL_SELECTION_DISABLED', 'child model selection is disabled for this tool instance');
    return { args: raw };
  }
  if (router.settings().default === null && raw.capability === undefined) return { args: raw };
  const request = routeRequest.parse(raw);
  const chosen = await router.choose(request, signal);
  const { capability: _capability, reasoning_effort: _effort, ...nativeArgs } = raw;
  return { revision: chosen.revision, args: {
    ...nativeArgs, provider: chosen.agentOptions.provider, model: chosen.agentOptions.model,
    ...(chosen.agentOptions.reasoningEffort === undefined ? {} : { reasoning_effort: chosen.agentOptions.reasoningEffort }),
  } };
}
