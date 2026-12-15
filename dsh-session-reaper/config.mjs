/** Dependency-free Config validation; serialized values remain user-owned. */
import { DEFAULT_TYPES } from './budget.mjs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

export const DEFAULTS = Object.freeze({
  enabled: true, dryRun: true, configVersion: 0, intervalMs: 30000, triggerMB: 64,
  keepLastEvents: 2000, keepLastMB: 48, floorMaxEvents: 20000,
  globalResidentMB: 384, globalTargetRatio: 0.8,
  coldAfterMs: 300000, coldKeepLastEvents: 256, coldKeepLastMB: 4,
  hotWindowMs: 120000, dropDerived: true,
  sliceBudgetMs: 8, eventsPerSlice: 128, indexBudgetMs: 8,
  indexSlicesPerSession: 24, indexBuildsPerTick: 2, maxCycleWorkMs: 500,
  maxReapSessionsPerCycle: 8, maxReapMBPerCycle: 64,
  indexCacheSize: 64, indexCacheMB: 64, indexCacheDir: '',
  hydrationCacheSize: 256, hydrationCacheMB: 64,
  pressureMB: 3200, forkHeadroomMB: 512, types: DEFAULT_TYPES,
  logFile: '', lazyLogFile: '', lazyOpen: false,
  lazyOpenHeadroomMB: 1024, lazyOpenMinMB: 16, lazyOpenBudgetMs: 8,
});
const LIMITS = {
  configVersion: [0, 1], maxCycleWorkMs: [20, 5000], intervalMs: [2000, 3600000], triggerMB: [0, 1048576], keepLastEvents: [0, 1000000],
  keepLastMB: [0, 1048576], floorMaxEvents: [0, 1000000], globalResidentMB: [0, 1048576],
  globalTargetRatio: [0.1, 0.99, true], coldAfterMs: [0, 86400000], coldKeepLastEvents: [1, 1000000],
  coldKeepLastMB: [0, 1048576], hotWindowMs: [0, 86400000], sliceBudgetMs: [1, 20],
  eventsPerSlice: [1, 1024], indexBudgetMs: [1, 1000], indexSlicesPerSession: [1, 64],
  indexBuildsPerTick: [0, 64], maxReapSessionsPerCycle: [1, 256], maxReapMBPerCycle: [1, 1024],
  indexCacheSize: [1, 256], indexCacheMB: [1, 1024], hydrationCacheSize: [8, 4096],
  hydrationCacheMB: [4, 1024], pressureMB: [64, 1048576], forkHeadroomMB: [64, 1048576], lazyOpenHeadroomMB: [0, 1048576],
  lazyOpenMinMB: [1, 1048576], lazyOpenBudgetMs: [1, 1000],
};

export function normalizeConfig(raw) {
  if (raw === null || raw === undefined) raw = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('session-reaper config must be an object');
  const config = { ...DEFAULTS, types: [...DEFAULT_TYPES] };
  for (const [key, initial] of Object.entries(DEFAULTS)) {
    if (raw[key] === undefined) continue;
    const value = raw[key];
    if (LIMITS[key]) {
      const [min, max, fractional] = LIMITS[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max
        || (!fractional && !Number.isSafeInteger(value))) throw new TypeError(`session-reaper ${key} must be ${fractional ? 'a number' : 'an integer'} in ${min}..${max}`);
    } else if (key === 'types') {
      if (value !== '*' && (!Array.isArray(value) || value.length === 0 || !value.every(item => typeof item === 'string' && item.length > 0))) throw new TypeError('session-reaper types must be * or a nonempty string array');
    } else if (typeof value !== typeof initial) throw new TypeError(`session-reaper ${key} must be ${typeof initial}`);
    config[key] = value;
  }
  if (config.coldKeepLastEvents > config.keepLastEvents && config.keepLastEvents > 0) throw new TypeError('coldKeepLastEvents must not exceed keepLastEvents');
  if (config.keepLastMB > 0 && config.coldKeepLastMB > config.keepLastMB) throw new TypeError('coldKeepLastMB must not exceed keepLastMB');
  const ignoredKeys = [...new Set([
    ...Object.keys(raw).filter(key => !Object.hasOwn(DEFAULTS, key) && key !== 'ignoredKeys'),
    ...(Array.isArray(raw.ignoredKeys) ? raw.ignoredKeys.filter(key => typeof key === 'string') : []),
  ])];
  if (ignoredKeys.length) config.ignoredKeys = ignoredKeys;
  return config;
}

/** User-authorized v0.10 migration; preserve their windows, types and file paths. */
export function upgradedConfig(raw) {
  const next = { ...raw };
  for (const key of ['mode', 'gcEvery', 'evictObservationCache', 'snapshotMinMB', 'snapshotPath',
    'probe', 'probeSession', 'probeAgents', 'probeGlobal', 'probeFold', 'measureDerived', 'minStringLen', 'ignoredKeys']) delete next[key];
  return { ...next, configVersion: 1, globalResidentMB: 384, globalTargetRatio: 0.8,
    coldAfterMs: 300000, coldKeepLastEvents: 256, coldKeepLastMB: 4, dropDerived: true,
    sliceBudgetMs: 8, eventsPerSlice: 128, indexBudgetMs: 8, indexSlicesPerSession: 24,
    maxCycleWorkMs: 500, maxReapSessionsPerCycle: 8, maxReapMBPerCycle: 64,
    indexCacheSize: 64, indexCacheMB: 64, lazyOpen: false };
}

const standardConfig = Object.freeze({
  '~standard': Object.freeze({ version: 1, vendor: 'dsh-session-reaper', validate(raw) {
    try { return { value: normalizeConfig(raw) }; }
    catch (error) { return { issues: [{ message: String(error.message), path: [] }] }; }
  } }),
});

/** Native Host schema keeps settings discoverable; ordinary Node tests retain the same validator. */
function nativeConfig() {
  try {
    const anchor = process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, 'package.json') : import.meta.url;
    const module = createRequire(anchor)('@deepseek-ai/schemastery');
    const z = module.default ?? module;
    const fields = {};
    for (const [key, value] of Object.entries(DEFAULTS)) {
      let field;
      if (LIMITS[key]) {
        const [min, max, fractional] = LIMITS[key];
        field = fractional ? z.number() : z.natural();
        field = field.min(min).max(max);
      } else if (key === 'types') field = z.union([z.const('*'), z.array(z.string().min(1)).min(1)]);
      else field = typeof value === 'boolean' ? z.boolean() : z.string();
      fields[key] = field.default(value);
    }
    return z.object(fields).default({});
  } catch { return standardConfig; }
}
export const Config = nativeConfig();
