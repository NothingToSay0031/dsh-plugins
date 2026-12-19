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
  return value.filter(entry => !terminalJobStatuses.has(entry?.status)
    || typeof entry.finishedAt !== 'number' || entry.finishedAt >= cutoff
    || !jobEntrySchema.safeParse(entry).success);
}
const activityTypes = new Set([
  'user/message', 'assistant/message', 'assistant/attempt',
  'tool/call', 'tool/result', 'turn/start', 'turn/end', 'step/start', 'step/end',
]);

/** Read the latest child-owned execution/input time, falling back to creation. */
export function lastActivity(observation) {
  let time = observation.header.createdAt;
  const events = observation.events;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event.seq < observation.inheritedEventCount) break;
    if (activityTypes.has(event.type)
      || (event.type === 'agent/inbox/spliced' && event.data.inserted.length > 0)) {
      time = Math.max(time, event.time);
    }
  }
  return time;
}

// Only the legacy array response needs activity lookups. A prepared observation
// can be much larger than the whole list, so retain only its revision and time.
const maxCachedTimes = 512;
async function expiredMember(ctx, cache, id, cutoff, signal) {
  const sessions = ctx.get?.('sessions');
  const persistence = ctx.get?.('sessionPersistence');
  const live = sessions?.get(id);
  if (live?.header?.createdAt >= cutoff) return false;
  const identity = persistence?.identity;
  const cold = live === undefined && typeof sessions?.get === 'function'
    && typeof identity === 'symbol' && typeof persistence.stat === 'function';
  if (cold) {
    const saved = cache.get(id);
    const snapshot = await persistence.stat(id, { signal });
    signal.throwIfAborted();
    const current = ctx.get('sessions');
    if (snapshot?.header?.id === id && ctx.get('sessionPersistence')?.identity === identity
      && current && current.get(id) === undefined) {
      if (snapshot.header.createdAt >= cutoff) return false;
      if (saved?.identity === identity && snapshot.revision === saved.revision) {
        cache.delete(id);
        cache.set(id, saved);
        return saved.time < cutoff;
      }
    }
  }
  const observation = await ctx.sessionQuery.observeSession(id, { projectionMode: 'none', signal });
  try {
    signal.throwIfAborted();
    // A recent creation alone proves inclusion. Avoid materializing a live event snapshot.
    if (observation.header.createdAt >= cutoff) return false;
    const time = lastActivity(observation);
    if (cold && observation.source === 'prepared' && observation.header.id === id
      && typeof observation.revision === 'string' && ctx.get('sessionPersistence')?.identity === identity) {
      cache.delete(id);
      cache.set(id, { identity, revision: observation.revision, time });
      if (cache.size > maxCachedTimes) cache.delete(cache.keys().next().value);
    }
    return time < cutoff;
  } finally {
    observation[Symbol.dispose]();
  }
}

/** Install an effect-owned filter on canonical values before tool-result logging. */
export function apply(ctx, rawConfig = {}) {
  const { inactiveHours, finishedJobHours } = Config.parse(rawConfig);
  const maxIdleMs = inactiveHours * 3_600_000;
  const maxFinishedJobMs = finishedJobHours * 3_600_000;
  const cache = new Map();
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
    // rc.3 returns a capacity envelope. Keep it intact without resolving any names.
    if (!Array.isArray(value) || !listSchema.safeParse(value).success) return decision;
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
          expired = await expiredMember(ctx, cache, id, cutoff, exec.signal);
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
