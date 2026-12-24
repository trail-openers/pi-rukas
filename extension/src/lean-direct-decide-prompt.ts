/** lean-direct-decide-prompt — the brief of the final child of the direct step: it decides between the candidates. */
import { DIRECT_DO_NOT_TOUCH, directIssueBlocks, directRunnerBlock } from "./lean-direct-prompt.ts";
import type { PiSpec } from "./lean/spec.ts";

/** A candidate that left a change: its number, branch and worktree. */
export interface DecideCandidate {
  k: number;
  branch: string;
  worktree: string;
}

export interface DirectDecidePromptOpts {
  issue: number;
  spec: PiSpec;
  /** The run's own worktree, where the final child works. */
  worktree: string;
  /** Where the child may write besides its worktree; it holds the candidate trees. */
  scratch: string;
  /** The candidates that competed, in candidate order. */
  candidates: readonly DecideCandidate[];
  testRunner?: string;
  issueBody?: string;
}

export function directDecidePrompt(opts: DirectDecidePromptOpts): string {
  const n = opts.candidates.length;
  const listed = opts.candidates
    .map((c) => `- candidate ${String(c.k)}: branch \`${c.branch}\`, worktree \`${c.worktree}\``)
    .join("\n");
  return [
    `${String(n)} engineers independently attempted the issue below in this repository. You make the final decision and ship the result. Nobody checks it after you.`,
    "",
    `Their work is on local git branches, each one commit on top of the current HEAD, and each one's worktree stays in place until you finish, so you can run checks in it:`,
    listed,
    `The worktree you work in is the run's own, \`${opts.worktree}\`, at the same HEAD. See a candidate with \`git diff HEAD <branch>\`. They worked from the issue alone and could not see each other. Any of them may be wrong, and all of them can share the same mistake, so agreement between them is not evidence.`,
    "",
    "Work like this:",
    "1. Split the issue into a numbered list of single checkable statements: every sentence that states behaviour, a name, a signature, a message, a default, an order or an edge case. Take the words literally. Where a statement can be read in two ways, keep the reading under which every other statement is also true.",
    `2. For each statement write a small check in \`${opts.scratch}/checks\`. A check must go through the real code path: the project's own fixtures, factories, record types and entry points, as its existing tests use them. Do not replace a project object with a dictionary, mock or stub of your own: that proves only your assumption about it. If the issue says where data comes from or what type it has, build it that way.`,
    "3. Run every check against every candidate (in each candidate's worktree above) and make the table: statement by candidate, pass or fail. A check that fails everywhere is either a wrong check or a mistake they all share: find out which.",
    "4. Start from the candidate that passes most: `git checkout <branch> -- .` (delete files it deleted). Fix every remaining failure, taking the right part from another candidate or writing it yourself. Look also for what no candidate did: another caller, a second place with the same behaviour, a config, schema or documentation file the issue implies. Do not add behaviour the issue does not ask for.",
    "5. Run all checks again on the final change, and the project's existing tests around the touched code. Leave the final change uncommitted in the working tree on the original branch, with no scratch files.",
    "Test files you write or change are reverted when the parent folds the result, so they do not ship; the source change is what counts.",
    DIRECT_DO_NOT_TOUCH,
    directRunnerBlock(opts.testRunner),
    "# The issue",
    directIssueBlocks(opts.spec, opts.issueBody),
    "",
    "End your reply with the table for the final change, then one line: `PICK: K`, the number of the candidate you started from.",
  ].join("\n");
}
