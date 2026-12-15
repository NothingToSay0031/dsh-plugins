import { isDeepStrictEqual } from 'node:util';

// Pure, explicit-save migration. Only known implementations are managed;
// custom modules keep their identity even when they reuse a familiar row id.
export const ROUTING_TOOL_MODULE = '@local/dsh-agent-control-center/tool';
export const NATIVE_TOOL_MODULE = '@deepseek-ai/dsh-tool-subagent';
const managedModules = new Set([NATIVE_TOOL_MODULE, ROUTING_TOOL_MODULE]);
export const isManagedDelegationModule = name => managedModules.has(name);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const parentIds = ['tool-subagent', 'tool-subagent-fork'];

function companionParent(row) {
  if (row.name !== ROUTING_TOOL_MODULE || typeof row.id !== 'string') return undefined;
  return parentIds.find(id => row.id === `${id}-agent-control-center`
    || new RegExp(`^${id}-agent-control-center-\\d+$`).test(row.id));
}

function migrateConfig(config) {
  if (!isRecord(config)) return config;
  const next = structuredClone(config);
  if (/^subagent(?:_fork)?_routed(?:_\d+)?$/.test(next.toolName)) next.toolName = next.toolName.replace(/_routed(?:_\d+)?$/, '');
  delete next.discoveryToolName;
  if (next.modelSelection === undefined && typeof next.modelSelectionSettings === 'boolean') next.modelSelection = next.modelSelectionSettings;
  delete next.modelSelectionSettings;
  return next;
}

function visit(rows) {
  if (!Array.isArray(rows)) return rows;
  const byId = new Map(rows.filter(isRecord).map(row => [row.id, row]));
  const companions = new Map();
  for (const row of rows.filter(isRecord)) {
    const id = companionParent(row);
    if (id && isManagedDelegationModule(byId.get(id)?.name)) {
      if (companions.has(id)) throw new Error(`Multiple routing entries for ${id}; consolidate their configuration before saving.`);
      companions.set(id, row);
    }
  }
  const result = [];
  for (const original of rows) {
    if (!isRecord(original)) { result.push(original); continue; }
    const parentId = companionParent(original);
    if (parentId && companions.has(parentId)) continue;
    const row = structuredClone(original);
    if (row.group === true) row.config = visit(row.config);
    else if (Array.isArray(row.config?.plugins)) row.config.plugins = visit(row.config.plugins);
    if (isManagedDelegationModule(row.name)) {
      const legacy = row.name === ROUTING_TOOL_MODULE;
      row.name = ROUTING_TOOL_MODULE;
      // Ordinary native rows change module only. No native configuration
      // defaults (especially Fork's modelSelection:false) are materialized.
      if (row.config !== undefined && (legacy || /^subagent(?:_fork)?_routed(?:_\d+)?$/.test(row.config?.toolName))) row.config = migrateConfig(row.config);
      const companion = companions.get(row.id);
      if (companion) {
        for (const [key, value] of Object.entries(companion)) {
          if (!['id', 'name', 'config'].includes(key) && !isDeepStrictEqual(row[key], value)) {
            throw new Error(`Routing entry ${companion.id} has a separate ${key} setting; resolve it before saving.`);
          }
        }
        const extra = migrateConfig(companion.config) ?? {};
        const config = row.config ?? {};
        for (const [key, value] of Object.entries(extra)) {
          if (key === 'toolName') continue;
          if (config[key] === undefined) config[key] = value;
          else if (!isDeepStrictEqual(config[key], value)) {
            throw new Error(`Routing entry ${companion.id} conflicts with ${row.id}.${key}; choose which configuration to retain before saving.`);
          }
        }
        row.config = config;
      }
    }
    result.push(row);
  }
  return result;
}

/** Replace the implementation at its existing identity; never generate tools. */
export function routePresetPlugins(rows) { return visit(rows); }
export function needsRoutingMigration(rows) {
  return JSON.stringify(rows) !== JSON.stringify(routePresetPlugins(rows));
}
