/**
 * Decide whether one `llm.stream()` call needs the conversation's routed
 * reasoning effort or a re-route to the conversation's current model, and
 * install the wrapper that supplies either.
 *
 * Background: `@deepseek-ai/dsh-compaction-basic` replays the conversation plus
 * a trailing directive so the summarizer call is a byte prefix of the routed
 * request. It forwards provider, model, messages, tools, toolHistory and
 * maxTokens, but drops `reasoningEffort`. The provider keys its prompt cache by
 * that parameter, so the summarizer lands in a different cache namespace and can
 * only reuse the static head (measured: 5% hit rate across 109 real calls, with
 * matches of exactly the system+tools block). Supplying the routed effort makes
 * the call a true prefix again (measured: 98% hit rate).
 *
 * The second gap: the summarizer keeps the model that last answered, so a model
 * picked in the UI (a durable `model/selection` the routing never consults) only
 * reaches compaction after it has answered a request. Re-routing the summary call
 * to the Session's current selection closes that window; the guards below keep it
 * from asking a model for more than it can take.
 *
 * @module @local/dsh-compaction-envelope/envelope
 */

/** Global marker so a hot reload recognizes its own wrapper. */
export const WRAPPED = Symbol.for('@local/dsh-compaction-envelope.wrapper');

/** The wrapper's own disposer, so a later load can take it down instead of stacking. */
export const CLEANUP = Symbol.for('@local/dsh-compaction-envelope.cleanup');

/**
 * Decide whether to add the routed reasoning effort to one call.
 *
 * @param options - the options object handed to `llm.stream()`.
 * @param route - the conversation's routed envelope, when known.
 * @param config - `{ requireSameRoute }`; defaults to requiring the same route.
 * @returns an object with `inject`, the optional `effort`, and a `reason`.
 */
export function decide(options, route, config = {}) {
  const requireSameRoute = config.requireSameRoute !== false;
  if (options === null || typeof options !== 'object') return { inject: false, reason: 'no-options' };
  if (options.purpose !== 'compaction') return { inject: false, reason: 'other-purpose' };
  if (options.reasoningEffort !== undefined) return { inject: false, reason: 'already-set' };
  if (route === null || typeof route !== 'object') return { inject: false, reason: 'no-route' };
  const effort = route.reasoningEffort;
  if (typeof effort !== 'string' || effort.length === 0) return { inject: false, reason: 'no-routed-effort' };
  if (requireSameRoute) {
    if (options.provider !== route.provider || options.model !== route.model) {
      return { inject: false, reason: 'route-mismatch' };
    }
  }
  return { inject: true, effort, reason: 'injected' };
}

/**
 * Decide whether one compaction call should run on the Session's current
 * selection instead of the route it was priced for.
 *
 * `dsh-compaction-basic` resolves the summarizer as the model that last answered,
 * then the latest request header, then the Agent options. A model picked in the UI
 * is a durable `model/selection` the routing never consults, so the summary keeps
 * running on the previous model until a later request replaces that route.
 *
 * @param options - the options object handed to `llm.stream()`.
 * @param selection - the Session's current selection, when known.
 * @param config - `{ followSelection }`; `false` disables the re-route.
 * @returns `{ reroute, reason, selection? }` for the caller to act on.
 */
export function decideReroute(options, selection, config = {}) {
  if (config.followSelection === false) return { reroute: false, reason: 'follow-disabled' };
  if (options === null || typeof options !== 'object') return { reroute: false, reason: 'no-options' };
  if (options.purpose !== 'compaction') return { reroute: false, reason: 'other-purpose' };
  if (selection === null || typeof selection !== 'object') return { reroute: false, reason: 'no-selection' };
  const provider = typeof selection.provider === 'string' ? selection.provider : '';
  const model = typeof selection.model === 'string' ? selection.model : '';
  if (provider.length === 0 || model.length === 0) return { reroute: false, reason: 'no-selection' };
  if (options.provider === provider && options.model === model) {
    return { reroute: false, reason: 'already-current', selection: withEffort(selection, provider, model) };
  }
  return { reroute: true, reason: 'selection-differs', selection: withEffort(selection, provider, model) };
}

/** A normalized selection: provider and model, plus an effort only when one was named. */
function withEffort(selection, provider, model) {
  return {
    provider,
    model,
    ...(typeof selection.reasoningEffort === 'string' && selection.reasoningEffort.length > 0
      ? { reasoningEffort: selection.reasoningEffort }
      : {}),
  };
}

