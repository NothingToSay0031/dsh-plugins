import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_POSITION, DEFAULT_SECTION_ORDER, MAX_RULES, MAX_SECTION_ORDER, RuleError, matches,
  normalizeIncoming, normalizeRuleForPreview, previewInjection, readRules, resolveTarget, sectionOrderFor,
} from '../rules.js';

/** The order the running release publishes for each first-party section. */
const anchors = name => ({
  HARNESS_IDENTITY: -1000,
  DEPLOYMENT_PERSONA_PREFIX: 0,
  PLAN_POLICY: 500,
  HARNESS_SOURCE: 10_000,
  DEPLOYMENT_PERSONA_SUFFIX: 10_200,
})[name];

const rule = (over = {}) => ({
  id: 'r1',
  label: '',
  enabled: true,
  position: 'afterPersona',
  order: DEFAULT_SECTION_ORDER,
  field: 'model',
  match: 'prefix',
  pattern: 'gpt',
  ignoreCase: true,
  text: 'extra',
  ...over,
});

test('each match kind compares the model id', () => {
  assert.equal(matches(rule({ match: 'prefix' }), { model: 'gpt-5', provider: 'p' }), true);
  assert.equal(matches(rule({ match: 'prefix' }), { model: 'x-gpt-5', provider: 'p' }), false);
  assert.equal(matches(rule({ match: 'contains', pattern: 'gpt' }), { model: 'codemaker/gpt-6-luna', provider: 'p' }), true);
  assert.equal(matches(rule({ match: 'suffix', pattern: 'luna' }), { model: 'codemaker/gpt-6-luna', provider: 'p' }), true);
  assert.equal(matches(rule({ match: 'exact', pattern: 'gpt' }), { model: 'gpt', provider: 'p' }), true);
  assert.equal(matches(rule({ match: 'exact', pattern: 'gpt' }), { model: 'gpt-5', provider: 'p' }), false);
  assert.equal(matches(rule({ match: 'regex', pattern: '^gpt-\\d$' }), { model: 'gpt-5', provider: 'p' }), true);
  assert.equal(matches(rule({ match: 'regex', pattern: '^gpt-\\d$' }), { model: 'gpt-5o', provider: 'p' }), false);
});

test('ignoreCase folds both sides, and off it compares exactly', () => {
  assert.equal(matches(rule({ match: 'contains', pattern: 'GPT' }), { model: 'gpt-5', provider: 'p' }), true);
  assert.equal(matches(rule({ match: 'contains', pattern: 'GPT', ignoreCase: false }), { model: 'gpt-5', provider: 'p' }), false);
  assert.equal(matches(rule({ match: 'regex', pattern: 'GPT' }), { model: 'gpt-5', provider: 'p' }), true);
  assert.equal(matches(rule({ match: 'regex', pattern: 'GPT', ignoreCase: false }), { model: 'gpt-5', provider: 'p' }), false);
});

test('field selects the subject: model, provider or provider/model', () => {
  const target = { model: 'm-1', provider: 'magpie' };
  assert.equal(matches(rule({ field: 'model', match: 'exact', pattern: 'm-1' }), target), true);
  assert.equal(matches(rule({ field: 'provider', match: 'exact', pattern: 'magpie' }), target), true);
  assert.equal(matches(rule({ field: 'route', match: 'exact', pattern: 'magpie/m-1' }), target), true);
  assert.equal(matches(rule({ field: 'route', match: 'exact', pattern: 'magpie/m-1' }), { model: 'm-1', provider: '' }), false);
});

test('a rule without a pattern, a disabled rule, or an unknown subject never matches', () => {
  assert.equal(matches(rule({ pattern: '' }), { model: 'gpt-5', provider: 'p' }), false);
  assert.equal(matches(rule({ enabled: false }), { model: 'gpt-5', provider: 'p' }), false);
  assert.equal(matches(rule({ field: 'provider' }), { model: 'gpt-5', provider: '' }), false);
});

test('an invalid stored regular expression does not break assembly', () => {
  assert.equal(matches(rule({ match: 'regex', pattern: '([' }), { model: 'gpt-5', provider: 'p' }), false);
});

test('cached predicates follow edits and never cache the route or disabled state', () => {
  const current = rule({ pattern: '^GPT', match: 'regex' });
  const target = { model: 'gpt-5', provider: 'demo' };
  assert.equal(matches(current, target), true);
  assert.equal(matches(current, { ...target, model: 'other' }), false);
  current.ignoreCase = false;
  assert.equal(matches(current, target), false);
  current.pattern = '[';
  assert.equal(matches(current, target), false);
  assert.equal(matches(current, target), false);
  current.pattern = '^gpt';
  assert.equal(matches(current, target), true);
  current.match = 'prefix';
  assert.equal(matches(current, target), false);
  current.pattern = 'demo'; current.field = 'provider';
  assert.equal(matches(current, target), true);
  current.enabled = false;
  assert.equal(matches(current, target), false);
});

