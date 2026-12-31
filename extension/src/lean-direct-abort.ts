/** Read the kill signal at the point of use, rather than retaining a stale boolean across an await. */
export function directAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** A child answers either its own budget abort or the run's kill, never just one of them. */
export function directDispatchSignal(
  run: AbortSignal | undefined,
  child: AbortSignal | undefined,
): AbortSignal | undefined {
  if (run === undefined) return child;
  if (child === undefined) return run;
  return AbortSignal.any([run, child]);
}
