import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('compat reads CSS once per refresh, ignores unrelated mutations and cancels pending work', async () => {
  let reads = 0, factory, observeHead, frame, compat, loaded;
  const cleanups = [];
  const document = {
    documentElement: { dataset: {} }, head: { appendChild(node) { compat = node; },
      addEventListener(type, fn) { if (type === 'load') loaded = fn; },
      removeEventListener(type, fn) { if (type === 'load' && loaded === fn) loaded = null; } },
    createElement: localName => ({ localName, dataset: {}, remove() {} }),
    styleSheets: [{ get cssRules() { reads++; return [{ selectorText: '.test', cssText: '.test { color: red }' }]; } }],
  };
  runInNewContext(await readFile(new URL('../client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: mod => { factory = mod.factory; } } },
    document, navigator: { userAgent: 'test' }, AbortController,
    MutationObserver: class {
      constructor(fn) { this.fn = fn; }
      observe(node) { if (node === document.head) observeHead = this.fn; }
      disconnect() {}
    },
    requestAnimationFrame(fn) { assert.equal(frame, undefined); frame = fn; return 0; },
    cancelAnimationFrame(id) { assert.equal(id, 0); frame = undefined; },
  });
  factory(() => ({})).apply({
    locale: { register() {}, bind() {} }, slots: { inject() {} },
    effect(fn) { cleanups.push(fn()); }, theme: { overrideTokens: () => () => {} },
    connection: { rpc: { call: async () => ({ ok: true, value: { preset: 'soft' } }) } },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1);
  assert.match(compat.textContent, /::selection/);
  assert.match(compat.textContent, /@supports \(field-sizing: content\).*\[data-queue-dock\] li > textarea\[rows="1"\]/);
  const add = node => observeHead([{ addedNodes: [node], removedNodes: [] }]);
  add({ localName: 'title' }); add(compat);
  assert.equal(frame, undefined);
  add({ localName: 'style' }); add({ localName: 'style' });
  const run = frame; frame = undefined; run();
  assert.equal(reads, 2);
  loaded({ target: { localName: 'link', relList: { contains: key => key === 'stylesheet' } } });
  assert.ok(frame);
  observeHead([{ addedNodes: [], removedNodes: [{ localName: 'style' }] }]);
  assert.ok(frame);
  for (const cleanup of cleanups.reverse()) cleanup?.();
  assert.equal(frame, undefined);
  assert.equal(loaded, null);
});

test('late config cannot restore styles after disposal', async () => {
  let factory, resolve, signal, paints = 0;
  const cleanups = [];
  runInNewContext(await readFile(new URL('../client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: mod => { factory = mod.factory; } } },
    document: { documentElement: { dataset: {} }, head: {} }, navigator: { userAgent: 'test' }, AbortController,
    MutationObserver: class { observe() {} disconnect() {} },
  });
  factory(() => ({})).apply({
    locale: { register() {}, bind() {} }, slots: { inject() {} },
    effect(fn) { cleanups.push(fn()); }, theme: { overrideTokens() { paints++; return () => {}; } },
    connection: { rpc: { call(_url, _method, _request, abort) { signal = abort; return new Promise(done => { resolve = done; }); } } },
  });
  for (const cleanup of cleanups.reverse()) cleanup?.();
  assert.ok(signal.aborted);
  resolve({ ok: true, value: { preset: 'soft' } });
  await new Promise(done => setImmediate(done));
  assert.equal(paints, 0);
});
