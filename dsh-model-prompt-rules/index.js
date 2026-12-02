/**
 * dsh-model-prompt-rules — Host half.
 *
 * Registers one system-prompt section per configured rule, each placed at that
 * rule's own insertion point, so every Session and every Agent in this process — the
 * main Agent, in-process subagents, and collaborators — gets the text for its
 * resolved provider/model. A section whose text is empty is dropped before the
 * request is built, so a rule that does not match (or is switched off) contributes
 * nothing at all.
 *
 * The rules themselves are the entry's `config` (all fields volatile): the page
 * saves through the config editor, which updates this plugin's live references in
 * place, so a save applies from the next model step without a reload.
 */
import z from '@deepseek-ai/schemastery';
import {
  DEFAULT_POSITION, DEFAULT_SECTION_ORDER, FALLBACK_ANCHORS, MAX_SECTION_ORDER, MIN_SECTION_ORDER,
  MATCH_FIELDS, MATCH_KINDS, POSITIONS, RuleError, matches, normalizeIncoming, normalizeRuleForPreview,
  previewInjection, readRules, resolveTarget, sectionOrderFor,
} from './rules.js';

export const name = 'model-prompt-rules';
export const inject = ['systemPrompt'];

/** Entry id this bundle inserts; the durable config lives on this profile row. */
export const ENTRY_ID = 'model-prompt-rules';
/** Exact `/api` route the page calls; the transport owns browser authentication. */
export const ROUTE_PATH = '/api/model-prompt-rules';
/** Section names are prefixed with this, then the rule's sanitized id. */
export const SECTION_PREFIX = 'model-prompt-rules';

/**
 * Every field is volatile: editing one updates this plugin's live references in
 * place, so a page save never remounts the plugin or drops the request that
 * triggered it. Values are read with `.get()` because a volatile field resolves
 * to a stable reference rather than a plain value.
 */
export const Config = z.object({
  /** Master switch for the whole plugin. */
  enabled: z.boolean().default(true).volatile(),
  /** Rules in list order; list order decides the order of sections sharing a point. */
  rules: z.array(z.object({
    id: z.string().default(''),
    label: z.string().default(''),
    enabled: z.boolean().default(true),
    /** Named insertion point ({@link POSITIONS}) or `custom`. */
    position: z.string().default(DEFAULT_POSITION),
    /** Section order used when `position` is `custom`. */
    order: z.number().step(1).default(DEFAULT_SECTION_ORDER),
    field: z.union(MATCH_FIELDS).default('model'),
    match: z.union(MATCH_KINDS).default('prefix'),
    pattern: z.string().default(''),
    ignoreCase: z.boolean().default(true),
    text: z.string().default(''),
  })).default([]).volatile(),
});

/** One config field as a plain value, whether it arrived as a volatile reference or not. */
function fieldValue(field) {
  return field !== null && typeof field === 'object' && typeof field.get === 'function' ? field.get() : field;
}

/** @returns the current rules, tolerating a hand-edited profile row. */
function currentRules(config) {
  return readRules(fieldValue(config.rules));
}

/** @returns whether injection is on. */
function isEnabled(config) {
  return fieldValue(config.enabled) !== false;
}

/**
 * A section name that is stable for one rule id and unique across ids, since the
 * prompt registry keys sections by name and rejects a duplicate.
 * @param id - the rule id, which may carry characters a section name cannot.
 * @returns the registered section name.
 */
