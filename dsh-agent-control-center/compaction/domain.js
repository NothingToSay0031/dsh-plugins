// Compaction domain: declared budgets, request normalization, exact token math,
// and readback invariants. No filesystem, YAML formatting, or route policy.

const KNOWN_CONFIG_KEYS = new Set([
  'thresholdRatio',
  'headroomTokens',
  'maxTokens',
  'retainTokens',
  'modelPolicies',
]);

export class TargetError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'TargetError';
    this.code = details.code || 'agent-control-center/invalid';
    this.details = details;
  }
}

export function fail(message, details = {}) {
  throw new TargetError(message, details);
}

export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function integer(value, field, min = 0) {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!Number.isSafeInteger(number) || number < min) {
    fail(`${field} 必须是大于等于 ${min} 的整数，收到 ${JSON.stringify(value)}`, { field, value });
  }
  return number;
}

function ratio(value, field) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || number > 1) {
    fail(`${field} 必须是 (0, 1] 内的比例，收到 ${JSON.stringify(value)}`, { field, value });
  }
  return number;
}

function findEntry(docs, id) {
  const entry = docs.find(candidate => candidate && candidate.id === id);
  if (!entry) fail(`cordis.patch.yml 缺少条目 ${JSON.stringify(id)}`, { id });
  return entry;
}

function currentModels(docs) {
  const entry = findEntry(docs, 'llm-pi-ai');
  if (!isRecord(entry.config) || !isRecord(entry.config.providers)) {
    fail('llm-pi-ai 缺少 config.providers', { entry: 'llm-pi-ai' });
  }
  const models = [];
  for (const [providerName, providerConfig] of Object.entries(entry.config.providers)) {
    if (!isRecord(providerConfig) || !Array.isArray(providerConfig.models) || providerConfig.models.length === 0) continue;
    for (const [index, model] of providerConfig.models.entries()) {
      if (!isRecord(model)) {
        fail(`providers.${providerName}.models[${index}] 不是对象`, {
          entry: 'llm-pi-ai',
          provider: providerName,
          index,
        });
      }
      const modelId = typeof model.id === 'string' ? model.id.trim() : '';
      if (!modelId) {
        fail(`providers.${providerName}.models[${index}] 缺少 id`, {
          entry: 'llm-pi-ai',
          provider: providerName,
          index,
        });
      }
      const label = `llm-pi-ai ${providerName}/${modelId}`;
      // The normal output reservation is the cap the route declares: the model's
      // own `maxTokens`, else the route's `defaultMaxTokens`. pi-ai resolves a
      // model's output capability exactly that way (`entry.maxTokens ?? base ??
      // request.defaultMaxTokens`), so a model row written by a provider installer
      // that states only the route default still has a knowable reserve. Nothing
      // declared at either level leaves it unknowable, which stays fatal instead
      // of reserving zero and under-reporting the pressure budget.
      const namesModelMax = model.maxTokens !== undefined;
      const declaredMax = namesModelMax ? model.maxTokens : providerConfig.defaultMaxTokens;
      if (declaredMax === undefined) {
        fail(
          `${label} 没有声明 maxTokens，provider ${providerName} 也没有 defaultMaxTokens，`
          + '无法确定正常输出预留',
          { entry: 'llm-pi-ai', provider: providerName, model: modelId },
        );
      }
      models.push({
        provider: providerName,
        model: modelId,
        name: typeof model.name === 'string' && model.name.trim() ? model.name.trim() : modelId,
        window: integer(model.contextWindow, `${label} contextWindow`, 1),
        actualReserve: integer(
          declaredMax,
          namesModelMax ? `${label} maxTokens` : `${label} defaultMaxTokens`,
          0,
        ),
        // Which field the reserve was read from, so the page can name it and the
        // save path can explain that the row is not the one being written.
        reserveField: namesModelMax ? 'maxTokens' : 'defaultMaxTokens',
        // The levels this model accepts as `reasoningEffort`. `false` declares
        // a non-reasoning model, so no level can be configured for it.
        efforts: isRecord(model.reasoningEfforts) ? Object.keys(model.reasoningEfforts) : [],
      });
    }
  }
  if (models.length === 0) {
    fail('llm-pi-ai 的 config.providers 里没有任何带非空 models 的 provider', {
      entry: 'llm-pi-ai',
      providers: Object.keys(entry.config.providers),
    });
  }
  return models;
}

