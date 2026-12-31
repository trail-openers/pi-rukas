/**
 * slow-notice-types — the public type surface of the slow-run watch
 * (slow-notice.ts), moved here verbatim so slow-notice.ts stays under the
 * 500-line limit. The watch itself (arm/feed/tick) stays in slow-notice.ts.
 */
import type { DispatchHost } from "./async-jobs-lifecycle.ts";
import type { SteerSource } from "./dispatch-steer.ts";
import type { PiJsonEvent } from "./pi-event-shapes.ts";

/** The one place the driver's dispatch-slow events get appended: threaded
 * through `dispatchCore`'s opts (work-driver-event seam). Absent for PM
 * jobs (their notice is PM-only). */
export type OnSlowCallback = (info: {
  step: string;
  role: string;
  jobId: string;
  label: string;
  elapsedMs: number;
  turns: number;
  tokens: number;
  /** Tool calls observed when the notice fired. */
  toolCalls?: number;
  at: number;
  /** #907 — ms of wall time the child spent in an in-flight CI-watch
   * tool call (excluded from the elapsed dimension); present only when
   * nonzero. */
  ciWaitExcludedMs?: number;
}) => void;

export interface SlowWatchInput {
  /** Deck key / job id the PM sees (what dispatch_peek shows). */
  id: string;
  role: string;
  label: string;
  /** Injectable pi — the notifyAgent target. Defaults to the parent
   * extension api (async-jobs-registry) so children spawned without a pi in
   * scope (lens, adversarial) still notify the PM. Undefined in the suite →
   * the notice is skipped, never thrown. */
  pi?: DispatchHost;
  /** Injectable steer core — tests record instead of writing to a real
   * stdin. Defaults to `steerChild`. */
  steerFn?: (jobId: string, text: string, source: SteerSource) => unknown;
  /** Injectable clock — the elapsed dimension is computed from it (tests
   * drive it deterministically). */
  now?: () => number;
  /** #907 — raw-event seam: the caller passes its `onRawEvent` through so
   * the watch's own clock feeds the CI-wait span tracker (a toolCall block
   * opens a span, the matching toolResult closes it). When absent the watch
   * gets no exclusion (a site that cannot feed events simply does not). */
  onRawEvent?: (event: PiJsonEvent) => void;
  /** Injectable scheduler for the elapsed check — tests arm/tick without
   * waiting on a 20-minute wall. Returns the matching cancel. Defaults to an
   * unref'd setTimeout. */
  schedule?: (fn: () => void, ms: number) => () => void;
  onSlow?: OnSlowCallback;
  /** The child is the /work driver's, not the PM's — the notice says so. */
  driverOwned?: boolean;
  /**
   * #1827 ordering — true once a KILLING bound has armed for this child (the
   * reviewer re-read cap's kill, or the post-verdict stop). The slow-run
   * watch's automatic steer is advisory: a child some bound has already decided
   * to end does not need another steer, and each one lands as a stdout line
   * that re-arms the watchdog's notion of life.
   */
  boundArmed?: () => boolean;
  /** Turns without a new tool call before the idle notice fires. Zero disables
   * this dimension; unset uses PI_ENSEMBLE_SLOW_NOTICE_NO_TOOL_TURNS (30). */
  noToolTurns?: number;
  /** Alias for noToolTurns, kept for callers that describe the window as idle. */
  idleTurns?: number;
}

/** The handle `watchSlowDispatch` returns: `stop` releases the watch, and
 * `onRawEvent` (when the caller passed an `onRawEvent` input) is the
 * watcher-side raw-event hook the caller threads into its work — the
 * span tracker is chained in front of the caller's hook, so the child's
 * events reach both the watch and the caller's own consumer (the deck's
 * live buffer). Absent when the caller passed no onRawEvent (no span
 * feed → no exclusion). */
export interface SlowWatchHandle {
  stop: () => void;
  onRawEvent?: (event: PiJsonEvent) => void;
}
