import { z } from 'zod';

export const inject = ['sessionProjections'];

// A fork includes atSeq and inherits the inbox at that point. Publish only
// coordinates. -1 means a fresh session, null an unsafe cut.
const seq = z.int().nonnegative();
const cut = z.int().min(-1).nullable();
const points = z.array(z.tuple([seq, cut]));

export const rewindPoints = {
  key: 'localBranchHereRewindPoints',
  stateVersion: 1,
  stateSchema: z.object({ points, cut, pending: seq, inTurn: z.boolean() }),
  init: () => ({ points: [], cut: -1, pending: 0, inTurn: false }),
  apply(state, event) {
    const { type, data, seq } = event;
    if (type === 'turn/start') return { ...state, inTurn: true };
    if (type === 'turn/end') {
      // A follow-up queued during this turn already belongs to the inbox.
      return { ...state, inTurn: false, cut: state.pending === 0 ? seq : null };
    }
    if (type === 'agent/inbox/spliced') {
      const pending = state.pending + data.inserted.length - (data.removedCount ?? 0);
      return { ...state, pending, cut: !state.inTurn && pending === 0 ? seq : state.cut };
    }
    if (type === 'user/message' && data.source.kind === 'user' && event.surfaceOp === 'append') {
      // A second human input in one turn cannot be isolated by a cut before it.
      const point = [seq, state.inTurn ? state.cut : null];
      return { ...state, points: [...state.points, point], cut: null };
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