export function currentCompaction(docs, fallbackDocs = []) {
  // The generated preset rows live in the home layer; a profile that still
  // carries them is read as the fallback so the first save can migrate.
  const preset = docs.find(candidate => candidate && candidate.id === 'preset-standard')
    ?? fallbackDocs.find(candidate => candidate && candidate.id === 'preset-standard');
  if (!preset) {
    fail('缺少 preset-standard 覆盖：profile 层与 home 层都没有该条目', { id: 'preset-standard' });
  }
  if (!isRecord(preset.config) || !Array.isArray(preset.config.plugins)) {
    fail('preset-standard 缺少 config.plugins', { entry: 'preset-standard' });
  }
  const group = preset.config.plugins.find(candidate => candidate && candidate.id === 'compaction');
  if (!group) fail('preset-standard 的 config.plugins 缺少 compaction 组', { entry: 'preset-standard' });
  if (!Array.isArray(group.config)) {
    fail('preset-standard 的 compaction 组缺少 config 数组', { entry: 'preset-standard' });
  }
  const row = group.config.find(candidate => candidate && candidate.id === 'compaction-basic');
  if (!row) fail('preset-standard 的 compaction 组缺少 compaction-basic 行', { entry: 'preset-standard' });
  if (!isRecord(row.config)) {
    fail('compaction-basic 缺少 config 对象', { entry: 'preset-standard' });
  }
  return { preset, group, row, config: row.config };
}

function parsePolicies(config, field = 'compaction-basic.config.modelPolicies') {
  if (config.modelPolicies === undefined) return [];
  if (!Array.isArray(config.modelPolicies)) fail(`${field} 必须是数组`, { field });
  const policies = [];
  for (const [index, policy] of config.modelPolicies.entries()) {
    if (!isRecord(policy)) fail(`${field}[${index}] 不是对象`, { field, index });
    const provider = typeof policy.provider === 'string' ? policy.provider.trim() : '';
    const model = typeof policy.model === 'string' ? policy.model.trim() : '';
    if (!provider || !model) fail(`${field}[${index}] 缺少 provider 或 model`, { field, index });
    policies.push({
      provider,
      model,
      thresholdRatio: ratio(policy.thresholdRatio, `${field}[${index}].thresholdRatio`),
      // Absent means "the global cap applies". A row carrying its own number is
      // how the summarizer runs without a limit the plugin invented: the value
      // is that model's declared output cap.
      ...(policy.maxTokens === undefined
        ? {}
        : { maxTokens: integer(policy.maxTokens, `${field}[${index}].maxTokens`, 1) }),
    });
  }
  return policies;
}

export function policyKey(provider, model) {
  return `${provider}/${model}`;
}

export function effectivePoint(thresholdRatio, window, pressure) {
  return Math.floor(Math.min(window * thresholdRatio, pressure));
}

function pressureOf(model, headroom) {
  return model.window - model.actualReserve - headroom;
}

function reserveSource(model) {
  return model.reserveField === 'defaultMaxTokens'
    ? `llm-pi-ai:providers.${model.provider}.defaultMaxTokens`
    : `llm-pi-ai:providers.${model.provider}.models[${model.model}].maxTokens`;
}

