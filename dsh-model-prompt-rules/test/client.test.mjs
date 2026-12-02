/**
 * Client-half smoke test.
 *
 * The bundle is a plain script that hands one factory to the Harness module loader,
 * so it can be loaded here with stubs for React and the Client primitives it borrows:
 * this proves the module evaluates, `apply` wires the page slot and the More-menu row,
 * the row selects the page and closes the menu, and the first paint runs. It does not
 * prove how the page looks — only that it renders at all.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

/** Every `window.__ModuleLoader__.load` call the bundle makes. */
const registrations = [];
globalThis.window = {
  __ModuleLoader__: {
    load(spec) {
      registrations.push(spec);
    },
  },
};

/** Just enough React to run one render pass of a component that only uses hooks. */
const react = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useCallback: callback => callback,
  useRef: value => ({ current: value }),
  useMemo: compute => compute(),
};

/** The one Client primitive the bundle imports. */
const primitives = { MenuItemButton: function MenuItemButton() {} };

await import('../client.js');

/** Drive `apply` and hand back the slot registrations it made. */
function mountClient(options = {}) {
  const slots = [];
  const client = registrations[0].factory(spec => (spec === '@deepseek-ai/dsh-client-ui-primitives' ? primitives : react));
  const selected = [];
  const ctx = {
    effect(body) {
      body();
    },
    locale: {
      register: () => () => {},
      bind: () => key => key,
    },
    slots: {
      inject: (name, callback) => callback(),
      register: (spec, component) => {
        slots.push({ spec, component });
        return () => {};
      },
    },
    // The layout service the More row talks to; a missing one must not break the row.
    ...(options.layout === false ? {} : {
      layout: {
        panelInfo: { getSnapshot: () => ({ activePanelId: options.activePanelId ?? null }) },
        selectPanel: id => selected.push(id),
      },
    }),
  };
  client.apply(ctx);
  return { client, slots, selected };
}

const moreRowOf = slots => slots.find(entry => entry.spec.name === 'sidebar.panellist.actions');

test('the bundle registers one factory under the package name', () => {
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].id, '@local/dsh-model-prompt-rules');
  assert.equal(typeof registrations[0].factory, 'function');
});

test('apply wires the page slot and one More-menu row', () => {
  const { client, slots } = mountClient();
  assert.deepEqual(client.inject, ['slots', 'locale', 'layout']);
  const main = slots.find(entry => entry.spec.name === 'main');
  const more = moreRowOf(slots);
  assert.equal(main.spec.key, 'model-prompt-rules');
  assert.equal(more.spec.id, 'model-prompt-rules');
  // A negative order keeps the row above the plugin rows that follow it (-5, 0),
  // which is where the other model plugins live.
  assert.ok(more.spec.order < 0 && more.spec.order > -10, `order ${more.spec.order} should sit between 代理调度台 (-10) and 材质 (-5)`);
  // No sidebar row: the entry point belongs in the panel list's More menu.
  assert.equal(slots.some(entry => entry.spec.name === 'sidebar.panellist'), false);
});

test('the panel paints before any data arrives', () => {
  const { slots } = mountClient();
  const main = slots.find(entry => entry.spec.name === 'main');
  // The runtime renders the slot, then the slot renders the page component.
  const element = main.component();
  const tree = element.type(element.props);
  assert.equal(tree.type, 'div');
});

test('the More row is a built-in menu row that opens the page', () => {
  const { slots, selected } = mountClient();
  const more = moreRowOf(slots);
  let dismissed = 0;
  const row = more.component({ onDismiss: () => { dismissed += 1; } });
  assert.equal(row.type, primitives.MenuItemButton);
  assert.equal(row.props.icon.props.size, 16);
  assert.equal(row.props.current, false);
  assert.deepEqual(row.children, ['panel']);
  row.props.onSelect();
  assert.equal(dismissed, 1);
  // Without onOpen from the region, the row still selects the panel through layout.
  assert.deepEqual(selected, ['model-prompt-rules']);
});

test('the row marks itself current when the layout already shows the page', () => {
  const { slots } = mountClient({ activePanelId: 'model-prompt-rules' });
  const row = moreRowOf(slots).component({ onDismiss: () => {} });
  assert.equal(row.props.current, true);
});

test('the row selects through layout instead of the region onOpen', () => {
  // The region resolves onOpen(id) against sidebar.panellist registrations, and this
  // panel registers nothing there; relying on it left the click doing nothing.
  const { slots, selected } = mountClient();
  const opened = [];
  const row = moreRowOf(slots).component({ onOpen: id => opened.push(id), onDismiss: () => {} });
  row.props.onSelect();
  assert.deepEqual(opened, []);
  assert.deepEqual(selected, ['model-prompt-rules']);
});

test('the row survives a host without a layout service', () => {
  const { slots } = mountClient({ layout: false });
  const row = moreRowOf(slots).component({ onDismiss: () => {} });
  assert.equal(row.props.current, false);
  assert.doesNotThrow(() => row.props.onSelect());
});
