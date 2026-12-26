import { z } from 'zod';

export const inject = ['sessionProjections'];

// A fork includes atSeq and inherits the inbox at that point. Publish only
// coordinates. -1 means a fresh session, null an unsafe cut.
const seq = z.int().nonnegative();
const cut = z.int().min(-1).nullable();
const points = z.array(z.tuple([seq, cut]));
const steering = z.object({ id: z.string(), before: seq, claimed: z.boolean() }).nullable();

export const rewindPoints = {
  key: 'localBranchHereRewindPoints',
  stateVersion: 2,
  stateSchema: z.object({ points, cut, pending: seq, inTurn: z.boolean(), steering }),
  init: () => ({ points: [], cut: -1, pending: 0, inTurn: false, steering: null }),
  apply(state, event) {
    const { type, data, seq } = event;
    if (type === 'turn/start') return { ...state, inTurn: true };
    if (type === 'turn/end') {
      return { ...state, inTurn: false, steering: null, cut: state.pending === 0 ? seq : null };
    }
    if (type === 'agent/inbox/spliced') {
      const removed = data.removedCount ?? 0;
      const pending = state.pending + data.inserted.length - removed;
      if (!state.inTurn) return { ...state, pending, cut: pending === 0 ? seq : state.cut };

      // Only track a single unambiguous next-step input. A queued item moved
      // to steering is removed first, so the new insertion also has a clean prefix.
      let candidate = state.steering;
      if (data.inserted.length) {
        const [message] = data.inserted;
        candidate = data.target === 'next-step' && state.pending === 0 && pending === 1
          && message.source.kind === 'user' && state.cut === null && seq > 0
          ? { id: message.id, before: seq - 1, claimed: false } : null;
      } else if (candidate && removed && data.target === 'next-step') {
        // A normal claim removes the message before user/message is emitted.
        candidate = data.outcome !== 'canceled' && pending === 0 ? { ...candidate, claimed: true } : null;
      }
      return { ...state, pending, steering: candidate };
    }
    if (type === 'user/message' && data.source.kind === 'user' && event.surfaceOp === 'append') {
      const candidate = state.steering;
      const before = candidate?.claimed && candidate.id === data.id ? candidate.before : state.cut;
      const point = [seq, state.inTurn ? before : null];
      return { ...state, points: [...state.points, point], cut: null, steering: null };
    }
    // Retain independent state changes between turns up to the first enqueue.
    if (!state.inTurn && state.pending === 0) return { ...state, cut: seq };
    return state;
  },
  wire: { viewSchema: points, view: state => state.points, summary: false },
};

export async function apply(ctx) {
  await ctx.sessionProjections.register(rewindPoints);
}