export function buildSnapshotFromDocuments(docs, homeDocs, paths) {
  // Two files, two owners: the profile file holds what a person wrote (the
  // model table and the overlay row); the home layer holds what the plugin
  // generates (the preset rows). The home layer is applied last and wins.
  const models = currentModels(docs);
  const compaction = currentCompaction(homeDocs, docs);
  const config = compaction.config;
  const headroomTokens = integer(config.headroomTokens, 'compaction-basic.config.headroomTokens', 0);
  const retainTokens = integer(config.retainTokens, 'compaction-basic.config.retainTokens', 1);
  const summarizerMaxTokens = integer(config.maxTokens, 'compaction-basic.config.maxTokens', 1);
  const fallbackRatio = ratio(config.thresholdRatio, 'compaction-basic.config.thresholdRatio');
  const policies = parsePolicies(config);
  const policyByKey = new Map(policies.map(policy => [policyKey(policy.provider, policy.model), policy]));
  // "No limit of its own" needs no extra flag in the file: every managed policy
  // row carries the model's own output cap, so the page can tell that apart
  // from a number somebody typed. One row without it means the number is real.
  const ownMaxByKey = new Map(models.map(model => [policyKey(model.provider, model.model), model.actualReserve]));
  const managedPolicies = policies.filter(policy => ownMaxByKey.has(policyKey(policy.provider, policy.model)));
  const summarizerUnlimited = managedPolicies.length > 0 && managedPolicies.every((policy) => {
    const own = ownMaxByKey.get(policyKey(policy.provider, policy.model));
    return own !== undefined && policy.maxTokens === own;
  });
  const presentKeys = new Set(models.map(model => policyKey(model.provider, model.model)));
  const unmanagedPolicies = policies.filter(policy => !presentKeys.has(policyKey(policy.provider, policy.model)));

  const resolvedModels = models.map(model => {
    const pressure = pressureOf(model, headroomTokens);
    if (pressure <= 0) {
      fail(
        `${model.provider}/${model.model}: window ${model.window} - reserve ${model.actualReserve} - headroom ${headroomTokens} <= 0`,
        { model: model.model, provider: model.provider },
      );
    }
    const policy = policyByKey.get(policyKey(model.provider, model.model));
    const enabled = policy !== undefined;
    const thresholdRatio = enabled ? policy.thresholdRatio : fallbackRatio;
    const compactAtTokens = effectivePoint(thresholdRatio, model.window, pressure);
    return {
      ...model,
      enabled,
      thresholdRatio,
      compactAtTokens,
      reserveTokens: model.actualReserve,
      reserveSource: reserveSource(model),
    };
  });

  return {
    docs,
    homeDocs,
    compaction,
    config,
    models: resolvedModels,
    policies,
    unmanagedPolicies,
    global: {
      retainTokens,
      headroomTokens,
      summarizerMaxTokens,
      summarizerUnlimited,
      fallbackRatio,
    },
    paths,
  };
}

export function selectedPresetIds(body, options) {
  const sources = Array.isArray(options.presets) ? options.presets : [];
  const known = new Set(sources.map(preset => preset.id).filter(Boolean));
  const requested = Array.isArray(body.presets) && body.presets.length > 0
    ? body.presets
    : (known.size > 0 ? [...known] : ['standard']);
  const selected = [];
  for (const raw of requested) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id) fail('presets 中的预设 id 不能为空');
    if (known.size > 0 && !known.has(id)) fail(`未知 Agent 预设：${id}`);
    if (known.size === 0 && id !== 'standard') {
      fail(`当前 Host 无法读取预设 ${id}；只支持 standard`, { preset: id });
    }
    if (!selected.includes(id)) selected.push(id);
  }
  if (selected.length === 0) fail('至少选择一个 Agent 预设');
  return selected;
}

function presetConfig(docs, presetId) {
  const entry = docs.find(row => row && row.id === `preset-${presetId}`);
  if (!entry) fail(`patch 中缺少 preset-${presetId} 覆盖`);
  const plugins = entry.config?.plugins;
  if (!Array.isArray(plugins)) fail(`preset-${presetId} 缺少 config.plugins`);
  const group = plugins.find(row => row && row.id === 'compaction');
  if (!group) fail(`preset-${presetId} 缺少 compaction 组`);
  if (!Array.isArray(group.config)) fail(`preset-${presetId} 的 compaction 组缺少 config`);
  const basic = group.config.find(row => row && row.id === 'compaction-basic');
  if (!basic || !isRecord(basic.config)) fail(`preset-${presetId} 缺少 compaction-basic.config`);
  const pruner = group.config.find(row => row && row.id === 'tool-result-pruner');
  return { basic: basic.config, pruner };
}

