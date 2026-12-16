/**
 * work-driver-verify-develop-provenance-disclosure — the record the provenance
 * gate writes when it declines a measurement claim, and the one renderer of
 * its PR-body section. The gate module re-exports these so callers that name
 * it for the gate's API keep resolving, and the section heading lives with its
 * one renderer rather than beside the walk that fills the rows.
 */

import { PROVENANCE_FAILURE_PREFIX } from "./work-driver-verify-develop-provenance-limits.ts";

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

/** A receiver the gate accumulates disclosures into. */
export type ProvenanceDisclosureSink = (d: ProvenanceDisclosure) => void;

/** Render one disclosure for the PR body: the file, the key, the token, the reason. */
export function renderProvenanceDisclosure(d: ProvenanceDisclosure): string {
  const where = d.key === undefined ? d.file : `${d.file} (${d.key})`;
  const what = d.token === undefined ? "" : ` token ${d.token}`;
  return `- ${where}${what}: ${d.reason}`;
}

/** The note an executed `absent` becomes, naming the file, the key and the pinned commit. */
export function provenanceAbsentFailure(opts: {
  file: string;
  key: string;
  token: string;
  oid: string;
}): string {
  const code = (s: string): string => `\`${s}\``;
  return `${PROVENANCE_FAILURE_PREFIX} ${code(opts.file)}: ${code(opts.key)} names ${code(opts.token)}, which does not exist in commit ${opts.oid} — a measurement record must cite a source that was committed, not synthesised after the fact`;
}
