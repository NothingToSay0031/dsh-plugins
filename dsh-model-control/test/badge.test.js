import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('reply badges share their style and ignore identical wire copies', async () => {
  let factory, render, equal;
  runInNewContext(await readFile(new URL('../client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: mod => { factory = mod.factory; } } },
  });
  const react = { createElement: (type, props, text) => typeof type === 'function' ? type(props) : { type, props, text } };
  factory(name => name === 'react' ? react : {}).apply({
    locale: { bind: () => key => key }, effect() {}, inject() {},
    slots: { inject: (_, fn) => fn(), register: (_, fn) => { render = fn; } },
  });
  const reply = { provider: 'p', model: 'q/model', effortKnown: true, reasoningEffort: 'high' };
  let style;
  for (let i = 0; i < 500; i++) {
    const row = render({ messageId: i, useProjection: (_, selector, eq) => {
      equal = eq; return selector({ replies: { [i]: reply } });
    } });
    assert.equal(row.type, 'span');
    assert.equal(row.text, 'model · high');
    style ??= row.props.style;
    assert.equal(row.props.style, style);
  }
  assert.ok(equal(reply, { ...reply }));
  for (const key of Object.keys(reply)) assert.equal(equal(reply, { ...reply, [key]: undefined }), false);
  assert.equal(equal(reply, undefined), false);
});

test('closed picker does no catalogue filtering, empty search reuses rows', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  const filter = runInNewContext(`(${source.slice(source.indexOf('function filterModels('), source.indexOf('function Picker('))})`);
  const group = { name: 'Alpha', models: [{ name: 'First', id: 'm1' }, { name: 'Last', id: 'm2' }] };
  const groups = [group, { name: 'Empty', models: [] }];
  assert.equal(filter([{ get models() { throw Error('scan'); } }], false, 'm1').length, 0);
  assert.deepEqual(filter(groups, true, ''), [group]);
  assert.equal(filter(groups, true, '')[0].models, group.models);
  assert.equal(filter(groups, true, 'last')[0].models[0], group.models[1]);
  assert.equal(filter(groups, true, 'alpha')[0].models.length, 2);
  assert.equal(filter(groups, true, 'none').length, 0);
});