export function verifyPresetConfigs(docs, selected, normalized, snapshot) {
  const modelByKey = new Map(snapshot.models.map(model => [policyKey(model.provider, model.model), model]));
  for (const presetId of selected) {
    const { basic, pruner } = presetConfig(docs, presetId);
    if (pruner && pruner.disabled !== true) {
      fail(`preset-${presetId}: tool-result-pruner 未关闭`, {
        code: 'agent-control-center/pruner-enabled',
        preset: presetId,
      });
    }
    const policies = parsePolicies(basic, `preset-${presetId}.compaction-basic.modelPolicies`);
    for (const policy of policies) {
      const key = policyKey(policy.provider, policy.model);
      if (!modelByKey.has(key)) {
        fail(`preset-${presetId}: 已移除模型 ${key} 的陈旧 policy 未清理`, {
          code: 'agent-control-center/stale-policy',
          preset: presetId,
          policy: key,
        });
      }
    }
    const policyByKey = new Map(policies.map(policy => [policyKey(policy.provider, policy.model), policy]));
    for (const row of normalized.rows) {
      if (!row.enabled) continue;
      const model = modelByKey.get(policyKey(row.provider, row.model));
      const policy = policyByKey.get(policyKey(row.provider, row.model));
      if (!policy) fail(`preset-${presetId}: ${row.provider}/${row.model} 缺少 policy`, {
        code: 'agent-control-center/readback-mismatch',
        preset: presetId,
      });
      const pressure = model.window - model.actualReserve - normalized.headroomTokens;
      const actual = effectivePoint(policy.thresholdRatio, model.window, pressure);
      if (actual !== row.compactAtTokens) {
        fail(`preset-${presetId}: ${row.provider}/${row.model} 实际落点 ${actual}，目标 ${row.compactAtTokens}`, {
          code: 'agent-control-center/readback-mismatch',
          preset: presetId,
          target: row.compactAtTokens,
          actual,
        });
      }
      if (normalized.summarizerUnlimited && policy.maxTokens !== model.actualReserve) {
        fail(`preset-${presetId}: ${row.provider}/${row.model} 的压缩输出上限回读为 ${policy.maxTokens}，应为模型自身 ${model.actualReserve}`, {
          code: 'agent-control-center/readback-mismatch',
          preset: presetId,
          actual: policy.maxTokens,
          expected: model.actualReserve,
        });
      }
    }
    if (basic.retainTokens !== normalized.retainTokens
      || basic.headroomTokens !== normalized.headroomTokens
      || basic.maxTokens !== normalized.summarizerMaxTokens) {
      fail(`preset-${presetId}: 全局值回读不一致`, {
        code: 'agent-control-center/readback-mismatch',
        preset: presetId,
      });
    }
  }
}

