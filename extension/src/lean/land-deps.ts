/**
 * lean/land-deps — the forge seam `lean/land` reaches through, in production form.
 *
 * `land` performs the one irreversible act in a run, so its merge seam deliberately reuses the *existing*
 * evidence gatherer rather than a new merge surface: `gatherMergeEvidence` is the driver's executed-evidence read (one
 * command carrying `mergeStateStatus`, `state` and `headRefOid`, plus the rows naming what is failing), and
 * `prMerge` is the adapter's pinned merge. Neither is re-implemented here. After the confirmed merge, the
 * same adapter also supplies the merge-commit, association, issue-state reads and issue-close operation.
 *
 * A test injects a recorder into `LandDeps` and the suite never touches a real PR: every `merged` claim came
 * from an evidence read saying `ok` plus a merge read back as `MERGED`.
 */
import { execp } from "../exec.ts";
import type { IssueState, NormalizedPullRequest } from "../forge-types.ts";
import { type LandConfig, landConfig } from "../lean-land-grant.ts";
import { mergeSubjectFor } from "../lean-merge-subject.ts";
import type { AuthorRead } from "../merge-author-allowlist.ts";
import { mergingPaused } from "../merge-check/audit.ts";
import { type MergeAuthorDecision, heldForMergeAuthor } from "../merge-guard-author.ts";
import { type ProtectedMergeRead, mergeDeclaredGateFileChanges } from "../merge-protected-paths.ts";
import type { MergeEvidence } from "../work-driver-merge-evidence.ts";
import { gatherMergeEvidence } from "../work-driver-merge-evidence.ts";
import { type PolicyJudgeFn, judgePolicy } from "../work-driver-policy.ts";
import { leanChildOpts } from "./child-opts.ts";
import { ciDeps } from "./ci-deps.ts";
import type { GlForge } from "./ci-forge-gl.ts";
import { checksRedReason } from "./ci-tier.ts";
import type { HandlerCtx } from "./engine.ts";
import { deliverComment, forgeFor } from "./io.ts";
import { mustBeFromHere } from "./own-pr.ts";
import { reusedDraftState } from "./publish-draft.ts";

/** The merge call as this step records it, so a test can assert on the pin. */
export interface MergeCall {
  number: number;
  headOid: string;
  method: "squash" | "merge" | "rebase";
  subject: string | undefined;
}

