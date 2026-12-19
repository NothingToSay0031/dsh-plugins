/**
 * Rule evaluation for `dsh-model-prompt-rules`.
 *
 * One implementation decides what reaches a model: the Host's prompt sections, the
 * save-time validation, and the page's match preview all call this module. The
 * browser half never imports it — it asks the Host to evaluate a probe, so a fix
 * here cannot drift from what the page showed.
 */

/** Which resolved string a rule matches against. */
export const MATCH_FIELDS = ['model', 'provider', 'route'];
/** How a rule's pattern is compared. */
export const MATCH_KINDS = ['prefix', 'suffix', 'contains', 'exact', 'regex'];

/** Bounds keeping one save from producing an unusable prompt or schema. */
export const MAX_RULES = 100;
export const MAX_LABEL = 200;
export const MAX_PATTERN = 500;
export const MAX_TEXT = 20_000;
export const MAX_TOTAL_TEXT = 100_000;
export const DEFAULT_SECTION_ORDER = 100;
/** A custom section position sits in one ascending list; these are the accepted ends. */
export const MIN_SECTION_ORDER = -100_000;
export const MAX_SECTION_ORDER = 1_000_000;

/**
 * Named insertion points, each pinned to a section name the system-prompt service
 * allocates itself (`getSectionOrder(name)`). Rules whose text sits at the same point
 * keep their list order through {@link POSITION_STEP}.
 */
export const POSITIONS = [
  { id: 'first', anchor: 'HARNESS_IDENTITY', side: 'before' },
  { id: 'afterPersona', anchor: 'DEPLOYMENT_PERSONA_PREFIX', side: 'after' },
  { id: 'afterPlan', anchor: 'PLAN_POLICY', side: 'after' },
  { id: 'afterTools', anchor: 'HARNESS_SOURCE', side: 'before' },
  { id: 'last', anchor: 'DEPLOYMENT_PERSONA_SUFFIX', side: 'after' },
];
/** Position ids the page offers, plus the manual escape hatch. */
export const POSITION_IDS = [...POSITIONS.map(position => position.id), 'custom'];
/** Where a rule lands when it does not name a point. */
export const DEFAULT_POSITION = 'afterPersona';
/**
 * Half a step: an anchor's own number is taken by a first-party section, so a rule
 * that asked for "after X" sits strictly between X and the next section.
 */
export const PLACEMENT_GAP = 0.5;
/** Keeps same-point rules in list order without ever crossing the next anchor. */
export const POSITION_STEP = 0.001;
/**
 * Anchor numbers used only when the running service refuses a name, so a renamed
 * first-party section costs placement precision instead of the whole injection.
 * Values are the ones shipped by DeepSeek Harness 0.2.2.
 */
export const FALLBACK_ANCHORS = {
  HARNESS_IDENTITY: -1000,
  DEPLOYMENT_PERSONA_PREFIX: 0,
  PLAN_POLICY: 500,
  HARNESS_SOURCE: 10_000,
  DEPLOYMENT_PERSONA_SUFFIX: 10_200,
};

/** A rejected rule save or probe, carrying a stable code for the page. */
export class RuleError extends Error {
  /**
   * @param code - stable machine code reported to the page.
   * @param message - actionable text shown to the user.
   */
  constructor(code, message) {
    super(message);
    this.name = 'RuleError';
    this.code = code;
  }
}

/**
 * The provider and model an agent resolved for one prompt assembly.
 * @param context - the system-prompt assembly context.
 * @returns the resolved route; empty strings when the assembly has none (diagnostics).
 */
export function resolveTarget(context) {
  const selection = context?.modelSelection;
  const agent = context?.agent;
  return {
    model: readPath(() => selection?.model) ?? readPath(() => agent?.options?.model) ?? '',
    provider: readPath(() => selection?.provider) ?? readPath(() => agent?.options?.provider) ?? '',
  };
}

