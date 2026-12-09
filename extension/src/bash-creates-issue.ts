/**
 * bash-creates-issue — does this bash command create a forge issue?
 *
 * Two doors, both forges, all roles, all modes (#598, widened for the REST door
 * by #2937). The mode-independent issue-creation guard
 * (`issue-creation-guard.ts`, reached by the parent and by both child entry
 * points ahead of every trust/sandbox bypass) consults this and nothing else, so
 * this file is the single place the door is drawn.
 *
 *   - the COMMAND door: `gh issue create …` / `glab issue create …`, bare, behind
 *     the `oo` wrapper, or chained after any other command;
 *   - the REST door: `gh api …` / `glab api …` POSTing to the issues collection,
 *     in every spelling of the method, the body flags and the collection path.
 *     That half is `bash-issues-rest.ts`, and one classifier serves the parent
 *     guard and both child guards because a second copy drifts — which is exactly
 *     what let an ops child file 87 junk issues through `glab api` in a field run.
 *
 * Quoted segments are stripped before either door is judged (see
 * `stripQuotedSegments`), so a command that merely MENTIONS the verb in an
 * argument is not blocked.
 */

import { stripQuotedSegments } from "./bash-command-parser.ts";
import { createsIssueViaRest } from "./bash-issues-rest.ts";

/**
 * Which doors the caller has armed. Both are open by default — the guard asks for
 * nothing — and the escape hatches in `issue-creation-guard.ts` close ONE of them,
 * so a run can arm the REST door alone (`PI_ENSEMBLE_ALLOW_DIRECT_ISSUE_REST=1`)
 * with the verb door still refused. The default is the closed-hatch state, which is
 * the fail-closed direction: a caller that passes nothing gets both doors.
 */
export interface IssueDoors {
  commandDoor?: boolean;
  restDoor?: boolean;
}

export function createsIssue(command: string, doors: IssueDoors = {}): string | undefined {
  if (doors.commandDoor !== false) {
    const c = stripQuotedSegments(command);
    const FORGE = "(?:^|[;&|]|\\s)(?:oo\\s+)?(?:gh|glab)\\s+";
    const issueCreate = new RegExp(`${FORGE}issue\\s+create(?:\\s|$)`).exec(c);
    if (issueCreate?.[0]) return issueCreate[0].trim();
  }
  return doors.restDoor === false ? undefined : createsIssueViaRest(command);
}
