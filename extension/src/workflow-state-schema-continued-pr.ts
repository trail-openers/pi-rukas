/**
 * workflow-state-schema-continued-pr — the record of a PR an interrupted
 * `continue-pr` step matched, read back from state. Split from
 * workflow-state-schema.ts for the 500-line cap; re-exported there so
 * importers keep their path.
 */

/** A PR an interrupted `continue-pr` step matched, read back from state. */
export type ContinuedPr = {
  number: number;
  headRefName: string;
  headSha: string;
  mainlineSha: string;
  conflictPaths: string[];
  matchedBy: "body" | "branch" | "both";
};