export function sectionName(id) {
  const slug = String(id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'rule';
  // Two ids that sanitize to the same slug must still get distinct sections.
  let hash = 5381;
  for (let index = 0; index < String(id).length; index += 1) hash = ((hash << 5) + hash + String(id).charCodeAt(index)) >>> 0;
  return `${SECTION_PREFIX}:${slug}-${hash.toString(36)}`;
}

/** Page-facing bounds, sent with every snapshot so the form validates with the Host's limits. */
const BOUNDS = {
  minOrder: MIN_SECTION_ORDER,
  maxOrder: MAX_SECTION_ORDER,
  fields: MATCH_FIELDS,
  kinds: MATCH_KINDS,
};

function jsonResponse(value, status = 200) {
  return Response.json(value, { status, headers: { 'cache-control': 'no-store' } });
}

function errorResponse(error, status) {
  if (error instanceof RuleError) {
    return jsonResponse({ ok: false, error: { code: error.code, message: error.message } }, 400);
  }
  return jsonResponse({
    ok: false,
    error: { code: 'model-prompt-rules/internal', message: error instanceof Error ? error.message : String(error) },
  }, status ?? 500);
}

/**
 * @param ctx - Host plugin context.
 * @param config - the profile row's `config`, validated against {@link Config}.
 */
export function apply(ctx, config) {
  /**
   * Resolve a first-party section name to its order number. The service owns the
   * allocation; the constants only cover a name this release no longer publishes.
   */
  const anchors = new Map();
  function anchorOrder(anchor) {
    if (!anchors.has(anchor)) {
      let value;
      try {
        value = ctx.systemPrompt.getSectionOrder(anchor);
      } catch {
        value = undefined;
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) value = FALLBACK_ANCHORS[anchor];
      anchors.set(anchor, value);
    }
    return anchors.get(anchor);
  }

  /** Rules as last read from the config; a section reads its own rule per assembly. */
  let live = new Map();

  /** Text for one rule, evaluated against the route of the assembly in progress. */
  function textFor(id) {
    return (context) => {
      if (!isEnabled(config)) return '';
      const rule = live.get(id);
      // The shared matcher is the one the page's probe uses, so the two cannot drift.
      if (rule === undefined || !matches(rule, resolveTarget(context))) return '';
      return rule.text.trim();
    };
  }

  /** Sections currently registered, by rule id. */
  const mounted = new Map();

  /**
   * Bring the registered sections in line with the config: one section per rule,
   * re-registered when its order or name changed (section order is fixed at
   * registration), disposed when the rule is gone.
   */
  function reconcile() {
    live = new Map(currentRules(config).map(rule => [rule.id, rule]));
    const wanted = new Set();
    for (const [index, rule] of [...live.values()].entries()) {
      // An empty id cannot be keyed or named; the save path always mints one.
      if (rule.id === '') continue;
      const entry = {
        name: sectionName(rule.id),
        order: sectionOrderFor(rule, index, anchorOrder),
      };
      wanted.add(rule.id);
      const current = mounted.get(rule.id);
      if (current !== undefined && current.name === entry.name && current.order === entry.order) continue;
      if (current !== undefined) current.dispose();
      const dispose = ctx.systemPrompt.section({
        name: entry.name,
        order: entry.order,
        text: textFor(rule.id),
        // Rule text is the user's prose, not a template: with interpolation on, a
        // stray `{{name}}` that is not a registered prompt variable fails assembly
        // and takes the model call with it.
        interpolate: false,
      });
      mounted.set(rule.id, { ...entry, dispose });
    }
    for (const [id, current] of mounted) {
      if (wanted.has(id)) continue;
      current.dispose();
      mounted.delete(id);
    }
  }

  reconcile();
  ctx.on('loader/volatile-update', () => reconcile());

  /** Loader entry whose config the page writes. */
  function configEntry() {
    const editor = ctx.get('configEditor');
    if (editor === undefined) throw new RuleError('model-prompt-rules/editor', '当前 profile 没有配置编辑器，无法保存到 cordis.patch.yml');
    // Prefer the row this bundle inserts, so a renamed copy still saves into its own row.
    const entry = editor.entries().find(row => row.options.id === ENTRY_ID) ?? ctx.fiber?.entry;
    if (entry === undefined) throw new RuleError('model-prompt-rules/entry', `找不到配置行 ${ENTRY_ID}，无法保存`);
    return { editor, entry };
  }

  /** Persist one validated config row through the profile's config editor. */
  async function persist(next) {
    const { editor, entry } = configEntry();
    try {
      // Exactly the accepted fields: a stale key from an older release (the removed
      // top-level `order`) is dropped from the profile row rather than carried on.
      await editor.edit(entry, () => ({ enabled: next.enabled, rules: next.rules }));
    } catch (error) {
      throw new RuleError('model-prompt-rules/save', `写入 profile 配置失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Presets whose persona declares the complete prompt. `system-prompt` restores
   * that section as the sole prompt after the assembly waterfall, so every other
   * contribution — this plugin's text and the tool guidance alike — is dropped
   * there. Reporting them keeps that from looking like a broken rule.
   * @returns one entry per affected preset, or `undefined` without a preset registry.
   */
  async function completePromptPresets() {
    const presets = ctx.get('agentPresets');
    if (presets === undefined || typeof presets.list !== 'function') return undefined;
    try {
      const rows = await presets.list();
      const affected = [];
      for (const row of rows ?? []) {
        const plugins = row?.config?.plugins;
        if (!Array.isArray(plugins)) continue;
        if (!plugins.some(plugin => plugin?.name === '@deepseek-ai/dsh-persona' && plugin?.config?.complete === true)) continue;
        affected.push({ id: String(row.config.id ?? row.id) });
      }
      return affected;
    } catch {
      // A registry that cannot list presets must not break the page.
      return undefined;
    }
  }

  /** Configured models, for the page's probe picker. */
  async function catalog() {
    const llm = ctx.get('llm');
    if (llm === undefined) return { models: [], warning: '当前 profile 没有模型目录服务，只能手动输入模型 id' };
    const models = [];
    const failures = [];
    for (const provider of llm.listProviders()) {
      try {
        for (const model of await llm.listModels(provider.id)) {
          models.push({ provider: provider.id, providerName: provider.name || provider.id, model: model.id, name: model.name || model.id });
        }
      } catch (error) {
        failures.push({ provider: provider.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    const seen = new Set();
    const unique = models.filter(row => {
      const key = `${row.provider}/${row.model}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return { models: unique, failures };
  }

  /** The named insertion points, resolved to the numbers this process actually uses. */
  function positions() {
    return POSITIONS.map(position => ({ id: position.id, order: anchorOrder(position.anchor) }));
  }

  /** The config row as the page edits it. */
  function snapshot() {
    return {
      enabled: isEnabled(config),
      rules: currentRules(config),
      positions: positions(),
      defaultPosition: DEFAULT_POSITION,
      bounds: BOUNDS,
    };
  }

  /** Evaluate one probe route against the stored rules, or against a draft when supplied. */
  function preview(payload) {
    const model = typeof payload.model === 'string' ? payload.model : '';
    const provider = typeof payload.provider === 'string' ? payload.provider : '';
    const rules = payload.rules === undefined ? currentRules(config) : normalizeRuleForPreview(payload.rules);
    return { model, provider, matched: previewInjection(rules, { model, provider }, anchorOrder) };
  }

  const route = {
    path: ROUTE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ ok: false, error: { code: 'model-prompt-rules/body', message: '请求体必须是 JSON' } }, 400);
      }
      const action = body !== null && typeof body === 'object' ? body.action : undefined;
      try {
        switch (action) {
          case 'read':
            return jsonResponse({ ok: true, value: { ...snapshot(), completePromptPresets: await completePromptPresets() } });
          case 'models':
            return jsonResponse({ ok: true, value: await catalog() });
          case 'preview':
            return jsonResponse({ ok: true, value: preview(body) });
          case 'save': {
            const next = normalizeIncoming(body.config);
            await persist(next);
            // Report the accepted row rather than re-reading live references: the
            // editor commits them during the write, and this answer must describe
            // exactly what was validated and persisted.
            return jsonResponse({ ok: true, value: { enabled: next.enabled, rules: next.rules, positions: positions(), bounds: BOUNDS } });
          }
          default:
            return jsonResponse({ ok: false, error: { code: 'model-prompt-rules/action', message: `未知操作 ${String(action)}` } }, 400);
        }
      } catch (error) {
        return errorResponse(error, error instanceof RuleError ? 400 : 500);
      }
    },
  };

  // The prompt injection works without a browser transport; the page route is
  // registered only where one exists, so a headless profile keeps the feature.
  ctx.inject(['connection'], (child) => {
    const connection = child.get('connection');
    if (connection === undefined) return;
    child.effect(() => connection.fetch.register(route), 'model-prompt-rules: /api route');
  });
}
