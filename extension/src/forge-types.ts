/**
 * forge-types — normalized forge data model for the gh/glab adapter layer
 * (S2 of epic #608).
 *
 * Every operation in `forge.ts` returns these shapes regardless of which
 * forge is in use, so S4 (driver integration) never branches on field names.
 * The mapping between forge-native and normalized fields lives in
 * `forge-mapping.ts`; the types here define only the normalized side.
 */

import type { ForgeType } from "./forge-detect.ts";
import type { LabelListResult } from "./forge-label-ops.ts";
import type { NormalizedReview } from "./forge-reviews.ts";

/** Issue state, normalized across forges (gh `OPEN/CLOSED`, glab `opened/closed`). */
export type IssueState = "OPEN" | "CLOSED";

/** PR/MR state, normalized across forges (gh `OPEN/MERGED/CLOSED`, glab `opened/merged/closed`). */
export type PullRequestState = "OPEN" | "MERGED" | "CLOSED";

/**
 * Merge readiness, composed per forge (see `checkMergeReadiness` in
 * `forge-merge.ts`). `UNKNOWN` means "not yet determinable" — the caller
 * decides whether to retry; unreadable fields never map to UNKNOWN here,
 * they surface as `{ ok: false }`.
 */
export type MergeReadiness = "CLEAN" | "DIRTY" | "UNKNOWN";

/**
 * Options a filing may carry beyond the title and body (#1377).
 *
 * Declared in the types module so `Forge.issueCreate` can name it without an
 * import edge back to the plan layer: `plan-filing.ts` re-exports it for its
 * own callers, and the forge adapter stays free of plan-pipeline imports.
 */
export interface FileIssueOpts {
  /** Labels to create the issue with, in the one forge call. */
  labels?: string[];
  /**
   * The suffix this filing's claim marker and kept file carry.
   *
   * A caller that owns a claim of its own — the kept-spec rerun, which must be able
   * to refuse or restore the exact marker it wrote — passes its suffix in so the two
   * filings write ONE marker, removable by the owner. Absent, the filing mints its
   * own, exactly as before.
   */
  claimSuffix?: string;
}

export interface IssueListOpts {
  state?: string;
  /** Only issues with this label, and then with body, labels and timestamps; the plain list stays light. */
  label?: string;
}

/**
 * A normalized issue. Field names follow the GitHub `gh --json` convention
 * (which is also git-pkgs/forge's normalized vocabulary); the GitLab side
 * maps `iid → number`, `description → body`, `web_url → url`.
 */
export interface NormalizedIssue {
  number: number;
  title: string;
  body: string;
  state: IssueState;
  url: string;
  author: string | undefined;
  labels: NormalizedLabel[];
  createdAt: string | undefined;
  updatedAt: string | undefined;
}

/**
 * A normalized pull/MR. `headRefName` is the normalized head branch name
 * (gh GraphQL field; GitLab maps `source_branch` into it).
 */
export interface NormalizedPullRequest {
  number: number;
  title: string;
  body: string;
  state: PullRequestState;
  url: string;
  headRefName: string | undefined;
  baseRefName: string | undefined;
  author: string | undefined;
  /** GitHub: `mergeable` (TRUE/FALSE/UNKNOWN). GitLab: null (unavailable on list/view). */
  mergeable: "TRUE" | "FALSE" | "UNKNOWN" | null;
  /** GitHub: `mergeStateStatus` (CLEAN/DIRTY/BLOCKED/...). GitLab: null (composed instead). */
  mergeStateStatus: string | null;
  /** #1292 — a draft PR/MR. `undefined` when the forge's view did not say. */
  isDraft?: boolean;
  /** The commit the PR stands on. Only a view carries it: a `gh pr list` row, or a forge that does not say, leaves it out. */
  headRefOid?: string;
  /** The commit created by the merge, when the forge reports it after merging. */
  mergeCommitOid?: string;
  /** Does its head stand in another repository than its base? Absent when the forge did not say. */
  crossRepository?: boolean;
  labels: NormalizedLabel[];
  createdAt: string | undefined;
  updatedAt: string | undefined;
}

/**
 * A single status check. State is uppercased per the gh convention.
 *
 * There is deliberately no required/optional flag: `gh pr checks --json`
 * does not expose one (`isRequired` is not a field the subcommand supports,
 * and requesting it made every merge-evidence read fail closed — #745). GitLab
 * has no per-job "required" concept either, but it does have `allow_failure`,
 * which is the sibling fact: a job the pipeline tolerates failing cannot turn a
 * red pipeline green. Readiness still comes from the forge's own authoritative
 * signal (GitHub `mergeStateStatus`; GitLab the composed `detailed_merge_status`
 * in `forge-merge.ts`), which encodes each repo's required-check rules; the
 * per-check rows name what is failing/pending/skipped, and `blocking` says
 * whether a row could have failed anything. Only GitLab rows carry it — a GitHub
 * row never has the field, and `gradeGlJobState` takes the flag explicitly so a
 * caller cannot mistake an unmapped row for a non-blocking one.
 */
