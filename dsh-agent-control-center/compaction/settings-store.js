// Plugin-owned compaction settings. The previous design stored these inside
// generated `preset-*` rows in the user's home patch; that made uninstall leave
// stale copies behind. The settings now live in their own storage domain, while
// the Agent presets themselves are derived at runtime from the installed DSH.

import { z } from 'zod';

const text = z.string().trim().min(1).max(300);

const modelPolicySchema = z.object({
  provider: text,
  model: text,
  thresholdRatio: z.number().gt(0).lte(1),
  maxTokens: z.number().int().min(1).optional(),
}).passthrough();

export const compactionConfigSchema = z.object({
  thresholdRatio: z.number().gt(0).lte(1),
  headroomTokens: z.number().int().min(0),
  maxTokens: z.number().int().min(1),
  retainTokens: z.number().int().min(1),
  modelPolicies: z.array(modelPolicySchema).max(1000),
}).passthrough();

export const DEFAULT_COMPACTION_CONFIG = Object.freeze({
  thresholdRatio: 0.3,
  headroomTokens: 8192,
  maxTokens: 20000,
  retainTokens: 30000,
  modelPolicies: [],
});

const settingsSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  presets: z.array(text).max(100),
  config: compactionConfigSchema,
}).strict().superRefine((value, context) => {
  if (new Set(value.presets).size !== value.presets.length) {
    context.addIssue({ code: 'custom', message: 'presets must not repeat' });
  }
});

export const domainSpec = {
  name: 'local_agent_control_center_compaction',
  version: 1,
  layout: 'per-record',
  global: {
    schema: settingsSchema,
    initial: {
      version: 1,
      revision: 0,
      presets: [],
      config: { ...DEFAULT_COMPACTION_CONFIG },
    },
  },
  tables: {},
};

/** A detached initial record, useful for tests and bootstrap snapshots. */
export function initialCompactionRecord() {
  return structuredClone(domainSpec.global.initial);
}

/**
 * Open the plugin's own compaction domain. The caller owns the handle and must
 * close it with the returned function.
 */
export async function openCompactionStore(ctx) {
  const existing = ctx.storageDomain.get?.(domainSpec.name);
  if (existing && !ctx.get?.('agentControlCenterCompaction')) await existing.close();
  const domain = await ctx.storageDomain.open(domainSpec);
  return {
    get: () => structuredClone(domain.global.get()),
    set: value => domain.global.set(value),
    close: () => domain.close(),
  };
}
