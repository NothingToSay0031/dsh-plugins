/**
 * A hot window protects interactive opens from immediate re-decoding, not from OOM recovery.
 * Use the tick's existing pressure decision (pre-GC pressure) so all emergency work agrees.
 */
export function shouldDeferHotReaping({ hotUntil, now, underPressure }) {
  return !underPressure && hotUntil > now;
}