test('every named point lands strictly next to its anchor', () => {
  // Half a step keeps the text between the anchor's own section and the next one.
  assert.equal(sectionOrderFor(rule({ position: 'afterPersona' }), 0, anchors), 0.5);
  assert.equal(sectionOrderFor(rule({ position: 'afterPlan' }), 0, anchors), 500.5);
  assert.equal(sectionOrderFor(rule({ position: 'first' }), 0, anchors), -1000.5);
  assert.equal(sectionOrderFor(rule({ position: 'last' }), 0, anchors), 10_200.5);
  // "After tool guidance" means before the harness-source section that follows it.
  assert.equal(sectionOrderFor(rule({ position: 'afterTools' }), 0, anchors), 9999.5);
  // A custom number is used as given.
  assert.equal(sectionOrderFor(rule({ position: 'custom', order: 250 }), 0, anchors), 250);
});

test('rules sharing one point keep their list order without crossing the next anchor', () => {
  const first = sectionOrderFor(rule({ position: 'afterPersona' }), 0, anchors);
  const second = sectionOrderFor(rule({ position: 'afterPersona' }), 1, anchors);
  const last = sectionOrderFor(rule({ position: 'afterPersona' }), 99, anchors);
  assert.ok(first < second && second < last);
  // Still before PLAN_POLICY at 500, which is the next named section.
  assert.ok(last < 500);
});

test('previewInjection reports one entry per matching rule, with its placement', () => {
  const rules = [
    rule({ id: 'a', position: 'afterPersona', match: 'contains', pattern: 'gpt', text: 'first' }),
    rule({ id: 'b', position: 'afterPersona', match: 'contains', pattern: 'nope', text: 'skipped' }),
    rule({ id: 'c', position: 'last', match: 'contains', pattern: 'luna', text: '  second  ' }),
    rule({ id: 'd', position: 'afterPersona', match: 'contains', pattern: 'gpt', text: '   ' }),
  ];
  const matched = previewInjection(rules, { model: 'codemaker/gpt-6-luna', provider: 'magpie' }, anchors);
  // A blank text never reaches a section, so it is not reported as an injection.
  assert.deepEqual(matched.map(entry => entry.id), ['a', 'c']);
  assert.deepEqual(matched.map(entry => entry.text), ['first', 'second']);
  // Placement uses each rule's index in the list, as the Host does.
  assert.deepEqual(matched.map(entry => entry.order), [0.5, 10_200.5 + 2 * 0.001]);
});

test('previewInjection ignores a malformed rule list', () => {
  assert.deepEqual(previewInjection(null, { model: 'gpt-5', provider: 'p' }, anchors), []);
  assert.deepEqual(previewInjection([null, 'x', 3], { model: 'gpt-5', provider: 'p' }, anchors), []);
});

test('resolveTarget prefers the captured step selection and falls back to agent options', () => {
  assert.deepEqual(
    resolveTarget({ modelSelection: { provider: 'magpie', model: 'm-1' }, agent: { options: { provider: 'other', model: 'm-2' } } }),
    { provider: 'magpie', model: 'm-1' },
  );
  assert.deepEqual(resolveTarget({ agent: { options: { provider: 'other', model: 'm-2' } } }), { provider: 'other', model: 'm-2' });
  assert.deepEqual(resolveTarget({}), { provider: '', model: '' });
  assert.deepEqual(resolveTarget({ agent: { options: { get model() { throw new Error('boom'); } } } }), { provider: '', model: '' });
});

test('normalizeIncoming fills defaults and keeps the order the page sent', () => {
  const config = normalizeIncoming({
    rules: [
      { pattern: 'gpt', text: 'x' },
      { id: 'keep', label: 'L', position: 'last', field: 'route', match: 'regex', pattern: '^a$', ignoreCase: false, enabled: false, text: 'y' },
      { id: 'mine', position: 'custom', order: 250, pattern: 'a', text: 'z' },
    ],
  });
  assert.equal(config.enabled, true);
  assert.equal('order' in config, false);
  assert.deepEqual(config.rules[0], {
    id: 'rule-1',
    label: '',
    enabled: true,
    position: DEFAULT_POSITION,
    order: DEFAULT_SECTION_ORDER,
    field: 'model',
    match: 'prefix',
    pattern: 'gpt',
    ignoreCase: true,
    text: 'x',
  });
  assert.equal(config.rules[1].id, 'keep');
  assert.equal(config.rules[1].enabled, false);
  assert.equal(config.rules[1].position, 'last');
  assert.equal(config.rules[2].position, 'custom');
  assert.equal(config.rules[2].order, 250);
});