export function normalizeRequest(body, snapshot) {
  if (!isRecord(body)) fail('SAVE 请求体必须是 JSON 对象');
  if (!Array.isArray(body.models)) fail('SAVE 请求体缺少 models 数组');
  const modelKeys = new Set(snapshot.models.map(model => policyKey(model.provider, model.model)));
  const rowsByKey = new Map();
  for (const [index, row] of body.models.entries()) {
    if (!isRecord(row)) fail(`models[${index}] 不是对象`);
    const provider = typeof row.provider === 'string' ? row.provider.trim() : '';
    const model = typeof row.model === 'string' ? row.model.trim() : '';
    const key = policyKey(provider, model);
    if (!modelKeys.has(key)) {
      fail(`models[${index}] 不在当前 llm-pi-ai 的模型清单中：${key}`);
    }
    if (rowsByKey.has(key)) fail(`models[${index}] 重复：${key}`);
    if (typeof row.enabled !== 'boolean') fail(`models[${index}] 的 enabled 必须是布尔值`);
    rowsByKey.set(key, {
      provider,
      model,
      enabled: row.enabled,
      compactAtTokens: row.compactAtTokens,
      reserveTokens: row.reserveTokens,
    });
  }

  const headroomTokens = body.headroomTokens === undefined
    ? snapshot.global.headroomTokens
    : integer(body.headroomTokens, 'headroomTokens', 0);
  const retainTokens = body.retainTokens === undefined
    ? snapshot.global.retainTokens
    : integer(body.retainTokens, 'retainTokens', 1);
  const summarizerUnlimited = body.summarizerMaxTokens === 'model' || body.summarizerUnlimited === true;
  const requestedSummarizerMaxTokens = body.summarizerMaxTokens === undefined
    ? snapshot.global.summarizerMaxTokens
    : summarizerUnlimited
      ? undefined
      : integer(body.summarizerMaxTokens, 'summarizerMaxTokens', 1);

  const rows = [];
  const reserveNotes = [];
  for (const model of snapshot.models) {
    const key = policyKey(model.provider, model.model);
    const input = rowsByKey.get(key) || {
      enabled: model.enabled,
      compactAtTokens: model.compactAtTokens,
      reserveTokens: model.actualReserve,
    };
    const reserveTokens = input.reserveTokens === undefined
      ? model.actualReserve
      : integer(input.reserveTokens, `${key} reserveTokens`, 0);
    const actualPressure = pressureOf(model, headroomTokens);
    const requestedPressure = model.window - reserveTokens - headroomTokens;
    if (actualPressure <= 0) {
      fail(
        `${key}: window ${model.window} - actual reserve ${model.actualReserve} - headroom ${headroomTokens} = ${actualPressure}，无法压缩`,
        { model: model.model, provider: model.provider, window: model.window, reserve: model.actualReserve, headroom: headroomTokens },
      );
    }
    if (requestedPressure <= 0) {
      fail(
        `${key}: window ${model.window} - requested reserve ${reserveTokens} - headroom ${headroomTokens} = ${requestedPressure}，无法压缩`,
        { model: model.model, provider: model.provider, window: model.window, reserve: reserveTokens, headroom: headroomTokens },
      );
    }

    let target;
    if (input.enabled) {
      target = integer(input.compactAtTokens, `${key} compactAtTokens`, 1);
    } else {
      target = effectivePoint(snapshot.global.fallbackRatio, model.window, actualPressure);
    }

    if (target > actualPressure) {
      fail(
        `${key}: 压缩点 ${target} > window ${model.window} - actual reserve ${model.actualReserve} - headroom ${headroomTokens} = ${actualPressure}`,
        {
          model: model.model,
          provider: model.provider,
          window: model.window,
          reserve: model.actualReserve,
          requestedReserve: reserveTokens,
          headroom: headroomTokens,
          target,
          actualPressure,
          requestedPressure,
        },
      );
    }
    if (target > requestedPressure) {
      fail(
        `${key}: 压缩点 ${target} > window ${model.window} - requested reserve ${reserveTokens} - headroom ${headroomTokens} = ${requestedPressure}`,
        {
          model: model.model,
          provider: model.provider,
          window: model.window,
          reserve: reserveTokens,
          actualReserve: model.actualReserve,
          headroom: headroomTokens,
          target,
          actualPressure,
          requestedPressure,
        },
      );
    }
    if (retainTokens >= target) {
      fail(
        `${key}: retainTokens ${retainTokens} >= 压缩点 ${target}（window ${model.window}, reserve ${model.actualReserve}, headroom ${headroomTokens}）`,
        {
          model: model.model,
          provider: model.provider,
          window: model.window,
          reserve: model.actualReserve,
          headroom: headroomTokens,
          retainTokens,
          target,
        },
      );
    }

    const thresholdRatio = input.enabled
      ? ratioForPoint(target, model.window, actualPressure)
      : null;
    if (reserveTokens !== model.actualReserve) {
      reserveNotes.push(
        `${key}: 预留值 ${reserveTokens} 仅用于本次校验；实际生效值来自 ${reserveSource(model)} = ${model.actualReserve}，本次不会写入该行。`,
      );
    }
    rows.push({
      provider: model.provider,
      model: model.model,
      window: model.window,
      enabled: input.enabled,
      compactAtTokens: target,
      thresholdRatio,
      reserveTokens,
      actualReserve: model.actualReserve,
      ownMaxTokens: model.actualReserve,
      reserveSource: reserveSource(model),
      retainTokens,
    });
  }

  for (const key of rowsByKey.keys()) {
    if (!modelKeys.has(key)) fail(`models 中的模型不在当前清单：${key}`);
  }

  const enabledRows = rows.filter(row => row.enabled);
  if (summarizerUnlimited && enabledRows.length === 0) {
    fail('summarizerMaxTokens = model 需要至少启用一个模型', { field: 'summarizerMaxTokens' });
  }
  // Without a cap of its own the summarizer gets the model's declared output
  // ceiling. The global value is the smallest ceiling in the whole table — not
  // just the enabled rows — so a model the page does not manage can never be
  // handed more than its own limit by the fallback.
  const capRows = rows.filter(row => Number.isInteger(row.ownMaxTokens) && row.ownMaxTokens > 0);
  if (summarizerUnlimited && capRows.length === 0) {
    fail('模型清单里没有声明输出上限（maxTokens 或 defaultMaxTokens）的模型，无法用模型自己的输出上限', { field: 'summarizerMaxTokens' });
  }
  const summarizerMaxTokens = summarizerUnlimited
    ? Math.min(...capRows.map(row => row.ownMaxTokens))
    : requestedSummarizerMaxTokens;

  return {
    rows,
    headroomTokens,
    retainTokens,
    summarizerMaxTokens,
    summarizerUnlimited,
    reserveNotes,
  };
}

