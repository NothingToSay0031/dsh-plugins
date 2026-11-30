// Only these known delegation implementations are managed. A custom module,
// even on a row named tool-subagent, remains the preset owner's choice.
export const ROUTING_TOOL_MODULE = '@local/dsh-compaction-targets/tool';
const MANAGED_MODULES = new Set([
  '@deepseek-ai/dsh-tool-subagent',
  '@local/dsh-subagent-router/tool',
  ROUTING_TOOL_MODULE,
]);
export const isManagedDelegationModule = name => MANAGED_MODULES.has(name);

/** Return a copy with native/legacy delegation implementations migrated in place.
 * No config defaults are materialized: the merged tool must default
 * modelSelection to false, matching native Fork semantics.
 */
export function routePresetPlugins(rows) {
  const result = structuredClone(rows);
  function visit(list) {
    if (!Array.isArray(list)) return;
    for (const row of list) {
      if (!row || typeof row !== 'object') continue;
      if (isManagedDelegationModule(row.name)) row.name = ROUTING_TOOL_MODULE;
      if (row.group === true) visit(row.config);
      else if (Array.isArray(row.config?.plugins)) visit(row.config.plugins);
    }
  }
  visit(result);
  return result;
}

export function needsRoutingMigration(rows) {
  return JSON.stringify(rows) !== JSON.stringify(routePresetPlugins(rows));
}
