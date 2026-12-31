/**
 * lean-direct-cancel — cooperative cancellation for the direct step.
 *
 * The engine can cut a handler after its kill grace while the handler's promise is still alive.
 * Every later child and fold therefore checks the same caller signal; a child's own budget signal
 * is combined with it rather than replacing it.
 */
export const DIRECT_FELL_KILLED = "the run was killed";

export function directKilled(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** The run kill and a child's own budget can both end a dispatch; either one must end it. */
export function combinedSignal(
  run: AbortSignal | undefined,
  budget: AbortSignal | undefined,
): AbortSignal | undefined {
  if (run === undefined) return budget;
  if (budget === undefined) return run;
  return AbortSignal.any([run, budget]);
}