// Pick a ratio whose effective floor is exactly the requested token target.
// A plain point/window value can floor one token low because of binary floating
// point; the small upward correction is checked again after rounding.
export function ratioForPoint(point, window, pressure) {
  let candidate = point / window;
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const landed = Math.floor(Math.min(window * candidate, pressure));
    if (landed === point) {
      for (const digits of [6, 9, 12]) {
        const rounded = Number(candidate.toFixed(digits));
        if (Number.isFinite(rounded) && Math.floor(Math.min(window * rounded, pressure)) === point) {
          return rounded;
        }
      }
      return candidate;
    }
    candidate += (point - landed) / window;
  }
  fail(`无法为 ${point} token 找到精确的 thresholdRatio（window ${window}）`, {
    point,
    window,
    pressure,
  });
}

export function buildNextConfig(snapshot, normalized) {
  const policies = normalized.rows
    .filter(row => row.enabled)
    .map(row => ({
      provider: row.provider,
      model: row.model,
      thresholdRatio: row.thresholdRatio,
      ...(normalized.summarizerUnlimited ? { maxTokens: row.ownMaxTokens } : {}),
    }));
  const unknown = {};
  for (const [key, value] of Object.entries(snapshot.config)) {
    if (!KNOWN_CONFIG_KEYS.has(key)) unknown[key] = value;
  }
  return {
    thresholdRatio: snapshot.global.fallbackRatio,
    headroomTokens: normalized.headroomTokens,
    maxTokens: normalized.summarizerMaxTokens,
    retainTokens: normalized.retainTokens,
    modelPolicies: policies,
    ...unknown,
  };
}

export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) {
    const result = {};
    for (const key of Object.keys(value).sort()) result[key] = canonical(value[key]);
    return result;
  }
  return value;
}

