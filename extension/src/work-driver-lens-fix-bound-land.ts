/**
 * work-driver-lens-fix-bound-land — the kill causes a fixer's OWN bound
 * produces. A child the supervision policy ended is not a child whose bound the
 * provider cut, so the terminal-provider classifier asks this question before
 * it reads a 429 as systemic.
 */

import type { DispatchResult } from "./types.ts";

/** The kill causes a fixer's OWN bound produces — the whole vocabulary in one
 *  place, so a reader can see that every other cause parks. Derived from the
 *  spawn's union so a new cause is a decision here, not a silent default. */
export const FIXER_BOUND_KILL_CAUSES = ["timeout", "child-bound"] as const;

/** One of those two causes. */
export type FixerBoundKillCause = (typeof FIXER_BOUND_KILL_CAUSES)[number];

/** Is this kill cause one a fixer's own bound produces? Type-guard form, so a
 *  caller that passes the guard gets the narrowed type as well as the verdict.
 *  Refuses the absent case by construction — an unstructured failure is not a
 *  bound kill. */
export function isFixerBoundKill(
  killCause: DispatchResult["killCause"],
): killCause is FixerBoundKillCause {
  return (FIXER_BOUND_KILL_CAUSES as readonly string[]).includes(killCause ?? "");
}
