/**
 * lean/build-claim-env — the stamp the build child's companion reads.
 *
 * The companion (`build-blocked-reporter.ts`) renders its `report_blocked` wording from
 * `PI_ENSEMBLE_LEAN_BLOCKED_SINGLE_CLAIM`, and it renders in the CHILD, where the dispatching process's
 * reading would arrive only as whatever the child inherited. The dispatch site that loads the companion
 * therefore stamps the value itself: one decision, taken in the parent at the moment the child is bought,
 * travelling with that dispatch. A child always answers like the process that dispatched it.
 *
 * Lives at the dispatch site rather than in `build.ts` because this is the only call that loads the
 * companion, and the `BuildDispatch` seam already carries per-child env additions (`SpawnOptions.env`).
 */
import {
  blockedSingleClaimChildEnv,
  leanBuildBlockedSingleClaimEnabled,
} from "../lean-blocked-single-claim-switch.ts";

/** The env entry to hand this build child: the dispatching process's own reading, verbatim. */
export function buildChildClaimEnv(): Record<string, string> {
  return blockedSingleClaimChildEnv(leanBuildBlockedSingleClaimEnabled());
}
