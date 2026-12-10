/**
 * Give compaction summarizer calls the conversation's routed reasoning effort, and
 * let them follow the model the Session currently selects.
 *
 * `@deepseek-ai/dsh-compaction-basic` replays the routed conversation plus a
 * trailing directive so the auxiliary summarization call is a byte prefix of the
 * last routed request. It forwards the provider, model, messages, tools,
 * toolHistory and maxTokens of that request but omits `reasoningEffort`. The
 * provider keys its prompt cache by that parameter, so a conversation routed at
 * effort "max" and a summarizer call with no effort land in different cache
 * namespaces: the replay matches only the static system+tools head and every
 * message is billed uncached.
 *
 * Its summary target is the model that last answered, then the latest request
 * header, then the Agent options. A model picked in the UI is a durable
 * `model/selection` that ordering never consults, so the summary keeps running on
 * the previous model until that model answers a request. This plugin wraps the LLM
 * service's `stream()` and, for calls carrying `purpose: "compaction"`, supplies
 * the routed effort and re-routes the call to the Session's current selection when
 * the two name different models — within what that model can actually take.
 *
 * @module @local/dsh-compaction-envelope
 */
import { installEnvelope } from './envelope.js';

export const name = 'compaction-envelope';
export const inject = ['llm', 'sessions'];

export function apply(ctx, config = {}) {
  const settings = config !== null && typeof config === 'object' ? config : {};
  if (settings.enabled === false) {
    ctx.logger?.info?.('compaction-envelope: disabled by configuration');
    return;
  }

  const routedEnvelope = (sessionId) => {
    const sessions = ctx.get('sessions');
    const session = sessions && typeof sessions.get === 'function' ? sessions.get(sessionId) : undefined;
    if (!session || typeof session.requestHeader !== 'function') return undefined;
    const header = session.requestHeader();
    const route = header && header.config;
    if (!route || typeof route !== 'object') return undefined;
    return {
      provider: route.provider,
      model: route.model,
      ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }),
    };
  };

  // An explicitly configured summary target is a deliberate choice, so the current
  // selection must not override it.
  let notedExplicitTarget = false;
  const explicitSummaryTarget = () => {
    const engine = ctx.get('compaction');
    const config = engine && engine.config;
    if (!config || typeof config !== 'object') return false;
    const provider = typeof config.summarizationProvider === 'string' ? config.summarizationProvider : '';
    const model = typeof config.summarizationModel === 'string' ? config.summarizationModel : '';
    if (provider.length === 0 || model.length === 0) return false;
    if (!notedExplicitTarget) {
      notedExplicitTarget = true;
      ctx.logger?.info?.(
        `compaction-envelope: compaction is configured to summarize with ${provider}/${model}; ` +
        'keeping that target instead of the session selection',
      );
    }
    return true;
  };

  // The model the Session's UI selection names right now. `agent.model.current()`
  // resolves the durable `model/selection` a pick wrote — including one no request
  // has used yet — ahead of the last used route, which is the gap the compaction
  // target leaves: a model chosen in the UI is not used for compaction until a
  // later request replaces the routed route.
  const currentSelection = (sessionId) => {
    if (explicitSummaryTarget()) return undefined;
    const agents = ctx.get('agents');
    const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined;
    const model = agent && agent.model;
    if (!model || typeof model.current !== 'function') return undefined;
    const selection = model.current();
    if (!selection || typeof selection !== 'object') return undefined;
    if (typeof selection.provider !== 'string' || typeof selection.model !== 'string') return undefined;
    return {
      provider: selection.provider,
      model: selection.model,
      ...(typeof selection.reasoningEffort === 'string' ? { reasoningEffort: selection.reasoningEffort } : {}),
    };
  };

  // What the target model can actually take: its window, its own output cap, and
  // the effort levels it advertises. The re-route never asks for more than these.
  const capabilityOf = async (provider, model) => {
    const llm = ctx.get('llm');
    const info = await llm.resolveModelInfo(provider, model);
    return {
      ...(info.context === undefined ? {} : { contextWindow: info.context.contextWindow }),
      ...(info.defaultMaxTokens === undefined ? {} : { defaultMaxTokens: info.defaultMaxTokens }),
      efforts: info.reasoning === undefined ? [] : info.reasoning.efforts.map(effort => effort.id),
    };
  };

  // The summary budget the compaction engine would price for that exact model: its
  // own `modelPolicies` row, else the global `maxTokens`. The engine computes this
  // for the routed target, so a switched-to model must have its row read here.
  const summaryCapOf = (provider, model) => {
    const engine = ctx.get('compaction');
    const config = engine && engine.config;
    if (!config || typeof config !== 'object') return undefined;
    const policies = Array.isArray(config.modelPolicies) ? config.modelPolicies : [];
    const policy = policies.find(row => row && row.provider === provider && row.model === model);
    const value = policy && typeof policy.maxTokens === 'number' ? policy.maxTokens : config.maxTokens;
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
  };

  // The pressure a summary would replay: the same fold compaction prices, so a
  // target whose window cannot hold the conversation keeps the routed summary.
  const pressureOf = (sessionId) => {
    const sessions = ctx.get('sessions');
    const session = sessions && typeof sessions.get === 'function' ? sessions.get(sessionId) : undefined;
    const meter = ctx.get('tokenMeter');
    if (!session || !meter || typeof meter.measure !== 'function') return undefined;
    return meter.measure(session).totalTokens;
  };

  ctx.effect(() => {
    const llm = ctx.get('llm');
    const followSelection = settings.followSelection !== false;
    const installed = installEnvelope(llm, routedEnvelope, {
      config: {
        requireSameRoute: settings.requireSameRoute !== false,
        diagnose: settings.diagnose !== false,
        followSelection,
      },
      logger: ctx.logger,
      follow: followSelection
        ? { current: currentSelection, capability: capabilityOf, pressure: pressureOf, cap: summaryCapOf }
        : undefined,
    });
    if (installed.status !== 'installed') {
      ctx.logger?.warn?.(`compaction-envelope: not installed (${installed.status}${installed.detail === undefined ? '' : `: ${installed.detail}`})`);
    } else {
      ctx.logger?.info?.(
        'compaction-envelope: installed; compaction calls inherit the routed reasoning effort'
        + (followSelection ? ' and follow the session\'s current model selection' : ''),
      );
    }
    // Expose the counters for diagnostics without a client bundle.
    try {
      if (llm !== null && typeof llm === 'object' && installed.status === 'installed') {
        Object.defineProperty(llm, Symbol.for('@local/dsh-compaction-envelope.stats'), {
          value: installed.stats,
          configurable: true,
        });
      }
    } catch {
      // Diagnostics only.
    }
    return () => {
      installed.dispose();
    };
  }, 'compaction-envelope: give compaction calls the routed effort and the current selection');
}
