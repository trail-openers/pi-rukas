/** The restart verdict shared by the forge read, the CI outcome and the terminal result. */
import { isFullCommitSha } from "../commit-sha.ts";
import { VerifyInfraError } from "./verify-types.ts";

const BASE_CONFLICT_REASON = "the PR conflicts with its base";

/** A conflict without the commit a caller would restart from is not actionable. */
export function baseConflictReason(baseHead: unknown): string {
  if (typeof baseHead !== "string" || !isFullCommitSha(baseHead))
    throw new VerifyInfraError(
      "the forge reported a merge conflict but gave no full base commit OID to restart from",
    );
  return `${BASE_CONFLICT_REASON} at ${baseHead}; the run can be restarted; restart from the new base ${baseHead} without manual intervention`;
}

/** Whether a recorded CI reason is the base-conflict verdict. */
export function isBaseConflictReason(reason: string | undefined): reason is string {
  return reason?.startsWith(`${BASE_CONFLICT_REASON} at `) === true;
}