export interface NormalizedCICheck {
  name: string;
  /** Uppercased state (gh: `COMPLETE/IN_PROGRESS/QUEUED...`, glab pipeline job states uppercased). */
  state: string;
  /** Bucket when the forge reports one (gh: `pass/fail/pending/warning...`). */
  bucket?: string;
  /** A GitLab job that is NOT `allow_failure: true`. Absent only on gh rows. */
  blocking?: boolean;
  url?: string;
}

/**
 * A normalized CI run/pipeline. `conclusion` is undefined while the run is
 * still in flight; `status` is the forge's run-level state, uppercased.
 */
export interface NormalizedCIRun {
  id: number;
  name: string | undefined;
  /** Upper status: RUNNING, SUCCESS, FAILURE, CANCELED, SKIPPED, PENDING, QUEUED, MANUAL... */
  status: string;
  /** Terminal outcome, once decided: SUCCESS, FAILURE, CANCELED, NEUTRAL, SKIPPED, TIMED_OUT... */
  conclusion: string | null;
  url: string;
  headBranch: string | undefined;
}

/** A normalized label. `id` is undefined on GitLab (labels are keyed by name there). */
export interface NormalizedLabel {
  name: string;
  id: number | undefined;
  color: string | undefined;
  description: string | undefined;
}

/**
 * A normalized issue/PR comment (note). `url` is the web URL of the note
 * (GitHub: the canonical `…#issuecomment-<id>` form, usable as-is; GitLab:
 * the note's `web_url`). `id` is undefined where the forge does not expose
 * a stable numeric id in the list payload.
 */
export interface NormalizedComment {
  id: number | undefined;
  body: string;
  url: string | undefined;
  createdAt: string | undefined;
}

/**
 * Normalized repository settings relevant to merging. GitHub exposes three
 * independent booleans; GitLab exposes a merge-method enum plus a separate
 * squash enum. Both are surfaced here so callers can be forge-agnostic.
 */
export interface NormalizedRepo {
  name: string;
  owner: string;
  url: string;
  defaultBranch: string;
  squashMergeAllowed: boolean;
  mergeCommitAllowed: boolean;
  rebaseMergeAllowed: boolean;
  /**
   * GitLab-only: the merge-method enum value from the project
   * (`merge_method`: merge_commit / fast_forward_merge / squash).
   * undefined on GitHub.
   */
  mergeMethod?: string;
  /** GitLab-only: squash_option (squash_by_default / squash_and_commit / no_fast_forward). */
  squashOption?: string;
}

/**
 * Merge-readiness result. FAIL-CLOSED contract: any unreadable field, API
 * error, or unknown `detailed_merge_status` value yields `ok: false` —
 * never a guess. `ok: true` means every input field was read AND mapped.
 */
export type MergeReadinessResult =
  | { ok: true; readiness: MergeReadiness; detail: string; checks: NormalizedCICheck[] }
  | { ok: false; reason: string; checks: NormalizedCICheck[] };

// ── The adapter's operation surface ────────────────────────────────────────
//
// The `Forge` interface moved here from forge.ts (#1398, the 500-line gate) so
// the adapter's data model and its operation surface are documented in one
// place; forge.ts imports it and re-exports it for existing importers.

/**
 * The exec seam — the same shape as the driver's `VerifyExecFn`. Declared here
 * so the interface below is self-contained; forge.ts re-exports it.
 *
 * `argv` matches `ExecOpts.argv`: when present, `cmd` is the EXECUTABLE and
 * `argv` its arguments, run through execFile with no shell re-parse — so a
 * value that carries shell metacharacters reaches the CLI as the one word it
 * was. Without it, `cmd` is a shell string. An executor that silently drops
 * `argv` turns such a call into a bare `glab`, which prints usage and exits 1
 * (#1279), so the seam declares it rather than leaving it to the implementation.
 */
export type ForgeExecFn = (
  cmd: string,
  opts?: {
    cwd?: string;
    timeout?: number;
    maxBuffer?: number;
    shell?: string;
    argv?: string[];
    env?: NodeJS.ProcessEnv;
  },
) => Promise<{ stdout: string; stderr?: string }>;

