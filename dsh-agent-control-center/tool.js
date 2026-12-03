import { z } from 'zod';
import { delegationSchema, discoverySchema, objectSchema, fail } from './router-contracts.js';

export const name = 'local-agent-control-center-tool';
export const inject = ['tools', 'subagents', 'agentControlCenterRouter'];
const text = z.string().min(1);
export const toolConfigSchema = z.object({
  provider: text, toolName: text.default('subagent'), modelSelection: z.boolean().default(false), modelDiscovery: z.boolean().default(false),
  agentOptions: z.object({ provider: text.optional(), model: text.optional(), reasoningEffort: text.optional(), maxTokens: z.number().int().positive().optional() }).strict().optional(),
  agentPreset: text.optional(), allowedAgentPresets: z.array(text).min(1).optional(),
  maxDepth: z.union([z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), z.literal('provider-managed')]).optional(),
}).strict();
const jsonOutput = { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };

export function apply(ctx, rawConfig) {
  const config = toolConfigSchema.parse(rawConfig);
  const choices = config.allowedAgentPresets;
  if (choices && (new Set(choices).size !== choices.length || (config.agentPreset && !choices.includes(config.agentPreset)))) fail('INVALID_PRESET_CHOICES', 'Preset choices must be unique and contain the configured default preset.');
  const router = () => ctx.agentControlCenterRouter;
  let mounted;
  function mount(provider) {
    if (!provider.capabilities.agentOptions) fail('UNSUPPORTED_PROVIDER', `Subagent provider ${config.provider} does not support model selection.`);
    if (ctx.subagents.resolveMaxDepth(config.maxDepth) !== undefined && !provider.capabilities.depthLimit) fail('UNSUPPORTED_PROVIDER', 'The selected provider cannot enforce the configured delegation depth.');
    if ((config.agentPreset || choices) && (!provider.capabilities.agentPreset || provider.inheritsParentContext)) fail('UNSUPPORTED_PRESET', 'This subagent provider cannot select an independent preset.');
    const definition = {
      name: config.toolName,
      description: (provider.inheritsParentContext
        ? 'Delegate a task to a subagent inheriting completed turns of this conversation, not the current in-flight turn.'
        : 'Delegate a self-contained task to a subagent with its own context; supply everything it needs in the prompt.')
        + ' Returns its name immediately; completion arrives automatically. Use send_message for follow-up.'
        + (config.modelSelection ? ' Omit model selection to use the current default, or use list_subagent_models to choose by capability or model.' : ''),
      parameters: objectSchema({
        description: { type: 'string', description: 'Short (3-5 word) task description for display, in the user’s language.' },
        prompt: { type: 'string', description: provider.inheritsParentContext ? 'The task. It already sees completed conversation turns; state only what is new.' : 'The complete, self-contained task. Include everything it needs; it does not share this conversation.' },
        name: { type: 'string', pattern: '^(?!lead$)[a-z][a-z0-9-]{0,31}$', description: 'Optional unique child name.' },
        cwd: { type: 'string', description: 'Initial child working directory. Relative paths use your current directory; omitted inherits it.' },
        ...(choices ? { agent_preset: { type: 'string', enum: choices, description: 'Allowed child preset; omit to use the configured default or inherit the parent.' } } : {}),
        ...(config.modelSelection ? {
          capability: { type: 'integer', minimum: 1, description: 'Capability 1..N from list_subagent_models, lowest to highest; do not combine with provider/model.' },
          provider: { type: 'string', description: 'Enabled provider id; requires model.' },
          model: { type: 'string', description: 'Enabled model id; requires provider.' },
          reasoning_effort: { type: 'string', description: 'Optional effort from list_subagent_models; omit for the candidate default.' },
        } : {}),
      }, ['description', 'prompt']),
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', const: 'activation' }, name: { type: 'string' } }, required: ['kind', 'name'] },
        render: (_args, value) => [{ type: 'text', text: `started subagent ${value.name}` }],
        presentationMeta: (_args, value) => ({ kind: value.kind, name: value.name }),
      },
      isConcurrencySafe: () => true,
      async execute(raw, exec) {
        const input = delegationSchema.parse(raw);
        if (!exec.agent) fail('NO_PARENT', 'Subagent creation requires a calling agent.');
        if (!config.modelSelection && [input.capability, input.provider, input.model, input.reasoning_effort].some(value => value !== undefined)) fail('MODEL_SELECTION_DISABLED', 'Explicit model selection is disabled for this tool instance.');
        if (input.agent_preset !== undefined && !choices?.includes(input.agent_preset)) fail('PRESET_NOT_ALLOWED', 'This tool does not allow that child preset.');
        const service = router();
        // Schema exposure controls AI overrides, not the user's live default.
        // Fork keeps its native fields while still reading saved settings here.
        const selected = await service.choose(input, exec.signal);
        if (ctx.subagents.getProvider(config.provider) !== provider) fail('PROVIDER_CHANGED', 'The subagent provider changed during validation; retry.');
        exec.signal.throwIfAborted();
        service.assertCurrent(selected.revision);
        const agentPreset = input.agent_preset ?? config.agentPreset;
        const maxDepth = ctx.subagents.resolveMaxDepth(config.maxDepth);
        const agentOptions = {
          ...(config.agentOptions?.maxTokens === undefined ? {} : { maxTokens: config.agentOptions.maxTokens }),
          ...selected.agentOptions,
        };
        const started = await ctx.subagents.startActivation({
          provider: config.provider, label: input.description, parent: exec.agent,
          prompt: [{ type: 'text', text: input.prompt }], signal: exec.signal, delivery: 'parent',
          ...(agentOptions === undefined ? {} : { agentOptions }),
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
          ...(agentPreset === undefined ? {} : { agentPreset }),
          ...(maxDepth === undefined ? {} : { maxDepth }),
        });
        return { kind: 'activation', name: started.name };
      },
    };
    const dispose = ctx.tools.register(definition);
    mounted = { definition, dispose };
  }
  ctx.on('subagent/provider-added', provider => { if (provider.name === config.provider && !mounted) mount(provider); });
  ctx.on('subagent/provider-removed', providerName => {
    if (providerName === config.provider && mounted) { mounted.dispose(); mounted = undefined; }
  });
  const provider = ctx.subagents.getProvider(config.provider);
  if (provider) mount(provider);
  if (config.modelDiscovery) ctx.tools.register({
    name: 'list_subagent_models', description: 'List candidate models with capability, default flag, default effort and allowed efforts.',
    parameters: objectSchema({ provider: { type: 'string', description: 'Optional provider filter.' }, model: { type: 'string', description: 'Optional exact model; requires provider.' } }),
    output: jsonOutput, isConcurrencySafe: () => true,
    execute: (raw, exec) => router().models(discoverySchema.parse(raw), exec.signal),
  });
}