/** What `land` reaches outside itself: merge evidence and merge, the post-merge issue read and close, and config. */
export interface LandDeps {
  /** The executed merge evidence for a PR, or `undefined` when it could not be read. */
  evidence: (repoRoot: string, prNumber: number) => PromiseLike<MergeEvidence | undefined>;
  /** The pause between two reads while the forge says UNKNOWN; absent, its first answer stands. */
  wait?: (ms: number) => Promise<void>;
  /** Why a PR the forge calls BLOCKED lacks more than what a person gives, or `undefined`. A throw is no answer. */
  blocked: (ctx: HandlerCtx, prNumber: number, head: string) => PromiseLike<string | undefined>;
  /** The PR that `publish` recorded, while the forge holds it open; `undefined` when it does not. */
  openPr: (repoRoot: string, recorded: number | undefined) => PromiseLike<number | undefined>;
  /** The recorded PR when it is already MERGED, including the head a replay must verify. */
  mergedPr?: (
    repoRoot: string,
    recorded: number | undefined,
  ) => PromiseLike<Pick<NormalizedPullRequest, "number" | "headRefOid"> | undefined>;
  /** Whether an open pause issue or an unreadable forge holds the merge, and why. */
  paused: (repoRoot: string) => PromiseLike<{ paused: boolean; why: string }>;
  /** Perform the merge pinned to `headOid`. */
  merge: (repoRoot: string, call: MergeCall) => PromiseLike<void>;
  /** The state the forge reports after the merge — the only proof of `merged`. */
  stateAfter: (repoRoot: string, prNumber: number) => PromiseLike<string | undefined>;
  /** The commit created by the merge, read from the merged PR/MR. */
  mergeCommitAfter: (repoRoot: string, prNumber: number) => PromiseLike<string | undefined>;
  /** The issue the merged PR/MR names in its closing line or lean title, when it can be verified. */
  prAssociationAfter: (repoRoot: string, prNumber: number) => PromiseLike<number | undefined>;
  /** The issue's reported state after a successful merge, or undefined when it cannot be read. */
  issueState: (repoRoot: string, issue: number) => PromiseLike<IssueState | undefined>;
  /** Close the issue after a confirmed merge, optionally with a dedupe-marked comment. */
  closeIssue: (repoRoot: string, issue: number, comment?: string) => PromiseLike<void>;
  /** Put the PR back to draft and read that back; throws when the forge does not say it is one. */
  toDraft: (repoRoot: string, prNumber: number) => PromiseLike<void>;
  loadConfig: (repoRoot: string, baseSha: string) => Promise<LandConfig>;
  /** The child that reads the project's prose; asked only when nothing else states the permission. */
  judge: (repoRoot: string) => PolicyJudgeFn;
  /** Every path the PR's own commits touch, over the pinned head. */
  changedPaths: (root: string, branch: string, head: string) => Promise<ProtectedMergeRead>;
  /**
   * The merge-author gate: is the PR's author in `.pi/merge-authors`, when the base has one? Production is
   * the shared gate the driver's `merged` step and the merge guard also call, so no path drifts on what the
   * allowlist means.
   */
  checkAuthor: (
    repoRoot: string,
    baseSha: string,
    author: AuthorRead,
  ) => PromiseLike<MergeAuthorDecision>;
  /**
   * The squash subject the merge carries; absent, the forge's default.
   *
   * A squash subject BECOMES the permanent commit record on main, and release-please derives the version bump
   * and changelog entry from it — leaving it to the forge's default left the changelog to luck.
   */
  mergeSubject?: (repoRoot: string, issue: number) => string | undefined;
}

const CLOSING_LINE = /^\s*(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?|implement(?:s|ed)?)\b/i;
const ISSUE_REFERENCE =
  /\bissue(?:\s+number)?\s+#?(\d+)\b|#(\d+)\b|^\s*\S+\s+#?(\d+)\s*[.!]?\s*$/gi;
const PR_REFERENCE = /\b(?:pull\s+request|pull|pr|merge\s+request|mr)\s+#?\d+\b/i;

/** Close-comment markers delivered by this process; the forge remains the cross-process authority. */
const deliveredLandCloseComments = new Set<string>();

