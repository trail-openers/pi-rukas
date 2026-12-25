/**
 * The `ci` step's poll cadence, kept out of both halves that read it.
 *
 * One minute between reads of the forge: fast enough to notice a finished check,
 * slow enough that a wide job matrix does not pay an API read per job. `ci-tier.ts`
 * sleeps on it and `ci.ts` re-exports it as the step's documented cadence.
 */
export const CI_POLL_MS = 60_000;

/** How long a draft's head may show no check at all before the project is taken to run none on it. The PR was
 * opened before the review, so a check that is coming has had that time too. */
export const CI_REGISTER_GRACE_MS = 2 * CI_POLL_MS;
