/**
 * The `ci` step's poll cadence, kept out of both halves that read it.
 *
 * One minute between reads of the forge: fast enough to notice a finished check,
 * slow enough that a wide job matrix does not pay an API read per job. `ci-tier.ts`
 * sleeps on it and `ci.ts` re-exports it as the step's documented cadence.
 */
export const CI_POLL_MS = 60_000;

/** How long a draft's head must show the same checks before they are taken to be all of them: one that
 * registers late would be missed, and so would the first of a project whose head shows none yet. */
export const CI_REGISTER_GRACE_MS = 2 * CI_POLL_MS;