/**
 * Pick the reasoning effort to send to a model the call was not routed to.
 *
 * The selection's own effort wins when the model accepts it; otherwise the routed
 * effort is kept if the new model accepts that; otherwise none is sent and the
 * adapter default applies. Never sends a level the model does not advertise,
 * because the LLM service rejects an unsupported explicit effort before dispatch.
 *
 * @param selection - the current selection, possibly carrying `reasoningEffort`.
 * @param route - the routed envelope the call was priced for.
 * @param efforts - the ids the target model accepts; an empty list means none.
 * @returns the effort id, or `undefined` for the adapter default.
 */
export function pickEffort(selection, route, efforts) {
  const ids = Array.isArray(efforts) ? efforts : [];
  const accepts = (effort) => typeof effort === 'string' && effort.length > 0 && ids.includes(effort);
  if (accepts(selection?.reasoningEffort)) return selection.reasoningEffort;
  if (accepts(route?.reasoningEffort)) return route.reasoningEffort;
  return undefined;
}

/**
 * Cap an explicit output limit by the target model's own default.
 *
 * The compaction policy carries one number for the routed model; a Session that
 * switched to a model with a smaller output cap would otherwise ask for more than
 * it can produce. A non-positive or absent value is left alone.
 *
 * @param value - the call's `maxTokens`, when it has one.
 * @param cap - the target model's `defaultMaxTokens`, when it declares one.
 * @returns the value to send, or `undefined` when there is none.
 */
export function clampMaxTokens(value, cap) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return undefined;
  if (typeof cap !== 'number' || !Number.isSafeInteger(cap) || cap <= 0) return value;
  return Math.min(value, cap);
}

/**
 * Install the wrapper on a live LLM service.
 *
 * The wrapper is transparent: it only rewrites the options object of a
 * compaction call, and it never throws into the caller. Anything unexpected
 * degrades to passing the original call through.
 *
 * @param llm - the LLM service exposing `stream(options)`.
 * @param resolveRoute - `(sessionId) => ({ provider, model, reasoningEffort }) | undefined`.
 * @param options - `{ config, logger, now, follow }` for policy, logging, timestamps
 *   and the optional current-selection source.
 * @returns `{ status, detail?, stats, dispose }`.
 */