export function verifySnapshot(snapshot, normalized, label) {
  if (snapshot.global.summarizerUnlimited !== normalized.summarizerUnlimited) {
    fail(`${label}: 压缩输出上限的"不单独限制"模式回读为 ${snapshot.global.summarizerUnlimited}，期望 ${normalized.summarizerUnlimited}`, {
      code: 'agent-control-center/readback-mismatch',
      expected: normalized.summarizerUnlimited,
      actual: snapshot.global.summarizerUnlimited,
    });
  }
  if (snapshot.global.retainTokens !== normalized.retainTokens
    || snapshot.global.headroomTokens !== normalized.headroomTokens
    || snapshot.global.summarizerMaxTokens !== normalized.summarizerMaxTokens) {
    fail(`${label}: 全局配置回读不一致`, {
      code: 'agent-control-center/readback-mismatch',
      expected: {
        retainTokens: normalized.retainTokens,
        headroomTokens: normalized.headroomTokens,
        summarizerMaxTokens: normalized.summarizerMaxTokens,
      },
      actual: snapshot.global,
    });
  }
  const byKey = new Map(snapshot.models.map(model => [policyKey(model.provider, model.model), model]));
  for (const row of normalized.rows) {
    const key = policyKey(row.provider, row.model);
    const actual = byKey.get(key);
    if (!actual) fail(`${label}: ${key} 回读时消失`, { code: 'agent-control-center/readback-mismatch', key });
    if (actual.enabled !== row.enabled) {
      fail(`${label}: ${key} 的 policy 状态回读为 ${actual.enabled}，期望 ${row.enabled}`, {
        code: 'agent-control-center/readback-mismatch',
        key,
      });
    }
    if (actual.compactAtTokens !== row.compactAtTokens) {
      fail(`${label}: ${key} 实际落点 ${actual.compactAtTokens}，目标 ${row.compactAtTokens}`, {
        code: 'agent-control-center/readback-mismatch',
        key,
        target: row.compactAtTokens,
        actual: actual.compactAtTokens,
      });
    }
    if (actual.actualReserve !== row.actualReserve) {
      fail(`${label}: ${key} 实际 maxTokens 回读为 ${actual.actualReserve}，期望 ${row.actualReserve}`, {
        code: 'agent-control-center/readback-mismatch',
        key,
      });
    }
  }
  return true;
}

export function sameSemantic(snapshot, normalized) {
  // Even when every visible setting matches, a save must rewrite stale rows
  // for models that disappeared from llm-pi-ai.
  if (snapshot.unmanagedPolicies.length > 0) return false;
  if (snapshot.global.retainTokens !== normalized.retainTokens
    || snapshot.global.headroomTokens !== normalized.headroomTokens
    || snapshot.global.summarizerMaxTokens !== normalized.summarizerMaxTokens) {
    return false;
  }
  if (snapshot.models.length !== normalized.rows.length) return false;
  const byKey = new Map(normalized.rows.map(row => [policyKey(row.provider, row.model), row]));
  for (const model of snapshot.models) {
    const row = byKey.get(policyKey(model.provider, model.model));
    if (!row) return false;
    if (row.enabled !== model.enabled) return false;
    if (row.compactAtTokens !== model.compactAtTokens) return false;
  }
  return true;
}

export function publicApplyResult({ changed, patchPath, backupPath, snapshot, normalized, actualByKey, presets = [], drift = [] }) {
  return {
    ok: true,
    changed,
    patchPath,
    backupPath,
    presets,
    // The customisations the rewrite dropped because the request declared them
    // disposable. Every other save refuses to write while they are undeclared.
    drift,
    // The home patch is watched by HMR and recomposed live, so no client
    // restart is needed. A preset revision is fixed when a session is created
    // (and a child joins its parent's exact revision), so the new values reach
    // new sessions right away; existing sessions keep the settings they
    // started with.
    restartRequired: false,
    restartNotice: '无需重启客户端，新建会话即可生效；已有会话沿用创建时的预设设置',
    global: {
      retainTokens: normalized.retainTokens,
      headroomTokens: normalized.headroomTokens,
      summarizerMaxTokens: normalized.summarizerMaxTokens,
      summarizerUnlimited: normalized.summarizerUnlimited,
    },
    models: normalized.rows.map(row => {
      const key = policyKey(row.provider, row.model);
      const actual = actualByKey.get(key);
      return {
        provider: row.provider,
        model: row.model,
        window: row.window,
        enabled: row.enabled,
        targetTokens: row.compactAtTokens,
        actualTokens: actual ? actual.compactAtTokens : row.compactAtTokens,
        thresholdRatio: row.thresholdRatio,
        reserveTokens: row.reserveTokens,
        actualReserve: row.actualReserve,
        reserveSource: row.reserveSource,
        retainTokens: row.retainTokens,
      };
    }),
    reserveNotes: normalized.reserveNotes,
  };
}
