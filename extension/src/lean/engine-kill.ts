import type { HandlerCtx } from "./engine.ts";
/**
 * lean/engine-kill — a killed run ends on a bound, not whenever its child feels like it.
 *
 * The loop consulted `signal.aborted` only BETWEEN steps, so a step whose child never returned
 * held the run open forever: the job's promise never settled, the tool's running registry kept the
 * issue, and every later start refused over a run that had been killed. A kill has to be a bound,
 * which means the wait on a running handler needs an expiry of its own.
 *
 * The bound is deliberately wait-then-cut. The engine does not cancel the handler's promise; it
 * gives the handler the caller's signal so a cooperative step can stop starting children or folds,
 * then cuts the wait at the bound. Only the caller having asked the step to stop starts the
 * countdown, and past it the run is stopped exactly as the step boundary would have stopped it — so
 * the record keeps the one shape a kill has always written.
 *
 * Reporting states are exempt, on both arms: a run that was killed still owes its report, exactly
 * as the boundary stop exempts them.
 */
import { type LeanState, type Outcome, REPORT_STATES } from "./state.ts";

/**
 * How long a step already awaiting its handler may take to answer a kill.
 *
 * Tens of seconds, and longer than a child's own SIGTERM→SIGKILL escalation by design: that
 * escalation is the fast path which usually ends the step on its own, and this is the backstop for
 * the step whose child never answers it.
 */
export const KILL_ESCALATION_GRACE_MS = 30_000;

/** Why a run stopped on a kill, in the words its record carries.
 *
 * Whether the step that was open ever answered is the difference between "killed at the boundary"
 * and "killed with a step cut short", and the second is the case this engine used to be unable to
 * end at all — so it is named.
 */
export function killCause(
  run: { steps: { state: LeanState; outcome?: unknown }[] },
  state: LeanState,
): string {
  const open = run.steps.some((s) => s.state === state && s.outcome === undefined);
  return open ? "job killed, step cut" : "job killed";
}

/**
 * Await one handler, but no longer than the kill's grace once a kill has arrived.
 *
 * Two arms, one race: the handler's own promise, and a timer armed only once the caller has
 * aborted AND the step is a working one. The kill can land while this await is already in flight —
 * that is the case the whole wait exists for — so the arm is not read once here but re-read on the
 * tick the signal flips, through `onAbort`. A race whose timer was never armed cannot expire, so
 * without that listener a kill that arrived after the step started would hold the run open forever.
 *
 * Returns `"cut"` when the timer won, and the caller then stamps the run through the same boundary
 * stop the loop uses.
 */
export async function settleHandler(
  state: LeanState,
  handler: (ctx: HandlerCtx) => Promise<Outcome>,
  ctx: HandlerCtx,
  signal: AbortSignal | undefined,
  graceMs: number = KILL_ESCALATION_GRACE_MS,
  /** Drain a cancellable handler after the cut, before its caller persists a terminal record. */
  onCut?: (call: Promise<Outcome>, graceMs: number) => Promise<void>,
): Promise<Outcome | "cut"> {
  const call = handler(ctx);
  if (state !== undefined && REPORT_STATES.includes(state)) return await call;
  if (signal === undefined) return await call;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (): void => {
    if (timer !== undefined) return;
    // Armed when the kill ARRIVES, never when the step did: a handler that was already owed an
    // answer the instant the kill landed still gets the whole grace.
    timer = setTimeout(() => void resolve("cut"), graceMs);
  };
  let resolve!: (v: Outcome | "cut") => void;
  const cut = new Promise<Outcome | "cut">((r) => {
    resolve = r;
  });
  if (signal.aborted) arm();
  // `once`: the run is over the moment the cut fires, and a listener that outlived the step would
  // hold the signal's abort list for a dispatch that has finished.
  const onAbort = (): void => arm();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const settled = await Promise.race([call, cut]);
    if (settled === "cut") await onCut?.(call, graceMs);
    return settled;
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (timer !== undefined) clearTimeout(timer);
  }
}
