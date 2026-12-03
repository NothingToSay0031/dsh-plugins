import { z } from 'zod';

const text = z.string().trim().min(1).max(300);
export const routeSchema = z.object({ provider: text, model: text }).strict();
export const selectionSchema = routeSchema.extend({ reasoningEffort: text.optional(), allowedEfforts: z.array(text).max(100) }).strict()
  .superRefine((tier, ctx) => {
    if (new Set(tier.allowedEfforts).size !== tier.allowedEfforts.length) ctx.addIssue({ code: 'custom', message: 'Allowed efforts must be unique.' });
    if (tier.allowedEfforts.length ? !tier.allowedEfforts.includes(tier.reasoningEffort) : tier.reasoningEffort !== undefined) ctx.addIssue({ code: 'custom', message: 'The default effort must belong to the allowed efforts; omit it when no efforts are allowed.' });
  });
const settingsObject = z.object({
  version: z.literal(2), revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  default: routeSchema.nullable(), tiers: z.array(selectionSchema).max(100),
}).strict();
function checkRoutes(input, ctx) {
  const keys = input.tiers.map(routeKey);
  if (new Set(keys).size !== keys.length) ctx.addIssue({ code: 'custom', message: 'Each candidate provider/model must appear only once.' });
  if (input.default !== null && !keys.includes(routeKey(input.default))) ctx.addIssue({ code: 'custom', message: 'Choose the default model from the candidate models.' });
}
export const settingsSchema = settingsObject.superRefine(checkRoutes);
export const saveSchema = settingsObject.omit({ version: true }).extend({
  default: routeSchema, tiers: z.array(selectionSchema).min(1).max(100),
}).strict().superRefine(checkRoutes);
const legacySelection = routeSchema.extend({ reasoningEffort: text.optional() }).strict();
export const legacySettingsSchema = z.object({
  version: z.literal(1), revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  default: legacySelection.nullable(), tiers: z.array(legacySelection).max(100),
}).strict();
export const domainSpec = {
  // Domain version 1 accepts both record schemas; reads never rewrite stored settings.
  name: 'local_agent_control_center', version: 1, layout: 'per-record',
  global: { schema: z.union([settingsSchema, legacySettingsSchema]), initial: { version: 2, revision: 0, default: null, tiers: [] } },
  tables: {},
};
export const routeKey = selection => JSON.stringify([selection.provider, selection.model]);
export const delegationSchema = z.object({
  description: z.string().trim().min(1).max(500), prompt: z.string().min(1),
  name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/).refine(value => value !== 'lead').optional(),
  cwd: z.string().min(1).optional(), agent_preset: text.optional(),
  capability: z.number().int().min(1).max(100).optional(),
  provider: text.optional(), model: text.optional(), reasoning_effort: text.optional(),
}).strict().superRefine((input, ctx) => {
  if ((input.provider === undefined) !== (input.model === undefined)) ctx.addIssue({ code: 'custom', message: 'Supply provider and model together.' });
  if (input.capability !== undefined && input.model !== undefined) ctx.addIssue({ code: 'custom', message: 'Choose capability or provider/model, not both.' });
});
export const discoverySchema = z.object({ provider: text.optional(), model: text.optional() }).strict()
  .refine(value => value.model === undefined || value.provider !== undefined, 'model requires provider');
export const objectSchema = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, ...(required.length ? { required } : {}) });

export class AgentControlCenterRouterError extends Error {
  constructor(code, message) { super(message); this.name = 'AgentControlCenterRouterError'; this.code = code; }
}
export function fail(code, message) { throw new AgentControlCenterRouterError(code, message); }