/** Read one possibly-accessor field without letting a broken accessor break assembly. */
function readPath(read) {
  try {
    const value = read();
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The string a rule compares against.
 * @param rule - the rule whose `field` selects the subject.
 * @param target - the resolved provider and model.
 * @returns the subject string, or `''` when the subject is unknown.
 */
export function subjectOf(rule, target) {
  if (rule.field === 'provider') return target.provider;
  if (rule.field === 'route') return target.provider !== '' && target.model !== '' ? `${target.provider}/${target.model}` : '';
  return target.model;
}

/**
 * Compile a rule's pattern once so validation and evaluation agree.
 * @param rule - the rule to compile.
 * @returns a predicate plus the compiled regular expression when the kind is `regex`.
 * @throws {RuleError} when a regular expression does not compile.
 */
export function compileRule(rule) {
  const pattern = typeof rule.pattern === 'string' ? rule.pattern : '';
  if (pattern === '') return { empty: true, test: () => false };
  if (rule.match === 'regex') {
    let expression;
    try {
      expression = new RegExp(pattern, rule.ignoreCase ? 'i' : '');
    } catch (error) {
      throw new RuleError('rule-entry/regex', `正则表达式无效：${error instanceof Error ? error.message : String(error)}`);
    }
    return { empty: false, test: value => expression.test(value) };
  }
  const needle = rule.ignoreCase ? pattern.toLowerCase() : pattern;
  const fold = value => (rule.ignoreCase ? value.toLowerCase() : value);
  switch (rule.match) {
    case 'exact': return { empty: false, test: value => fold(value) === needle };
    case 'suffix': return { empty: false, test: value => fold(value).endsWith(needle) };
    case 'contains': return { empty: false, test: value => fold(value).includes(needle) };
    default: return { empty: false, test: value => fold(value).startsWith(needle) };
  }
}

// Section callbacks share their normalized rule until the next config update.
// Validate the inputs on reuse for callers that edit a rule in place.
const predicates = new WeakMap();
function predicateFor(rule) {
  const cached = predicates.get(rule);
  const { pattern, match, ignoreCase } = rule;
  if (cached && cached.pattern === pattern && cached.match === match && cached.ignoreCase === ignoreCase) return cached.test;
  let test;
  try { test = compileRule(rule).test; }
  catch (error) {
    if (!(error instanceof RuleError)) throw error;
    test = () => false;
  }
  predicates.set(rule, { pattern, match, ignoreCase, test });
  return test;
}

/**
 * Whether one rule selects the given model route.
 * @param rule - the rule to evaluate.
 * @param target - the resolved provider and model.
 * @returns true when the rule is enabled, has a pattern, and its pattern matches.
 */
export function matches(rule, target) {
  if (rule?.enabled !== true) return false;
  const subject = subjectOf(rule, target);
  if (subject === '') return false;
  try {
    return predicateFor(rule)(subject);
  } catch {
    // An invalid stored regular expression must not break prompt assembly; the
    // save path rejects it, so this arm only covers a hand-edited profile row.
    return false;
  }
}

/**
 * The exact placement of one rule's section.
 * @param rule - a normalized rule.
 * @param index - the rule's position in the list, breaking ties at one insertion point.
 * @param anchorOrder - resolves a first-party section name to its order number.
 * @returns the order number handed to `ctx.systemPrompt.section`.
 */
export function sectionOrderFor(rule, index, anchorOrder) {
  if (rule.position === 'custom') return rule.order;
  const spec = POSITIONS.find(position => position.id === rule.position);
  if (spec === undefined) return rule.order;
  const anchor = anchorOrder(spec.anchor);
  const side = spec.side === 'before' ? -PLACEMENT_GAP : PLACEMENT_GAP;
  return anchor + side + index * POSITION_STEP;
}

/**
 * What one model route receives, rule by rule, with the placement of each section.
 * @param rules - the configured rules.
 * @param target - the resolved provider and model.
 * @param anchorOrder - resolves a first-party section name to its order number.
 * @returns one entry per matching rule that carries text.
 */
export function previewInjection(rules, target, anchorOrder) {
  if (!Array.isArray(rules)) return [];
  return rules
    .map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => rule !== null && typeof rule === 'object' && matches(rule, target))
    .map(({ rule, index }) => ({
      id: rule.id,
      label: rule.label,
      position: rule.position,
      // The list index, exactly as the Host hands it to `sectionOrderFor`.
      order: sectionOrderFor(rule, index, anchorOrder),
      text: typeof rule.text === 'string' ? rule.text.trim() : '',
    }))
    .filter(entry => entry.text !== '');
}

/** Coerce one stored rule into the documented fields; unknown kept fields are dropped. */
function normalizeStoredRule(rule) {
  const position = POSITION_IDS.includes(rule.position) ? rule.position : DEFAULT_POSITION;
  const order = Number.isInteger(rule.order)
    ? Math.min(MAX_SECTION_ORDER, Math.max(MIN_SECTION_ORDER, rule.order))
    : DEFAULT_SECTION_ORDER;
  return {
    id: typeof rule.id === 'string' ? rule.id : '',
    label: typeof rule.label === 'string' ? rule.label : '',
    enabled: rule.enabled !== false,
    position,
    order,
    field: MATCH_FIELDS.includes(rule.field) ? rule.field : 'model',
    match: MATCH_KINDS.includes(rule.match) ? rule.match : 'prefix',
    pattern: typeof rule.pattern === 'string' ? rule.pattern : '',
    ignoreCase: rule.ignoreCase !== false,
    text: typeof rule.text === 'string' ? rule.text : '',
  };
}

/**
 * Read the stored rules for injection, tolerating a hand-edited profile row.
 * @param rules - the configured rules, possibly malformed.
 * @returns well-formed rules in configuration order.
 */
export function readRules(rules) {
  if (!Array.isArray(rules)) return [];
  return rules
    .filter(rule => rule !== null && typeof rule === 'object')
    .slice(0, MAX_RULES)
    .map(normalizeStoredRule);
}

/** Mint a stable id for a rule the page creates. */
function mintId(index, taken) {
  let candidate = `rule-${index + 1}`;
  let suffix = 2;
  while (taken.has(candidate)) candidate = `rule-${index + 1}-${suffix++}`;
  return candidate;
}

/**
 * Validate one page save and return the config to persist.
 * @param raw - the request body's `config`.
 * @returns the complete config row: `enabled` and normalized `rules`.
 * @throws {RuleError} naming the first field that cannot be accepted.
 */
export function normalizeIncoming(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RuleError('rule-entry/body', '保存内容必须是对象');
  }
  const enabled = raw.enabled === undefined ? true : raw.enabled;
  if (typeof enabled !== 'boolean') throw new RuleError('rule-entry/enabled', '启用开关必须是布尔值');
  if (!Array.isArray(raw.rules)) throw new RuleError('rule-entry/rules', '规则必须是数组');
  if (raw.rules.length > MAX_RULES) throw new RuleError('rule-entry/rules', `规则最多 ${MAX_RULES} 条`);

  const taken = new Set();
  const rules = [];
  let total = 0;
  for (const [index, entry] of raw.rules.entries()) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new RuleError('rule-entry/item', `第 ${index + 1} 条规则必须是对象`);
    }
    const label = entry.label === undefined ? '' : entry.label;
    if (typeof label !== 'string' || label.length > MAX_LABEL) {
      throw new RuleError('rule-entry/label', `第 ${index + 1} 条规则的名称必须是最多 ${MAX_LABEL} 字的文本`);
    }
    if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') {
      throw new RuleError('rule-entry/ruleEnabled', `第 ${index + 1} 条规则的启用开关必须是布尔值`);
    }
    const position = entry.position === undefined ? DEFAULT_POSITION : entry.position;
    if (!POSITION_IDS.includes(position)) {
      throw new RuleError('rule-entry/position', `第 ${index + 1} 条规则的插入位置必须是 ${POSITION_IDS.join('、')}`);
    }
    const order = entry.order === undefined ? DEFAULT_SECTION_ORDER : entry.order;
    // Integers only: the schema declares `step(1)`, so a fraction written here would
    // pass this check and then fail config validation on the way into the loader.
    if (typeof order !== 'number' || !Number.isInteger(order) || order < MIN_SECTION_ORDER || order > MAX_SECTION_ORDER) {
      throw new RuleError('rule-entry/order', `第 ${index + 1} 条规则的自定义位置必须是 ${MIN_SECTION_ORDER} 到 ${MAX_SECTION_ORDER} 之间的整数`);
    }
    const field = entry.field === undefined ? 'model' : entry.field;
    if (!MATCH_FIELDS.includes(field)) {
      throw new RuleError('rule-entry/field', `第 ${index + 1} 条规则的匹配对象必须是 ${MATCH_FIELDS.join('、')}`);
    }
    const match = entry.match === undefined ? 'prefix' : entry.match;
    if (!MATCH_KINDS.includes(match)) {
      throw new RuleError('rule-entry/match', `第 ${index + 1} 条规则的匹配方式必须是 ${MATCH_KINDS.join('、')}`);
    }
    const pattern = entry.pattern === undefined ? '' : entry.pattern;
    if (typeof pattern !== 'string' || pattern.length > MAX_PATTERN) {
      throw new RuleError('rule-entry/pattern', `第 ${index + 1} 条规则的匹配内容必须是最多 ${MAX_PATTERN} 字的文本`);
    }
    if (entry.ignoreCase !== undefined && typeof entry.ignoreCase !== 'boolean') {
      throw new RuleError('rule-entry/ignoreCase', `第 ${index + 1} 条规则的忽略大小写开关必须是布尔值`);
    }
    const text = entry.text === undefined ? '' : entry.text;
    if (typeof text !== 'string' || text.length > MAX_TEXT) {
      throw new RuleError('rule-entry/text', `第 ${index + 1} 条规则的注入文本必须是最多 ${MAX_TEXT} 字`);
    }
    const id = typeof entry.id === 'string' && entry.id !== '' && !taken.has(entry.id)
      ? entry.id
      : mintId(index, taken);
    taken.add(id);
    total += text.length;
    if (total > MAX_TOTAL_TEXT) {
      throw new RuleError('rule-entry/total', `全部规则的注入文本合计不能超过 ${MAX_TOTAL_TEXT} 字`);
    }
    const rule = {
      id,
      label,
      enabled: entry.enabled === undefined ? true : entry.enabled,
      position,
      order,
      field,
      match,
      pattern,
      ignoreCase: entry.ignoreCase === undefined ? true : entry.ignoreCase,
      text,
    };
    // Reject a bad regular expression at save time, naming the rule that carries it.
    if (rule.match === 'regex') {
      try {
        compileRule(rule);
      } catch (error) {
        throw new RuleError('rule-entry/regex', `第 ${index + 1} 条规则的正则无效：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    rules.push(rule);
  }
  return { enabled, rules };
}

/**
 * Validate a page's unsaved draft rules for a probe, so a preview reports the
 * same rejection the save would.
 * @param raw - the draft rules.
 * @returns the normalized rules.
 * @throws {RuleError} naming the first rule that cannot be accepted.
 */
export function normalizeRuleForPreview(raw) {
  return normalizeIncoming({ enabled: true, rules: raw }).rules;
}
