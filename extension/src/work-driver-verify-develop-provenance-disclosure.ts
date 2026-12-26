/**
 * work-driver-verify-develop-provenance-disclosure — the record the provenance
 * gate writes when it declines a measurement claim, and the one renderer of
 * its PR-body section. The gate module re-exports these so callers that name
 * it for the gate's API keep resolving, and the section heading lives with its
 * one renderer rather than beside the walk that fills the rows.
 */

/** The disclosure record. */
export interface ProvenanceDisclosure {
  /** The added data file, repo-relative, as a display field. */
  file: string;
  /** The provenance key the value sat under, as a display field; absent for a whole-file
   * refusal (unparsable bytes, a corpus over the bounds). */
  key?: string;
  /** The token as a display field, absent for a whole-file refusal. */
  token?: string;
  /** Why the gate declined. Its own words, never an interpolated raw token. */
  reason: string;
}
