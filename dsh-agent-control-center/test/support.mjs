import { initialCompactionRecord } from '../compaction/settings-store.js';

export const FIXTURE_MODEL = {
  provider: 'demo',
  model: 'model-a',
  contextWindow: 1000000,
  maxTokens: 128000,
};

export const PROFILE_PATCH_TEXT = `- id: llm-pi-ai
  config:
    providers:
      demo:
        models:
          - id: model-a
            contextWindow: 1000000
            maxTokens: 128000
`;

export function upstreamPreset(id, {
  order = 1,
  name = `${id} preset`,
  description = `${id} preset description`,
  withPruner = true,
  compactionConfig,
  disabled = true,
  extraPlugins = [],
} = {}) {
  return {
    id,
    rowId: `preset-${id}`,
    disabled,
    config: {
      id,
      name,
      description,
      order,
      plugins: [
        {
          id: 'compaction',
          name: 'cordis:group',
          group: true,
          config: [
            {
              id: 'compaction-basic',
              name: '@deepseek-ai/dsh-compaction-basic',
              ...(compactionConfig === undefined ? {} : { config: structuredClone(compactionConfig) }),
            },
            ...(withPruner
              ? [{
                id: 'tool-result-pruner',
                name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
                config: { thresholdChars: 8192, headChars: 4096, tailChars: 1024 },
              }]
              : []),
          ],
        },
        {
          id: 'delegation',
          name: 'cordis:group',
          group: true,
          config: [
            {
              id: 'tool-subagent',
              name: '@deepseek-ai/dsh-tool-subagent',
              config: {
                provider: 'spawn',
                toolName: 'subagent',
                modelSelection: true,
                modelDiscovery: true,
              },
            },
          ],
        },
        ...structuredClone(extraPlugins),
      ],
    },
  };
}

const DEFAULTS = {
  standard: { order: 1, withPruner: true },
  chat: { order: 2, withPruner: false },
  ptc: { order: 3, withPruner: true },
  minimal: { order: 4, withPruner: false },
  cordis: { order: 5, withPruner: true },
};

export function upstreamPresets(options = {}) {
  return Object.entries(DEFAULTS).map(([id, defaults]) => upstreamPreset(id, {
    ...defaults,
    ...(options[id] ?? {}),
  }));
}

export function editorConfiguration(presets) {
  return presets.map(preset => ({
    entry: { options: { id: preset.rowId }, disabled: preset.disabled },
    inherited: preset.config,
  }));
}

export function createFakePresetService({ defaultId = 'standard' } = {}) {
  const definitions = new Map();
  const calls = [];
  return {
    definitions,
    calls,
    async register(definition) {
      if (definitions.has(definition.id)) {
        throw new Error(`Duplicate agent preset: ${definition.id}`);
      }
      const value = structuredClone(definition);
      definitions.set(definition.id, value);
      calls.push(['register', definition.id]);
      return async () => {
        if (definitions.get(definition.id) === value) {
          definitions.delete(definition.id);
          calls.push(['dispose', definition.id]);
        }
      };
    },
    async list() {
      return [...definitions.values()].map(definition => ({
        id: definition.id,
        ...(definition.name === undefined ? {} : { name: definition.name }),
        ...(definition.description === undefined ? {} : { description: definition.description }),
        ...(definition.order === undefined ? {} : { order: definition.order }),
      }));
    },
    async resolve() {
      return { id: defaultId };
    },
  };
}

export function createFakeCompactionStore(initial = initialCompactionRecord()) {
  let value = structuredClone(initial);
  let writes = 0;
  return {
    get: () => structuredClone(value),
    set: async next => {
      writes += 1;
      value = structuredClone(next);
    },
    close: async () => {},
    writes: () => writes,
  };
}

export function createMemoryStorageDomain() {
  const values = new Map();
  function handleFor(name) {
    return {
      global: {
        get: () => structuredClone(values.get(name)),
        set: async next => {
          values.set(name, structuredClone(next));
        },
      },
      close: async () => {},
    };
  }
  return {
    values,
    get: name => (values.has(name) ? handleFor(name) : undefined),
    async open(spec) {
      if (!values.has(spec.name)) values.set(spec.name, structuredClone(spec.global.initial));
      return handleFor(spec.name);
    },
  };
}
