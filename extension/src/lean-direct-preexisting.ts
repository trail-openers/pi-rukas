/**
 * lean-direct-preexisting — validation and rebuilding of the direct gate's per-tier disclosures.
 *
 * A direct-gate excuse is useful only when a later reader can recover every failure it names. These
 * rules are kept beside the record builder so a malformed disclosure cannot be silently dropped and
 * turned into an unqualified green.
 */
import {
  type PreexistingTierRecord,
  RECORD_MAX_ENTRIES,
  preexistingFailuresProblem,
  validatedPreexistingFailures,
} from "./lean/state-outcome-maps.ts";

/** How long a tier's name may read. The project's config names the tier, not a runner, and the brief
 *  prints it inline. */
export const DIRECT_TIER_NAME_CAP = 60;

/** Validate per-tier disclosures with the CI shape rules and the direct gate's complete-list rule. */
export function directPreexistingProblem(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome directVerify.preexistingFailures must be an object";
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0)
    return "outcome directVerify.preexistingFailures must name at least one tier";
  if (entries.length > RECORD_MAX_ENTRIES)
    return `outcome directVerify.preexistingFailures must hold at most ${RECORD_MAX_ENTRIES} tiers`;
  for (const [tier, entry] of entries) {
    if (tier.length === 0 || tier.length > DIRECT_TIER_NAME_CAP || /\p{Cc}/u.test(tier))
      return `outcome directVerify.preexistingFailures tier ${JSON.stringify(tier)} is not a bounded name`;
    const problem = preexistingFailuresProblem({ full: entry }, { complete: true });
    if (problem !== undefined)
      return problem
        .replace("outcome preexistingFailures", "outcome directVerify.preexistingFailures")
        .replace("preexistingFailures.full", () => `preexistingFailures.${tier}`);
  }
  return undefined;
}

/** Rebuild only the disclosures the validator admitted, without carrying child-authored extras. */
export function buildDirectPreexisting(
  value: unknown,
): Record<string, PreexistingTierRecord> | undefined {
  if (value === undefined || directPreexistingProblem(value) !== undefined) return undefined;
  const out = Object.create(null) as Record<string, PreexistingTierRecord>;
  for (const [tier, entry] of Object.entries(value as Record<string, unknown>)) {
    const record = validatedPreexistingFailures({ full: entry }, { complete: true })?.full;
    if (record !== undefined) out[tier] = record;
  }
  return out;
}