export interface CiWatchOpts {
  /** Poll interval in ms (default 30_000). */
  pollMs?: number;
  /** Overall timeout in ms (default 30 min = 1_800_000). */
  timeoutMs?: number;
  /** Injectable clock (default `Date.now`). For tests. */
  now?: () => number;
  /** Injectable sleep (default `setTimeout`-based). For tests. */
  sleep?: (ms: number) => Promise<void>;
}

export type CiWatchResult =
  | { ok: true; run: NormalizedCIRun; terminal: boolean; timedOut: false }
  | { ok: true; run: NormalizedCIRun | undefined; terminal: false; timedOut: true };

/**
 * The adapter's operation surface: one method per forge operation, returning
 * the normalized shapes above regardless of which forge is in use. `unknown`
 * rejects every operation (the forge could not be resolved).
 */
export interface Forge {
  /** The resolved forge type (`unknown` → every operation rejects). */
  forge: ForgeType;
  /** The resolved host (from S1). */
  host: string | undefined;
  /** The owner: every namespace segment above the repo, joined with `/` — one
   *  segment on GitHub, and `group/sub`-style nesting on a GitLab subgroup. */
  owner: string;
  /** The repo (last path segment of the remote URL). */
  repo: string;
  /** The repo root the commands run in. */
  cwd: string;

  // Issues
  issueView(number: number): Promise<NormalizedIssue>;
  /**
   * #1377 — labels to create the issue with, passed to the create call so the
   * issue carries them from its first moment. This is the ONLY label channel:
   * the adapter deliberately has no construction-time `labels` field, which
   * would be a second source that could disagree with the per-call one (and
   * quietly win). `opts` is optional and its default is what keeps every
   * existing `issueCreate(title, body)` call site — and every test stub cast to
   * `Forge` — compiling and behaving unchanged.
   */
  issueCreate(title: string, body: string, opts?: FileIssueOpts): Promise<NormalizedIssue>;
  issueEdit(number: number, body: string): Promise<NormalizedIssue>;
  issueComment(number: number, body: string): Promise<string>;
  /** Close an issue, optionally leaving a closing comment through the ordinary comment writer. */
  issueClose(number: number, comment?: string): Promise<void>;
  /** #775 — list the issue's comments (idempotency check before re-posting). */
  issueComments(number: number): Promise<NormalizedComment[]>;
  /** The bodies of the issue comments this account wrote itself. */
  ownIssueComments(number: number): Promise<string[]>;
  /**
   * #2940 — the ONE read of an issue's full text: its description plus the
   * overflow comment(s) the issue's own author posted under the fixed
   * full-spec marker (the comment a compact filing carries the rest of the spec
   * in). Implemented per forge behind this seam, and the only read that answers
   * "what text does this ticket carry?": the bytes lean's direct prompt and the
   * direct certificate's spec reader see are these, so a spec filed as a compact
   * body plus an overflow comment reads identically to one filed as a single
   * body. A marker posted by another author contributes nothing — anyone can
   * write the line, and a reader that trusted the text alone would let a stranger
   * replace a ticket's contract.
   */
  issueText(number: number): Promise<string>;
  /** `allStates` (#1471) searches closed issues too; the default is open ones only. */
  issueSearch(query: string, opts?: { allStates?: boolean }): Promise<NormalizedIssue[]>;
  /**
   * #2160 — the repo's issues with their state. `state` is the CLI's own
   * spelling (`open`/`closed`/`all`); absent means the CLI default. Backs the
   * `forge_read` tool's `issue_list` verb — the list read `issueSearch` never
   * covered, because "what is open" is not the same question as a search.
   */
  issueList(opts?: IssueListOpts): Promise<NormalizedIssue[]>;
  /**
   * The SAME command as `issueList`, answering the forge's own bytes rather
   * than mapped rows. The `forge_read` list verbs need both: the rows to hand
   * the caller, and the reply's row count to decide whether the page came back
   * FULL (`gh`/`glab` stop at the page size, and the mapped rows cannot show
   * that). One command string runs on both paths, from one builder.
   */
  issueListRaw(opts?: IssueListOpts): Promise<string>;
  /** The raw-bytes twin of `issueSearch`; see `issueListRaw`. */
  issueSearchRaw(query: string, opts?: { allStates?: boolean }): Promise<string>;