test('normalizeIncoming mints ids for duplicates and empty ids', () => {
  const config = normalizeIncoming({
    rules: [{ id: 'same', pattern: 'a' }, { id: 'same', pattern: 'b' }, { id: '', pattern: 'c' }],
  });
  assert.deepEqual(config.rules.map(entry => entry.id), ['same', 'rule-2', 'rule-3']);
});

test('normalizeIncoming rejects every malformed field with a RuleError', () => {
  const cases = [
    { body: null, code: 'rule-entry/body' },
    { body: { enabled: 'yes', rules: [] }, code: 'rule-entry/enabled' },
    { body: {}, code: 'rule-entry/rules' },
    { body: { rules: new Array(MAX_RULES + 1).fill({ pattern: 'a', text: '' }) }, code: 'rule-entry/rules' },
    { body: { rules: ['nope'] }, code: 'rule-entry/item' },
    { body: { rules: [{ label: 'x'.repeat(201), pattern: 'a' }] }, code: 'rule-entry/label' },
    { body: { rules: [{ enabled: 'no', pattern: 'a' }] }, code: 'rule-entry/ruleEnabled' },
    { body: { rules: [{ position: 'middle', pattern: 'a' }] }, code: 'rule-entry/position' },
    { body: { rules: [{ position: 'custom', order: 'x', pattern: 'a' }] }, code: 'rule-entry/order' },
    { body: { rules: [{ position: 'custom', order: 100.5, pattern: 'a' }] }, code: 'rule-entry/order' },
    { body: { rules: [{ position: 'custom', order: MAX_SECTION_ORDER + 1, pattern: 'a' }] }, code: 'rule-entry/order' },
    { body: { rules: [{ field: 'tool', pattern: 'a' }] }, code: 'rule-entry/field' },
    { body: { rules: [{ match: 'glob', pattern: 'a' }] }, code: 'rule-entry/match' },
    { body: { rules: [{ pattern: 'x'.repeat(501) }] }, code: 'rule-entry/pattern' },
    { body: { rules: [{ ignoreCase: 'no', pattern: 'a' }] }, code: 'rule-entry/ignoreCase' },
    { body: { rules: [{ text: 'x'.repeat(20_001) }] }, code: 'rule-entry/text' },
    { body: { rules: [{ text: 'x'.repeat(20_000), pattern: 'a' }, { text: 'x'.repeat(20_000), pattern: 'b' }, { text: 'x'.repeat(20_000), pattern: 'c' }, { text: 'x'.repeat(20_000), pattern: 'd' }, { text: 'x'.repeat(20_000), pattern: 'e' }, { text: 'x'.repeat(20_000), pattern: 'f' }] }, code: 'rule-entry/total' },
    { body: { rules: [{ match: 'regex', pattern: '([' }] }, code: 'rule-entry/regex' },
  ];
  for (const { body, code } of cases) {
    assert.throws(() => normalizeIncoming(body), (error) => error instanceof RuleError && error.code === code, `expected ${code}`);
  }
});

test('readRules tolerates a hand-edited profile row', () => {
  const rules = readRules([
    null,
    { id: 5, enabled: 'maybe', field: 'nope', match: 'nope', pattern: 7, ignoreCase: null, text: 9 },
    { pattern: 'ok', text: 'kept' },
    // An unknown point and an out-of-range number fall back instead of throwing.
    { id: 'odd', position: 'middle', order: 99_999_999, pattern: 'p', text: 't' },
    { id: 'custom', position: 'custom', order: 250, pattern: 'p', text: 't' },
  ]);
  assert.deepEqual(rules[0], {
    id: '',
    label: '',
    enabled: true,
    position: DEFAULT_POSITION,
    order: DEFAULT_SECTION_ORDER,
    field: 'model',
    match: 'prefix',
    pattern: '',
    ignoreCase: true,
    text: '',
  });
  assert.equal(rules[1].pattern, 'ok');
  assert.equal(rules[2].position, DEFAULT_POSITION);
  assert.equal(rules[2].order, MAX_SECTION_ORDER);
  assert.equal(rules[3].position, 'custom');
  assert.equal(rules[3].order, 250);
  assert.deepEqual(readRules(undefined), []);
});

test('a preview draft is validated exactly like a save', () => {
  assert.deepEqual(normalizeRuleForPreview([{ pattern: 'a', text: 'b' }]), [
    {
      id: 'rule-1',
      label: '',
      enabled: true,
      position: DEFAULT_POSITION,
      order: DEFAULT_SECTION_ORDER,
      field: 'model',
      match: 'prefix',
      pattern: 'a',
      ignoreCase: true,
      text: 'b',
    },
  ]);
  assert.throws(() => normalizeRuleForPreview([{ match: 'regex', pattern: '(' }]), RuleError);
});
