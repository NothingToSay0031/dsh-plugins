import { saveSchema, modelDiscoveryResultSchema, routeKey, fail } from './router-contracts.js';

const MAX_PROVIDER_ERROR_LENGTH = 500;
const providerError = error => String(error).slice(0, MAX_PROVIDER_ERROR_LENGTH);
const displayName = (name, fallback) => typeof name === 'string' && name.trim() ? name.slice(0, 300) : fallback;

export class AgentControlCenterRouter {
  constructor(ctx, domain) {
    this.ctx = ctx;
    this.domain = domain;
    this.saves = Promise.resolve();
    this.stopped = false;
  }
  close() { this.stopped = true; }
  settings() {
    const stored = structuredClone(this.domain.global.get());
    if (stored.version !== 1) return stored;
    const tiers = new Map();
    for (const selection of stored.tiers) {
      const key = routeKey(selection), existing = tiers.get(key);
      if (!existing) tiers.set(key, { ...selection, allowedEfforts: selection.reasoningEffort === undefined ? [] : [selection.reasoningEffort] });
      else if (selection.reasoningEffort !== undefined && !existing.allowedEfforts.includes(selection.reasoningEffort)) existing.allowedEfforts.push(selection.reasoningEffort);
    }
    if (stored.default !== null) {
      const key = routeKey(stored.default);
      if (!tiers.has(key)) tiers.set(key, { ...stored.default, allowedEfforts: [] });
      const tier = tiers.get(key);
      if (stored.default.reasoningEffort !== undefined) {
        tier.reasoningEffort = stored.default.reasoningEffort;
        if (!tier.allowedEfforts.includes(tier.reasoningEffort)) tier.allowedEfforts.push(tier.reasoningEffort);
      }
    }
    return { version: 2, revision: stored.revision, default: stored.default === null ? null : { provider: stored.default.provider, model: stored.default.model }, tiers: [...tiers.values()] };
  }
  async snapshot(signal) {
    const legacy = this.domain.global.get().version === 1;
    const settings = this.settings();
    if (legacy) {
      // Only old records may omit a default effort. Do not infer missing controls in new save input.
      for (const tier of settings.tiers) {
        if (tier.reasoningEffort !== undefined) continue;
        signal?.throwIfAborted();
        const info = await this.ctx.llm.resolveModelInfo(tier.provider, tier.model, signal);
        const efforts = info.reasoning?.efforts ?? [];
        if (efforts.length) {
          tier.reasoningEffort = info.reasoning.defaultEffort ?? efforts.at(-1).id;
          if (!tier.allowedEfforts.includes(tier.reasoningEffort)) tier.allowedEfforts.push(tier.reasoningEffort);
        }
      }
      this.assertCurrent(settings.revision);
    }
    return settings;
  }
  assertRunning() { if (this.stopped) fail('STOPPED', 'Subagent routing is being unloaded. Retry after it is enabled.'); }
  assertCurrent(revision) {
    this.assertRunning();
    if (this.settings().revision !== revision) fail('SETTINGS_CHANGED', 'Subagent settings changed during model validation. Read list_subagent_models and retry.');
  }
  async catalog() {
    const models = [], failures = [];
    for (const provider of this.ctx.llm.listProviders()) {
      try {
        for (const model of await this.ctx.llm.listModels(provider.id)) {
          try {
            const info = await this.ctx.llm.resolveModelInfo(provider.id, model.id);
            models.push({ provider: provider.id, providerName: provider.name || provider.id, model: model.id, name: info.name || model.name || model.id, available: true, efforts: (info.reasoning?.efforts ?? []).map(({ id, name }) => ({ id, ...(name ? { name } : {}) })) });
          } catch (error) {
            models.push({ provider: provider.id, providerName: provider.name || provider.id, model: model.id, name: model.name || model.id, available: false, efforts: [] });
            failures.push({ provider: `${provider.id}/${model.id}`, error: providerError(error) });
          }
        }
      } catch (error) { failures.push({ provider: provider.id, error: providerError(error) }); }
    }
    return { models: [...new Map(models.map(row => [routeKey(row), row])).values()], failures };
  }
  async resolve(selection, signal) {
    this.assertRunning();
    signal?.throwIfAborted();
    if (!this.ctx.llm.listProviders().some(provider => provider.id === selection.provider)) fail('MODEL_UNAVAILABLE', `Provider "${selection.provider}" is unavailable.`);
    const info = await this.ctx.llm.resolveModelInfo(selection.provider, selection.model, signal);
    if (selection.reasoningEffort !== undefined && !(info.reasoning?.efforts ?? []).some(effort => effort.id === selection.reasoningEffort)) {
      fail('EFFORT_UNAVAILABLE', `"${selection.reasoningEffort}" is not supported by ${selection.provider}/${selection.model}.`);
    }
    const resolved = await this.ctx.llm.resolveCallConfig(selection, signal);
    if (resolved.provider !== selection.provider || resolved.model !== selection.model) fail('MODEL_CHANGED', 'The provider resolved a different model; select its exact model id in settings.');
    signal?.throwIfAborted();
    return { provider: resolved.provider, model: resolved.model, reasoningEffort: resolved.reasoningEffort };
  }
  async validate(raw) {
    const input = saveSchema.parse(raw);
    this.assertRunning();
    if (this.settings().revision !== input.revision) fail('REVISION_CONFLICT', 'Settings were changed elsewhere. Reload before saving; your draft has not been saved.');
    if (input.revision === Number.MAX_SAFE_INTEGER) fail('REVISION_EXHAUSTED', 'Settings revision cannot be incremented safely.');
    for (const tier of input.tiers) {
      const info = await this.ctx.llm.resolveModelInfo(tier.provider, tier.model);
      const supported = (info.reasoning?.efforts ?? []).map(effort => effort.id);
      if (supported.length && !tier.allowedEfforts.length) fail('EFFORT_REQUIRED', `Choose allowed efforts and a default effort for ${tier.provider}/${tier.model}.`);
      for (const effort of tier.allowedEfforts) {
        if (!supported.includes(effort)) fail('EFFORT_UNAVAILABLE', `"${effort}" is not supported by ${tier.provider}/${tier.model}.`);
      }
      const selection = { provider: tier.provider, model: tier.model, ...(tier.reasoningEffort === undefined ? {} : { reasoningEffort: tier.reasoningEffort }) };
      const resolved = await this.resolve(selection);
      if (resolved.reasoningEffort !== selection.reasoningEffort) fail('EFFORT_CHANGED', 'The provider resolved a different effort; reload model capabilities and retry.');
    }
    this.assertRunning();
    return input;
  }
  async save(raw) {
    const parsed = saveSchema.parse(raw);
    const operation = this.saves.then(async () => {
      this.assertRunning();
      if (this.settings().revision !== parsed.revision) fail('REVISION_CONFLICT', 'Settings were changed elsewhere. Reload before saving; your draft has not been saved.');
      const input = await this.validate(parsed);
      this.assertRunning();
      if (this.settings().revision !== input.revision) fail('REVISION_CONFLICT', 'Settings changed during validation. Reload before saving.');
      const next = { version: 2, revision: input.revision + 1, default: input.default, tiers: input.tiers };
      await this.domain.global.set(next);
      return structuredClone(next);
    });
    this.saves = operation.catch(() => {});
    return operation;
  }
  async choose(input, signal) {
    const settings = await this.snapshot(signal);
    if (settings.default === null) fail('SETUP_REQUIRED', 'Save a default subagent candidate in Compaction and subagents settings.');
    let selection;
    if (input.capability !== undefined) {
      selection = settings.tiers[input.capability - 1];
      if (!selection) fail('CAPABILITY_UNAVAILABLE', `capability must be between 1 and ${settings.tiers.length}; omit it to use the default model.`);
    } else if (input.model !== undefined) {
      selection = settings.tiers.find(candidate => candidate.provider === input.provider && candidate.model === input.model);
      if (!selection) fail('MODEL_NOT_ALLOWED', 'Choose a configured candidate from list_subagent_models.');
    } else selection = settings.tiers.find(candidate => routeKey(candidate) === routeKey(settings.default));
    if (!selection) fail('MODEL_NOT_ALLOWED', 'The configured default route is not a candidate. Reload settings.');
    const effort = input.reasoning_effort ?? selection.reasoningEffort;
    if (effort !== undefined && !selection.allowedEfforts.includes(effort)) fail('EFFORT_NOT_ALLOWED', `"${effort}" is not allowed for ${selection.provider}/${selection.model}. Use list_subagent_models for allowed efforts.`);
    const selected = { provider: selection.provider, model: selection.model, ...(effort === undefined ? {} : { reasoningEffort: effort }) };
    const agentOptions = await this.resolve(selected, signal);
    if (agentOptions.reasoningEffort !== effort) fail('EFFORT_CHANGED', 'The provider resolved a different effort; reload settings before delegating.');
    this.assertCurrent(settings.revision);
    return { agentOptions, revision: settings.revision };
  }
  async models(input, signal) {
    const settings = await this.snapshot(signal);
    const selections = settings.tiers.map((selection, index) => ({
      ...selection, capability: index + 1,
      default: settings.default !== null && routeKey(selection) === routeKey(settings.default),
    }));
    const selected = selections.filter(selection => (input.provider === undefined || input.provider === selection.provider) && (input.model === undefined || input.model === selection.model));
    if (input.model !== undefined && !selected.length) fail('MODEL_NOT_ALLOWED', 'This model is not enabled in the current subagent settings.');
    const models = [];
    for (const selection of selected) {
      signal?.throwIfAborted();
      const { allowedEfforts, ...candidate } = selection;
      try {
        const info = await this.ctx.llm.resolveModelInfo(selection.provider, selection.model, signal);
        const supported = (info.reasoning?.efforts ?? []).map(effort => effort.id);
        models.push({ ...candidate, name: displayName(info.name, selection.model), efforts: allowedEfforts.filter(effort => supported.includes(effort)) });
      } catch (error) {
        signal?.throwIfAborted();
        // A saved candidate can outlive a provider/model installation. Keep
        // that state in the settings UI, but omit it from the model-facing
        // discovery result so the Agent sees only selectable candidates.
      }
    }
    return modelDiscoveryResultSchema.parse({ models });
  }
}