export function installEnvelope(llm, resolveRoute, options = {}) {
  const { config = {}, logger = undefined, now = () => Date.now(), follow = undefined } = options;
  const stats = {
    calls: 0,
    compactionCalls: 0,
    injected: 0,
    rerouted: 0,
    skipped: Object.create(null),
    lastInjection: undefined,
    lastReroute: undefined,
  };
  const count = (reason) => {
    stats.skipped[reason] = (stats.skipped[reason] ?? 0) + 1;
  };

  if (llm === null || typeof llm !== 'object' || typeof llm.stream !== 'function') {
    return { status: 'no-stream', detail: 'llm.stream is not a function', stats, dispose() {} };
  }
  // A reload re-applies this plugin while the previous instance may still own the call path. Take
  // that wrapper down instead of refusing: refusing kept the code from the *earlier* load installed
  // for the rest of the process, so every reload of this file was a silent no-op.
  if (llm.stream[WRAPPED] === true) {
    const cleanup = llm.stream[CLEANUP];
    if (typeof cleanup === 'function') {
      try {
        cleanup();
      } catch {
        // A disposer that throws leaves the marker for the check below to report.
      }
    }
    if (llm.stream[WRAPPED] === true) {
      if (typeof cleanup === 'function') {
        return {
          status: 'already',
          detail: `another instance installed the wrapper and it would not come down (${describeStream(llm)}; ${probeWrites(llm)})`,
          stats,
          dispose() {},
        };
      }
      // Installed by a build that predates the disposer marker: wrap it once rather than leave
      // stale code in the call path. The inner wrapper then finds the effort already set and only
      // forwards, so the compaction call is still rewritten exactly once.
      if (typeof logger?.info === 'function') {
        logger.info('compaction-envelope: replacing the wrapper installed by an earlier build');
      }
    }
  }

  const original = llm.stream;
  const originalWasOwn = Object.hasOwn(llm, 'stream');
  /**
   * Re-route one compaction call to the Session's current selection.
   *
   * The capability lookup decides whether the target can hold the conversation at
   * all; a model too small for the measured history keeps the routed summary rather
   * than failing the compaction. Diagnostics still wrap the call.
   */
  function reroutedStream(callOptions, selection, route) {
    const routedLabel = `${String(callOptions.provider)}/${String(callOptions.model)}`;
    const targetLabel = `${selection.provider}/${selection.model}`;
    return (async function* rerouted() {
      let outbound = callOptions;
      try {
        const capability = await follow.capability(selection.provider, selection.model);
        const pressure = pressureOf(callOptions, follow);
        const window = capability?.contextWindow;
        if (typeof window === 'number' && pressure !== undefined && pressure >= window) {
          count('window-too-small');
          logger?.warn?.(
            `compaction-envelope: kept the routed ${routedLabel} for this summary; ` +
            `${targetLabel} could not hold ${pressure} tokens (window ${window})`,
          );
        } else {
          // `dsh-compaction-basic` prices the summary from the *target's* own policy:
          // its `modelPolicies` row, else the global `maxTokens`. Following the
          // selection therefore means following that row too — keeping the routed
          // model's number would hand a switched-to model another model's budget.
          const policyCap = typeof follow.cap === 'function'
            ? follow.cap(selection.provider, selection.model)
            : undefined;
          const effort = pickEffort(selection, route, capability?.efforts);
          const maxTokens = clampMaxTokens(policyCap ?? callOptions.maxTokens, capability?.defaultMaxTokens);
          outbound = { ...callOptions, provider: selection.provider, model: selection.model };
          if (effort === undefined) delete outbound.reasoningEffort;
          else outbound.reasoningEffort = effort;
          if (maxTokens !== undefined) outbound.maxTokens = maxTokens;
          // `dsh-compaction-basic` records the summary envelope from the object it
          // passed in, so rewrite that object too: the durable `compaction/summary`
          // must name the model that actually answered. Only the route is rewritten;
          // the output cap stays in the copy handed to the stream.
          callOptions.provider = selection.provider;
          callOptions.model = selection.model;
          stats.rerouted += 1;
          stats.lastReroute = {
            at: now(),
            sessionId: typeof callOptions.sessionId === 'string' ? callOptions.sessionId : undefined,
            from: routedLabel,
            to: targetLabel,
            effort,
            maxTokens,
            policyCap,
          };
          logger?.info?.(
            `compaction-envelope: summarizing with ${targetLabel} (current session selection) ` +
            `instead of routed ${routedLabel}`,
          );
        }
      } catch (error) {
        // Never fail a summary because the re-route could not be prepared.
        count('reroute-error');
        logger?.warn?.(
          `compaction-envelope: kept the routed ${routedLabel} for this summary; ` +
          `selection ${targetLabel} could not be prepared: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const source = original.call(llm, outbound);
      if (config.diagnose === false) {
        yield* source;
        return;
      }
      yield* observe(source, createObservation(), (result) =>
        reportStream({ ...result, effort: outbound.reasoningEffort }, logger, stats),
      );
    })();
  }
  function stream(callOptions) {
    stats.calls += 1;
    try {
      const isCompaction = callOptions !== null && typeof callOptions === 'object' && callOptions.purpose === 'compaction';
      if (isCompaction) stats.compactionCalls += 1;
      const route = isCompaction ? routeOf(callOptions, resolveRoute) : undefined;
      const routing = decideReroute(callOptions, isCompaction ? selectionOf(callOptions, follow) : undefined, config);
      if (routing.reroute && follow !== undefined && typeof follow.capability === 'function') {
        return reroutedStream(callOptions, routing.selection, route);
      }
      const decision = decide(callOptions, route, config);
      let outbound = callOptions;
      if (decision.inject === true) {
        stats.injected += 1;
        outbound = { ...callOptions, reasoningEffort: decision.effort };
        stats.lastInjection = {
          at: now(),
          sessionId: typeof callOptions.sessionId === 'string' ? callOptions.sessionId : undefined,
          provider: callOptions.provider,
          model: callOptions.model,
          effort: decision.effort,
        };
        if (logger && typeof logger.info === 'function') {
          logger.info(
            `compaction-envelope: compaction call inherits reasoningEffort=${decision.effort} ` +
            `(${callOptions.provider}/${callOptions.model})`,
          );
        }
      } else {
        count(decision.reason);
        // A silent no-op here would look like the optimisation simply not working,
        // so name the one skip that means "the summarizer targets another route".
        if (decision.reason === 'route-mismatch' && logger && typeof logger.warn === 'function') {
          logger.warn(
            `compaction-envelope: left compaction call for ${callOptions.provider}/${callOptions.model} untouched; ` +
            `the session is routed to ${route?.provider}/${route?.model}`,
          );
        }
      }
      const source = original.call(this === undefined ? llm : this, outbound);
      if (!isCompaction || config.diagnose === false) return source;
      // Pass every chunk through unchanged; only count what arrived. `dsh-compaction-basic` throws
      // "summarization produced no text summary content" when no text block survives, and the caller
      // cannot tell a reasoning-heavy run that stopped from a stream that carried no text at all.
      const effort = outbound.reasoningEffort;
      return observe(source, createObservation(), (result) =>
        reportStream({ ...result, effort }, logger, stats),
      );
    } catch (error) {
      // Never fail a model call because of this wrapper.
      try {
        if (logger && typeof logger.warn === 'function') {
          logger.warn(`compaction-envelope: wrapper error: ${error instanceof Error ? error.message : String(error)}`);
        }
      } catch {}
      return original.call(this === undefined ? llm : this, callOptions);
    }
  }
  /** Whether the service currently exposes this exact function. */
  const isCurrent = (value) => {
    const own = Object.getOwnPropertyDescriptor(llm, 'stream');
    return own !== undefined && own.value === value ? true : llm.stream === value;
  };
  /**
   * Put `stream` in place of the service method, tolerating a service object that does not accept a
   * plain assignment (a proxy, or a getter-only accessor installed by another wrapper).
   *
   * A Cordis service proxy can answer the first read with the value from before the write, so the
   * own descriptor is the authoritative check; reading the property twice was how an install that
   * had actually landed was reported as `not-writable`.
   *
   * @param value - the function to install.
   * @returns true when the service now exposes `value`.
   */
  const setStream = (value) => {
    try {
      llm.stream = value;
    } catch {
      // Fall through to the descriptor write below.
    }
    if (isCurrent(value)) return true;
    try {
      Object.defineProperty(llm, 'stream', { value, configurable: true, writable: true, enumerable: false });
    } catch {
      return false;
    }
    return isCurrent(value);
  };
  function dispose() {
    if (!isCurrent(stream)) return;
    if (originalWasOwn) {
      setStream(original);
      return;
    }
    try {
      delete llm.stream;
    } catch {
      // Ignore.
    }
    if (isCurrent(stream)) setStream(original);
  }
  Object.defineProperty(stream, WRAPPED, { value: true, enumerable: false });
  Object.defineProperty(stream, CLEANUP, { value: dispose, enumerable: false });
  Object.defineProperty(stream, 'name', { value: 'stream', configurable: true });

  if (!setStream(stream)) {
    return {
      status: 'not-writable',
      detail: `the service does not accept the wrapper (${describeStream(llm)})`,
      stats,
      dispose() {},
    };
  }

  return { status: 'installed', stats, dispose };
}

/**
 * Try both ways of putting a property on a service and report which one the object accepts.
 *
 * @param service - the object the wrapper could not be installed on.
 * @returns `assign:ok` / `assign:no` / `assign:throws`, then the same for `defineProperty`.
 */
function probeWrites(service) {
  const key = Symbol.for('@local/dsh-compaction-envelope.probe');
  const attempt = (write) => {
    try {
      write();
      if (service[key] !== true) return 'no';
      delete service[key];
      return 'ok';
    } catch {
      return 'throws';
    }
  };
  const assign = attempt(() => {
    service[key] = true;
  });
  const define = attempt(() => {
    Object.defineProperty(service, key, { value: true, configurable: true, writable: true });
  });
  return `assign:${assign} define:${define}`;
}

/**
 * Describe how a service exposes `stream`, so a failed install names the actual obstacle.
 *
 * @param service - the object the wrapper could not be installed on.
 * @returns a short description of the property and the object.
 */
function describeStream(service) {
  const own = Object.getOwnPropertyDescriptor(service, 'stream');
  const shape = own === undefined
    ? 'no own property'
    : own.get === undefined && own.set === undefined
      ? `own data property${own.writable === false ? ', read-only' : ''}${own.configurable === false ? ', non-configurable' : ''}`
      : `own accessor${own.set === undefined ? ', getter only' : ''}`;
  const proto = Object.getPrototypeOf(service);
  const inherited = proto === null ? undefined : Object.getOwnPropertyDescriptor(proto, 'stream');
  const inheritedShape = inherited === undefined
    ? ''
    : `, inherited ${inherited.get === undefined ? 'data' : 'accessor'}${inherited.set === undefined ? (inherited.get === undefined ? '' : ' (getter only)') : ''}`;
  return `${shape}${inheritedShape}`;
}

/** Resolve a call's routed envelope, tolerating any failure. */
function routeOf(callOptions, resolveRoute) {  if (typeof resolveRoute !== 'function') return undefined;
  if (callOptions === null || typeof callOptions !== 'object') return undefined;
  const { sessionId } = callOptions;
  if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined;
  try {
    return resolveRoute(sessionId);
  } catch {
    return undefined;
  }
}

/** Resolve the Session's current selection, tolerating any failure. */
function selectionOf(callOptions, follow) {
  if (follow === null || follow === undefined || typeof follow.current !== 'function') return undefined;
  if (callOptions === null || typeof callOptions !== 'object') return undefined;
  const { sessionId } = callOptions;
  if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined;
  try {
    return follow.current(sessionId);
  } catch {
    return undefined;
  }
}

/** Measure the conversation a summary would replay, tolerating any failure. */
function pressureOf(callOptions, follow) {
  if (follow === null || follow === undefined || typeof follow.pressure !== 'function') return undefined;
  try {
    const value = follow.pressure(callOptions.sessionId);
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Count what one compaction stream actually delivered.
 *
 * `dsh-compaction-basic` throws `summarization produced no text summary content` when no text block
 * survives the stream, and from outside that error has two very different shapes: the model spent
 * its budget on reasoning and stopped before writing any text, or the stream ended for another
 * reason (`length`, `content-filter`, a provider quirk) with nothing to show. Counting chunks here
 * is what tells them apart without changing the call.
 *
 * @returns an accumulator with `push(chunk)` and `result()`.
 */
function createObservation() {
  const chunks = Object.create(null);
  let textChars = 0;
  let reasoningChars = 0;
  let toolArgumentChars = 0;
  let finish;
  let usage;
  return {
    push(chunk) {
      if (chunk === null || typeof chunk !== 'object') return;
      const type = typeof chunk.type === 'string' ? chunk.type : '?';
      chunks[type] = (chunks[type] ?? 0) + 1;
      if (type === 'text-delta') textChars += String(chunk.text ?? '').length;
      else if (type === 'reasoning-delta') reasoningChars += String(chunk.text ?? '').length;
      else if (type === 'tool-call-delta') toolArgumentChars += String(chunk.argumentsDelta ?? '').length;
      else if (type === 'finish') finish = finishKind(chunk.reason);
      else if (type === 'usage') usage = chunk.usage;
    },
    result() {
      return { textChars, reasoningChars, toolArgumentChars, finish, usage, chunks };
    },
  };
}

/**
 * The terminal finish reason as a word.
 *
 * The assembler's `finish` chunk carries `{kind}`, not a string (`{kind: 'stop'}` is also what a
 * stream that ended without any finish chunk looks like), so log the kind and keep the object.
 *
 * @param reason - the `finish` chunk's `reason` field.
 * @returns the kind when known, the raw string otherwise.
 */
function finishKind(reason) {
  if (reason === null || reason === undefined) return undefined;
  if (typeof reason === 'string') return reason;
  if (typeof reason === 'object' && typeof reason.kind === 'string') return reason.kind;
  return 'unknown';
}

/** The billed token count a provider reported, whichever field it used. */
function tokenCount(usage) {
  if (usage === null || typeof usage !== 'object') return undefined;
  for (const key of ['completionTokens', 'outputTokens', 'totalTokens']) {
    if (typeof usage[key] === 'number') return usage[key];
  }
  return undefined;
}

/** One line per compaction stream: the evidence the empty-summary failure needs. */
function reportStream(result, logger, stats) {
  stats.lastStream = result;
  const tokens = tokenCount(result.usage);
  const detail =
    `text=${result.textChars} reasoning=${result.reasoningChars} toolArgs=${result.toolArgumentChars}` +
    ` finish=${result.finish ?? 'none'}` +
    ` tokens=${tokens === undefined ? 'none' : String(tokens)}` +
    ` effort=${result.effort ?? 'none'}` +
    ` chunks=${Object.entries(result.chunks).map(([key, value]) => `${key}:${value}`).join(',')}`;
  if (result.textChars === 0) logger?.warn?.(`compaction-envelope: compaction stream produced no text (${detail})`);
  else logger?.info?.(`compaction-envelope: compaction stream (${detail})`);
}

/**
 * Pass a stream through while counting it.
 *
 * The consumer sees exactly the chunks the provider produced, in order; the tally is reported once,
 * in `finally`, so an early `break`, a thrown error and a normal end all report.
 */
async function* observe(source, observation, report) {
  try {
    for await (const chunk of source) {
      try {
        observation.push(chunk);
      } catch {
        // Diagnostics must never break the call it observes.
      }
      yield chunk;
    }
  } finally {
    try {
      report(observation.result());
    } catch {
      // Ignore.
    }
  }
}