  // Pull requests / MRs
  prView(number: number): Promise<NormalizedPullRequest>;
  prList(opts?: { state?: string; sourceBranch?: string }): Promise<NormalizedPullRequest[]>;
  /** The raw-bytes twin of `prList`; see `issueListRaw`. */
  prListRaw(opts?: { state?: string; sourceBranch?: string }): Promise<string>;
  prCreate(
    title: string,
    headBranch: string,
    body: string,
    opts?: { baseBranch?: string; draft?: boolean },
  ): Promise<NormalizedPullRequest>;
  /** Judge one piece of driver-authored text without writing it. */
  checkPublicText(label: string, text: string): Promise<{ text: string; rewritten: boolean }>;
  /** #1292 — mark a draft PR/MR ready for review (idempotent on a ready one). */
  prReady(number: number): Promise<void>;
  /**
   * #1398 — put the cycle's own PR/MR back to draft (the inverse of
   * `prReady`, so a review that runs again after the PR was marked ready is
   * never running on a mergeable PR). Rejects on a non-zero exit — the
   * re-arm treats that as a halt, never a no-op.
   */
  prDraft(number: number): Promise<void>;
  prMerge(
    number: number,
    // #1533 — the head OID the merge must match. Declared BEFORE the optional
    // `subject` because a REQUIRED parameter may not follow an optional one:
    // this ordering is what makes an unpinned merge a compile error at every
    // call site instead of an undefined that silently builds the old command.
    /** The PR head OID the merge must match; REQUIRED. */
    headOid: string,
    method?: "squash" | "merge" | "rebase",
    subject?: string,
  ): Promise<string>;
  prDiff(number: number): Promise<string>;
  prChecks(number: number): Promise<NormalizedCICheck[]>;
  /**
   * The job rows of ONE named pipeline, plus the commit that pipeline reports it
   * built — the evidence a caller needs to say the rows it graded are the head's.
   *
   * `prChecks` reaches a pipeline through the MR's pipelines LIST and keeps only
   * the rows, so on a project that runs tag- or schedule pipelines its rows can
   * belong to a foreign commit. GitLab's `/pipelines/:id` row carries the `sha`
   * that the jobs list does not. Optional because only GitLab has pipelines by id;
   * a GitHub caller reads checks per PR and has no such arm. `truncated` is true
   * when the list ran past the page the read asked for — see `GlJobsRead` in
   * `forge-pipeline.ts`: a truncated list is no one's evidence.
   */
  glPipelineJobs?(pipelineId: number): Promise<{
    rows: NormalizedCICheck[];
    truncated: boolean;
    pipelineSha: string | undefined;
  }>;
  /** #775 — list the PR/MR's review comments (the seam for PR handoff posts). */
  prComments(number: number): Promise<NormalizedComment[]>;
  /**
   * #2160 — the PR's reviews / the MR's approvals. Distinct from
   * `prComments`: a comment is discussion, a review is a verdict, and a helper
   * that cannot tell them apart reads the wrong thing and reports the wrong
   * approval state. Backs the `forge_read` tool's `pr_reviews` verb.
   */
  prReviews(number: number): Promise<NormalizedReview[]>;
  /** #775 — post a comment on the PR (the in-process handoff fallback seam). */
  prComment(number: number, body: string): Promise<string>;

  // CI
  ciWatch(runId: number, opts?: CiWatchOpts): Promise<CiWatchResult>;
  ciRun(id: number): Promise<NormalizedCIRun>;
  /**
   * #2160 — the failed-job log text of one CI run / pipeline: the
   * concatenated failed-job log on GitHub (`gh run view --log-failed`), the
   * per-job traces joined on GitLab. `""` means "no job failed" — a real
   * answer, not an error. Backs the `forge_read` tool's `ci_run_log` verb.
   */
  ciRunLog(id: number): Promise<string>;

  // Merge readiness (SAFETY-CRITICAL)
  mergeReadiness(number: number, opts?: { maxBuffer?: number }): Promise<MergeReadinessResult>;
  /**
   * The raw MR row of the most recent `mergeReadiness` of this number, or
   * `undefined` when this adapter never read it. The normalized shapes drop
   * every composition field and the pipeline, so the caller that must name the
   * commit its verdict is about can only read it from the reply the
   * readiness path already consumed — a second read of a moving MR would be a
   * second moment. GitLab-only in practice: the GitHub readiness read is a
   * different command with `headRefOid` already in its result.
   */
  lastMrRow?(number: number): unknown;

  // Labels
  /**
   * #1377 — the repo's label NAMES and whether the read may have stopped at a
   * page boundary, for the pre-filing existence check. Returns `{ names: [],
   * truncated: false }` for a repo with no labels; THROWS when the CLI output is
   * not a JSON array, so an unreadable list can never read as "these labels
   * don't exist". See `LabelListResult` in `forge-label-ops.ts`.
   */
  labelList(): Promise<LabelListResult>;
  labelCreate(name: string, color: string): Promise<NormalizedLabel | undefined>;
  labelAdd(target: "issue" | "mr", number: number, name: string): Promise<void>;
  labelRemove(target: "issue" | "mr", number: number, name: string): Promise<void>;

  // Repo settings
  repoSettings(): Promise<NormalizedRepo>;
}
