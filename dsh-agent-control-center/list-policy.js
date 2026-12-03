/** Model-facing agent/job list retention; no Session, job or membership mutations. */
import { z } from 'zod';

export const name = 'subagent-list-policy';
export const inject = ['tools', 'subagents', 'sessionQuery', 'agents'];
export const Config = z.object({
  inactiveHours: z.number().positive().max(Number.MAX_SAFE_INTEGER / 3_600_000).default(24),
  finishedJobHours: z.number().positive().max(Number.MAX_SAFE_INTEGER / 3_600_000).default(6),
}).strict();

const entrySchema = z.object({
  name: z.string(),
  status: z.enum(['running', 'inactive', 'corrupt', 'unsupported', 'unavailable']),
  description: z.string().optional(),
}).passthrough();
const listSchema = z.array(entrySchema);
const jobEntrySchema = z.object({
  id: z.string(),
  status: z.enum(['running', 'stopping', 'completed', 'killed', 'failed']),
  finishedAt: z.number().int().nonnegative().optional(),
}).passthrough();
const terminalJobStatuses = new Set(['completed', 'killed', 'failed']);

/** Drop only known terminal jobs with an authoritative finish time before cutoff. */
export function filterFinishedJobs(value, cutoff) {
  if (!Array.isArray(value)) return value;
  return value.filter(entry => !jobEntrySchema.safeParse(entry).success
    || !terminalJobStatuses.has(entry.status)
    || entry.finishedAt === undefined || entry.finishedAt >= cutoff);
}
const activityTypes = new Set([
  'user/message', 'assistant/message', 'assistant/attempt',
  'tool/call', 'tool/result', 'turn/start', 'turn/end', 'step/start', 'step/end',
]);

/** Read the latest child-owned execution/input time, falling back to creation. */
export function lastActivity(observation) {
  let time = observation.header.createdAt;
  for (let index = observation.events.length - 1; index >= 0; index--) {
    const event = observation.events[index];
    if (event.seq < observation.inheritedEventCount) break;
    if (activityTypes.has(event.type)
      || (event.type === 'agent/inbox/spliced' && event.data.inserted.length > 0)) {
      time = Math.max(time, event.time);
    }
  }
  return time;
}

/** Install an effect-owned filter on canonical values before tool-result logging. */
export function apply(ctx, rawConfig = {}) {
  const { inactiveHours, finishedJobHours } = Config.parse(rawConfig);
  const maxIdleMs = inactiveHours * 3_600_000;
  const maxFinishedJobMs = finishedJobHours * 3_600_000;
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    // Preserve denials and content-only redactions from other policies.
    if ((exec.name !== 'list_agents' && exec.name !== 'job_list') || result.isError || !exec.agent
      || decision.kind !== 'accept' || Object.hasOwn(decision, 'content')) return decision;
    const value = Object.hasOwn(decision, 'value') ? decision.value : result.value;
    if (exec.name === 'job_list') {
      exec.signal.throwIfAborted();
      const kept = filterFinishedJobs(value, Date.now() - maxFinishedJobMs);
      return kept === value || kept.length === value.length ? decision : { ...decision, value: kept };
    }
    if (!listSchema.safeParse(value).success) return decision;
    exec.signal.throwIfAborted();
    const cutoff = Date.now() - maxIdleMs;
    const kept = [];
    for (const entry of value) {
      exec.signal.throwIfAborted();
      if (entry.name === 'lead' || entry.status !== 'inactive') {
        kept.push(entry);
        continue;
      }
      let expired = false;
      try {
        const id = await ctx.subagents.resolveName(exec.agent, entry.name, exec.signal);
        if (id !== exec.agent.id && ctx.agents.get(id)?.status !== 'running') {
          const observation = await ctx.sessionQuery.observeSession(id, {
            projectionMode: 'none', signal: exec.signal,
          });
          try {
            expired = lastActivity(observation) < cutoff;
          } finally {
            observation[Symbol.dispose]();
          }
          // A target may have started while its cold observation was being read.
          if (ctx.agents.get(id)?.status === 'running') expired = false;
        }
      } catch (error) {
        exec.signal.throwIfAborted();
        expired = false;
        ctx.logger.warn('subagent-list-policy: keeping "%s" because activity lookup failed: %s',
          entry.name, error instanceof Error ? error.message : String(error));
      }
      if (!expired) kept.push(entry);
    }
    exec.signal.throwIfAborted();
    return kept.length === value.length ? decision : { ...decision, value: kept };
  });
}