function issueNumber(value: string): number | undefined {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

/** Read the issue association without guessing when a reused or hand-edited PR is ambiguous. */
function prAssociation(title: string, body: string): number | undefined {
  const issues = new Set<number>();
  let sawClosingLine = false;
  let ambiguous = false;
  for (const line of body.split(/\r?\n/)) {
    // Only the header is a directive surface: criteria and the appended spec
    // are issue-authored text and may themselves contain closing keywords.
    if (/^##\s/.test(line) || /^\s*(?:```|~~~)/.test(line)) break;
    if (!CLOSING_LINE.test(line)) continue;
    sawClosingLine = true;
    if (PR_REFERENCE.test(line)) {
      ambiguous = true;
      continue;
    }
    const matches = [...line.matchAll(ISSUE_REFERENCE)];
    if (matches.length === 0) ambiguous = true;
    for (const match of matches) {
      const issue = issueNumber(match[1] ?? match[2] ?? match[3] ?? "");
      if (issue === undefined) ambiguous = true;
      else issues.add(issue);
    }
  }
  if (issues.size === 1 && !ambiguous) return issues.values().next().value;
  if (sawClosingLine) return undefined;
  const titleIssue = /^work-lean #(\d+):/.exec(title.trim());
  return titleIssue === null ? undefined : issueNumber(titleIssue[1] ?? "");
}

/** Production wiring: the real evidence gatherer and the real adapter. */
export function landDeps(headless = false): LandDeps {
  const adapter = async (repoRoot: string) => forgeFor(repoRoot);
  return {
    // The forge this seam already resolves for every other operation, named on the evidence read rather than
    // left to the gatherer's last-resort detection: a clone whose remote it cannot read should refuse on its
    // CI verdict, not a forge fault nothing else here would hit. `undefined` falls through to its refusal.
    evidence: async (repoRoot, prNumber) =>
      gatherMergeEvidence(execp, repoRoot, prNumber, (await adapter(repoRoot))?.forge),
    wait: (ms) => ciDeps().sleep(ms),
    // `ci`'s own judgement, read afresh with no wait: a check still running is a throw. Only GitHub says
    // BLOCKED, so the GitLab seam is never touched.
    blocked: (ctx, prNumber, head) =>
      checksRedReason(ciDeps(), ctx, ctx.repoRoot, prNumber, head, 0, false, {} as GlForge),
    openPr: async (repoRoot, recorded) => {
      const f = await adapter(repoRoot);
      if (f === undefined || recorded === undefined) return undefined;
      return (await f.prView(recorded)).state === "OPEN" ? recorded : undefined;
    },
    mergedPr: async (repoRoot, recorded) => {
      const f = await adapter(repoRoot);
      if (f === undefined || recorded === undefined) return undefined;
      const pr = await f.prView(recorded);
      return pr.state === "MERGED" ? pr : undefined;
    },
    paused: async (repoRoot) => mergingPaused(await forgeFor(repoRoot)),
    merge: async (repoRoot, call) => {
      const f = await adapter(repoRoot);
      if (f === undefined) throw new Error("no forge adapter for this clone");
      await f.prMerge(call.number, call.headOid, call.method, call.subject);
    },
    stateAfter: async (repoRoot, prNumber) => {
      const f = await adapter(repoRoot);
      if (f === undefined) return undefined;
      return (await f.prView(prNumber))?.state;
    },
    mergeCommitAfter: async (repoRoot, prNumber) => {
      const f = await adapter(repoRoot);
      if (f === undefined) return undefined;
      return (await f.prView(prNumber)).mergeCommitOid;
    },
    prAssociationAfter: async (repoRoot, prNumber) => {
      const f = await adapter(repoRoot);
      if (f === undefined) return undefined;
      const pr = await f.prView(prNumber);
      return prAssociation(pr.title, pr.body);
    },
    issueState: async (repoRoot, issue) => {
      const f = await adapter(repoRoot);
      if (f === undefined) throw new Error("no forge adapter for this clone");
      return (await f.issueView(issue)).state;
    },
    closeIssue: async (repoRoot, issue, comment) => {
      const f = await adapter(repoRoot);
      if (f === undefined) throw new Error("no forge adapter for this clone");
      if (f.issueClose === undefined) throw new Error("this forge does not support issue close");
      if (comment !== undefined) {
        const [marker = "", ...rest] = comment.split(/\r?\n/);
        const key = JSON.stringify([repoRoot, issue, marker]);
        if (!deliveredLandCloseComments.has(key)) {
          await deliverComment(repoRoot, issue, rest.join("\n"), "land-close", marker);
          deliveredLandCloseComments.add(key);
        }
      }
      await f.issueClose(issue);
    },
    toDraft: async (repoRoot, prNumber) => {
      const f = await adapter(repoRoot);
      if (f === undefined) throw new Error("no forge adapter for this clone");
      const pr = await f.prView(prNumber);
      mustBeFromHere(pr);
      await reusedDraftState(f, pr, true);
    },
    loadConfig: landConfig,
    judge: (repoRoot) => judgePolicy(repoRoot, { processGroup: true, ...leanChildOpts(headless) }),
    changedPaths: (root, branch, head) => mergeDeclaredGateFileChanges(execp, root, branch, head),
    // The shared gate on this process's executor: reads the allowlist at the run's base sha, so a run cannot
    // land its own PR by widening the file it is judged by.
    checkAuthor: (repoRoot, baseSha, author) =>
      heldForMergeAuthor({ exec: execp, cwd: repoRoot, baseSha, author }),
    // From the cache `primeMergeSubject` fills at wiring time. The format is the driver's ONE
    // conventional-subject parser and convention check — the commit-pr path derives its title the same
    // way; a lean merge inventing one would be a second parser disagreeing.
    mergeSubject: mergeSubjectFor,
  };
}
