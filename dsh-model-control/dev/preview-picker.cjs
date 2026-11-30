/**
 * Renders the composer picker into a standalone HTML page for layout review.
 *
 * It loads the shipped `client.js` through a fake module loader, feeds the
 * registration a synthetic model directory, then serializes the mounted DOM
 * (including the component's own <style>) into `preview-picker.html`.
 *
 * Usage: node dev/preview-picker.cjs   (needs react, react-dom and jsdom)
 * The generated page carries placeholder theme tokens only; it is a layout
 * preview, not the product theme.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const React = require('react');
const { createRoot } = require('react-dom/client');

const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', { pretendToBeVisual: true });
global.window = dom.window;
global.document = dom.window.document;
Object.defineProperty(global, 'navigator', { value: dom.window.navigator, configurable: true });
global.HTMLElement = dom.window.HTMLElement;
// React's legacy input polyfill probes attachEvent when jsdom focuses an input.
dom.window.HTMLElement.prototype.attachEvent = function attachEvent() {};
dom.window.HTMLElement.prototype.detachEvent = function detachEvent() {};
global.Node = dom.window.Node;
global.MutationObserver = dom.window.MutationObserver;
global.requestAnimationFrame = cb => setTimeout(cb, 0);
global.cancelAnimationFrame = id => clearTimeout(id);

const icon = (glyph, props = {}) => {
  const size = props.size || 16;
  return React.createElement('svg', {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.8, 'aria-hidden': true,
  }, React.createElement('path', { d: glyph }));
};
const primitives = {
  MenuSurface: ({ children, ...rest }) => React.createElement('div', { ...rest, 'data-menu-surface': '', style: { borderRadius: 'var(--dsw-radius-lg)', ...(rest.style || {}) } }, children),
  Tooltip: ({ children }) => children,
  IconSearchOutlineRegular: props => icon('M10 4a6 6 0 1 0 3.5 10.9L20 21', props),
  IconCloseFillRegular: props => icon('M6 6l12 12M18 6L6 18', props),
};

const source = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8');

const snapshot = {
  status: 'ready',
  pending: null,
  error: null,
  failures: [],
  current: { provider: 'hub', model: 'deepseek-flash', reasoningEffort: 'max' },
  groups: [{
    id: 'hub',
    name: '',
    models: [
      { id: 'gpt-6-luna-hc-yd', name: 'gpt-6-luna-hc-yd' },
      { id: 'gpt-6.1-sol-hc-yd', name: 'gpt-6.1-sol-hc-yd' },
      {
        id: 'deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash 1017',
        reasoning: { defaultEffort: 'high', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }] },
      },
      {
        id: 'qwen4-max', name: 'Qwen4-Max',
        reasoning: { defaultEffort: 'high', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }] },
      },
      {
        id: 'deepseek-flash', name: 'DeepSeek-Flash',
        reasoning: { defaultEffort: 'high', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }] },
      },
      { id: 'ultimate', name: 'Ultimate' },
    ],
  }],
};

const selections = [];
const models = {
  directoryFor: () => ({
    store: {
      subscribe: () => () => {},
      getSnapshot: () => snapshot,
    },
    load: async () => snapshot,
    select: async selection => { selections.push(selection); return { ok: true }; },
  }),
};

let registration = null;
let localeDictionaries = {};
const loader = {
  load(definition) {
    const factory = definition.factory;
    const api = factory(specifier => {
      if (specifier === 'react') return React;
      if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return primitives;
      throw new Error(`unexpected module request: ${specifier}`);
    });
    const ctx = {
      effect: run => { run(); },
      locale: {
        register: (ns, dictionaries) => { localeDictionaries = dictionaries; return () => {}; },
        bind: () => key => localeDictionaries.zh?.[key] ?? key,
      },
      slots: {
        inject: (name, run) => { if (name === 'conversation.chat.assistant-actions') return () => {}; return run(); },
        register: (_registration, Component) => { if (_registration.name === 'conversation.input.model') registration = Component; return () => {}; },
      },
      inject: (_deps, run) => {
        const scope = {
          get: name => name === 'modelDirectories' ? models : undefined,
          slots: {
            inject: (name, run2) => { if (name === 'conversation.input.model') return run2(); return () => {}; },
            register: (_registration, Component) => { registration = Component; return () => {}; },
          },
          sessions: { subagentAddress: () => undefined },
        };
        run(scope);
      },
    };
    api.apply(ctx);
  },
};

const tokens = `
:root{
  color-scheme: light;
  --dsw-radius-sm:8px;--dsw-radius-md:12px;--dsw-radius-lg:16px;
  --dsw-alias-label-primary:#1f2329;--dsw-alias-label-secondary:#5f6672;--dsw-alias-label-tertiary:#8f959e;  --dsw-alias-bg-layer-1:#fbfcff;--dsw-alias-bg-layer-2:#e9eefc;
  --dsw-alias-border-l1:#dfe4f2;--dsw-alias-border-l2:#cfd6ea;--dsw-alias-border-l3:#b9c2dd;
  --dsw-alias-brand-primary:#4d6bfe;--dsw-alias-state-business-primary:#4d6bfe;
  --dsw-alias-interactive-bg-hover:#e9eefc;--dsw-alias-state-error-primary:#d54941;
  --dsw-alias-scrollbar-bg-l2:#c6cdf5;--dsw-alias-scrollbar-hover-l2:#a9b2ec;
  --dsw-elevation-prominent:0 10px 30px rgba(31,35,41,.16);
  --dsw-elevation-stroke-color:#dfe4f2;--dsw-focus-ring-color:#4d6bfe;
  --dsh-scrollbar-thumb:#c6cdf5;--dsh-scrollbar-thumb-hover:#a9b2ec;
  --dsh-composer-model-text-display:block;--dsh-composer-model-icon-display:none;
  --dsh-frame-top-clearance:24px;--dsh-frame-leading-clearance:0px;
}
html,body{margin:0;height:100%;background:#e8eefb;font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif}
@supports (corner-shape: superellipse(1.5)) { *,*::before,*::after { corner-shape: superellipse(1.5); } }
.stage{position:relative;width:900px;height:620px}
.seat{position:absolute;left:470px;bottom:26px}
`;

function serialize(label) {
  const style = document.querySelector('style');
  const host = document.getElementById('host');
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>${label}</title>
<style>${tokens}</style></head><body><div class="stage"><div class="seat">${host.innerHTML}</div></div></body></html>`;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const assert = (condition, message) => { if (!condition) throw new Error(`picker check failed: ${message}`); };
const click = element => element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
const escape = element => element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

(async () => {
  dom.window.__ModuleLoader__ = loader;
  dom.window.eval(source);
  if (!registration) throw new Error('the picker registration was not captured');
  const host = document.getElementById('host');
  const root = createRoot(host);
  root.render(React.createElement(registration, {
    locked: false, available: true,
    directory: models.directoryFor('s').store,
    load: models.directoryFor('s').load,
    select: models.directoryFor('s').select,
  }));
  await wait(30);
  click(host.querySelector('.lmc-trigger'));
  await wait(30);
  assert(host.querySelector('.lmc-menu'), 'the trigger opens the menu');
  assert(!host.querySelector('.lmc-search'), 'the search field stays hidden until asked for');
  const rows = Array.from(host.querySelectorAll('.lmc-models .lmc-row'));
  assert(rows.length === 6, 'every model renders as a row');
  const flashRow = rows.find(row => row.textContent.includes('DeepSeek-Flash'));
  assert(flashRow.dataset.checked !== undefined, 'the current model row is marked');
  assert(flashRow.querySelectorAll('.lmc-dot').length === 3, 'effort levels render as inline dots');
  assert(flashRow.querySelectorAll('.lmc-dot[aria-checked=true]').length === 1, 'the current level is the checked dot');
  assert(!rows.find(row => row.textContent.includes('Ultimate')).querySelector('.lmc-dot'), 'a model without levels has no dots');
  fs.writeFileSync(path.join(__dirname, 'preview-picker.html'), serialize('picker'));

  click(host.querySelector('.lmc-search-toggle'));
  await wait(30);
  const search = host.querySelector('.lmc-search');
  assert(search, 'the toggle reveals the search field');
  assert(document.activeElement === search.querySelector('.lmc-search-input'), 'the revealed field takes focus');
  fs.writeFileSync(path.join(__dirname, 'preview-picker-search.html'), serialize('picker search'));

  escape(document.activeElement);
  await wait(30);
  assert(!host.querySelector('.lmc-search'), 'Escape collapses the search field');
  assert(host.querySelector('.lmc-menu'), 'collapsing the search keeps the menu open');
  escape(document.activeElement);
  await wait(30);
  assert(!host.querySelector('.lmc-menu'), 'Escape on the collapsed header closes the menu');

  click(host.querySelector('.lmc-trigger'));
  await wait(30);
  const targetModel = Array.from(host.querySelectorAll('.lmc-models .lmc-option'))
    .find(option => option.textContent.includes('Qwen4-Max'));
  assert(targetModel, 'the model rows render');
  click(targetModel);
  await wait(30);
  assert(!host.querySelector('.lmc-menu'), 'picking a model closes the card');
  assert(selections.at(-1).model === 'qwen4-max', 'the row selects its own model');
  assert(selections.at(-1).reasoningEffort === 'max', 'a plain model click keeps the highest supported level');

  click(host.querySelector('.lmc-trigger'));
  await wait(30);
  const lowDot = Array.from(host.querySelectorAll('.lmc-models .lmc-row'))
    .find(row => row.textContent.includes('DeepSeek-Flash'))
    .querySelectorAll('.lmc-dot')[0];
  click(lowDot);
  await wait(30);
  assert(!host.querySelector('.lmc-menu'), 'picking a dot closes the card');
  assert(selections.at(-1).model === 'deepseek-flash', 'the dot selects the row model');
  assert(selections.at(-1).reasoningEffort === 'low', 'the dot selects its own level');

  console.log('wrote preview-picker.html and preview-picker-search.html; behavior checks passed');
  root.unmount();
  dom.window.close();
})().catch(error => { console.error(error); process.exit(1); });
