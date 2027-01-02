/**
 * headless/result — the JSON projection of one issue's state file (headless S4,
 * #1024). Pure: reads a WorkState, never writes. `stdout` carries exactly one
 * JSON document built from these projections (resultDocument).
 *
 * #1326 — the result is the host contract; the state file is not. Everything a
 * host needs to act on an outcome is projected here (typed `cap`, `failedStep`,
 * `branch`, `prUrl`, summed `usage`, `resumable`) so it never reads the state
 * file or pi-rukas source.
 */

import { gateIntegrityEventsFromEventLog } from "../gate-integrity.ts";
import type { ResourceReport } from "../resource-budget.ts";
import type { GateIntegrityEvent } from "../types.ts";
import type { UsageTotals } from "../usage-fold.ts";
import type { CauseClass } from "../work-driver-cause-table.ts";
import { handoffMarker, parseHandoffMarker } from "../work-driver-handoff-channel.ts";
import type { CommentsReport } from "../work-driver-issue-comments.ts";
import type { WorkStep } from "../workflow-state-events.ts";
import type { WorkState } from "../workflow-state.ts";
import { type HeadlessCap, capStep } from "./caps.ts";
import type { FailingCheck } from "./cycle-activity.ts";
import { lastEvent } from "./exit-code.ts";
import type { ResultFailure } from "./failure.ts";
import type { GatesResult } from "./work-lean-gates.ts";

/**
 * Version of the --json result schema. Bump on any change to the result shape.
 * v2 (#1326): top-level `schemaVersion`, `buildCommit` and `buildVersion`; per
 * issue a typed `cap`, `failedStep`, `prUrl`, `usage` and `resumable`.
 * v3 (#1327): per issue `parkReason` and `handoff` (channel, marker, body).
 * v4 (#1384): the cap `wall-clock` is renamed `lens-review-timeout` — it was
 * the lens-review fix loop's budget, and a host read it as its own cycle clock.
 * v5 (#1560): the cap `developer-timeout` is renamed `spawn-backstop` (it names
 * the 2-h spawn backstop, not a developer bound), and the per-child run bound
 * adds the template `child-timeout:<step>`.
 * Additive, no bump: top-level `resources` (#1325); per issue `failure`
 * (#1367), `usage.byRole` (#1368), `continuedPr` (#1468) and the cause fields
 * `causeClass`, `causeReason`, `causeEvidence`, `userAction` (#1675); `usage`
 * `toolCalls`/`toolErrors` and per issue `driver` (`features.usageTools`); `comments`.
 */
export const RESULT_SCHEMA_VERSION = 5 as const;

/**
 * The only two prose line shapes a text-mode child is allowed onto the host's
 * stdout. `formatResultDocument` (ensure-result.ts) emits exactly these, the
 * summary first and the optional error line second, and `proseLinesBefore`
 * (supervise.ts) forwards only lines that carry one of them — so the producer
 * and the consumer read the SAME two constants. A literal in either module
 * would let one side rename a prefix and silently turn every text-mode run
 * into a document-only stream. They live here, next to `RESULT_SCHEMA_VERSION`,
 * because both the producer and the consumer already import this module, and
 * neither imports the other.
 */
export const SUMMARY_PREFIX = "pi-rukas-headless:";
export const ERROR_PREFIX = "error:";

/** Token and cost totals over a set of dispatches, and how many there were. */
export type { UsageTotals } from "../usage-fold.ts";

/**
 * Totals over every dispatch the cycle recorded, and the same sums per dispatch
 * `role` (#1368), so the rows add up to the total.
 *
 * The SHAPE this name has always had is kept literally, not aliased to the
 * shared fold's `{total, byRole}`: every existing reader of the host contract —
 * `test-headless-failure-usage.ts`, `test-headless-gates.ts`, and whatever the
 * host that drives `work` headless parses — all read `usage.input` and
 * `usage.dispatches` FLAT, and `result.ts`
 * is the one module of this slice whose observable output must not change at
 * all. What is shared is the arithmetic: `foldUsage` does the counting and the
 * per-role fold once, and `usageOf` below re-exports its `total` and `byRole`
 * under the flat names.
 */
export type ResultUsage = UsageTotals & { byRole: Record<string, UsageTotals> };

export interface StepTiming {
  step: string;
  startedAt: string;
  endedAt: string;
}

/**
 * #1327 — the handoff the cycle emitted. With `channel: "host"` pi-rukas
 * posted no handoff comment and applied no label: delivering `body` is the host's job.
 */
export interface HandoffResult {
  channel: "forge" | "host";
  /** `<!-- pi-rukas:handoff issue=N cap=<cap> -->`, the first line of `body`. */
  marker: string;
  /**
   * The full handoff markdown, from the driver's own record of this cycle's
   * handoff (never re-read from `bodyFile`, which an earlier cycle may have
   * written). Absent only on a handoff recorded before #1327: `bodyError` says so.
   */
  body?: string;
  /** Reviewer gate-integrity events, separate from the handoff verdict. */
  gateIntegrityEvents?: GateIntegrityEvent[];
  /** Present instead of `body` when the cycle recorded no body. */
  bodyError?: "not-recorded" | "refused";
  /**
   * #1820 round 3 — WHY the body was refused, present next to
   * `bodyError: "refused"`: the matcher's category or denylist line, never the
   * term. Without it a host sees a post failure that reads exactly like a
   * transport outage and retries a publish the guard will refuse again.
   */
  bodyRefusalReason?: string;
  /** Diagnostic path for a person, like `stateFile`. */
  bodyFile?: string;
  /** Forge channel: the comment pi-rukas posted (or an earlier identical park's). */
  commentUrl?: string;
  /** Forge channel: `needs-human-attention` was verified on the issue (and PR). */
  labelApplied: boolean;
  /**
   * #1696 — present on the `host` channel instead of a failure: pi-rukas applies
   * no `needs-human-attention` label there BY CONTRACT (the host owns that
   * channel, docs/headless.md), so `labelApplied: false` is a decline, not an
   * outage. A host that wants re-runs refused applies the label itself.
   *
   * #2173 (C4) — `"issue-closed"` is the other decline: a person closed the
   * issue (#1472), so no attention label is owed and `labelApplied: true` on
   * such an event is the seed for a deliberate decline, never a verified apply.
   * A consumer must treat either value as "nothing was asked of the forge".
   */
  labelSkipped?: "host-channel" | "issue-closed";
  /**
   * #1743 — present when this park repeats one already recorded: how many
   * cycles have parked this (cap, reason, issue text), when the first did, and
   * the marker the last one published. A host uses it to tell a re-report from
   * a first report; the third identical park is REFUSED at the pre-loop guard
   * (cap `repeat-park`) rather than delivered a third time. Absent on the
   * first park of its kind. See work-driver-park-memory.ts.
   */
  repeat?: { count: number; firstAt: number; marker: string };
}

export interface IssueResult {
  issue: number;
  /** `not-started`: the group member had no state file (the driver never persisted one). */
  status: WorkState["pipelineState"]["status"] | "not-started";
  /** The last cap hit, from the vocabulary `--capabilities` publishes (caps.ts). */
  cap?: HeadlessCap;
  /** An intent park's machine reason (`underspecified`, `too-large`, …). */
  parkReason?: string;
  /** The step the cycle stopped in, when it did not merge. */
  failedStep?: WorkStep;
  /** #1367 — why the cycle stopped on `cap`, as stable fields (failure.ts). */
  failure?: ResultFailure;
  /**
   * #1675 — who can act on the stop: `issue`, `change`, `environment` or
   * `pi-rukas` (work-driver-cause-table.ts). Absent for a cycle that is not a
   * failure (awaiting merge). Independent of `failure.kind`, which is unchanged.
   */
  causeClass?: CauseClass;
  /** #1675 — one plain sentence: why the cycle stopped. */
  causeReason?: string;
  /** #1675 — bounded, redacted evidence: the failing checks, the denied command, the provider's words. */
  causeEvidence?: string[];
  /** #1675 — what the user can do; null for a pi-rukas defect (it is ours, not the user's). */
  userAction?: string | null;
  branch?: string;
  prNumber?: number;
  /** The PR's web URL, only when it is unambiguous. */
  prUrl?: string;
  /**
   * #1920 — is the PR ready, a draft, or is there no PR at all? OPTIONAL, and
   * `work` writes none of it: the classic driver reaches a merge or a park and
   * its cap already says which, so it has no need of the field and its output
   * is unchanged. The lean engine has that need — it exits 10 for every run
   * that reaches `publish` (its `review`/`ci`/`land` steps are not built), so
   * exit 10 covers a green PR waiting for a merge, a draft behind unverified
   * bytes, and a run that opened nothing, and no other typed field separates
   * them. `work-lean-result.ts` fills it; a host told to read it reads
   * `--capabilities`' `features.workLeanResultSchema` first.
   */
  prState?: "ready" | "draft" | "none";
  /** Did the run's review judge every lens it was bought, ON THE HEAD THE PR NOW STANDS ON?
   * `false` when the NEWEST `review` step never answered at all (a step that ended on a throw), when its verdict does not cover the head the PR now stands on, or when the
   * log holds no `review` step at all (publish is followed by review, so a ready PR with none
   * was never reviewed); `true` only where the step's own record says the review finished on
   * the head that shipped. Which head-reading the record gets — identity of its own wave's
   * head against the newest decided publish, or log position for a record that names no head
   * of its own push — is `reviewCompleteOf`'s algorithm, stated once in its jsdoc
   * (`work-lean-pr.ts`); this field documents the host contract, not a second rule.
   * Lean-only, and written only on the two arms
   * that carry a cap: absent on a build from before the field existed, and on any run whose document carries no cap (a merge,
   * a draft, a run that never reached `publish`) — where there is no cap to pair it with,
   * `prState` and `status` are the answer. Read it beside `cap`: `false` pairs with
   * `review-incomplete` and `true` with `awaiting-human-merge`, and no other document carries
   * the key. */
  reviewComplete?: boolean;
  /**
   * The run's gate events, for a host that must not read `.pi/lean-state/<issue>.json`
   * (the driver's private persistence, no stability promise): every red with the tier
   * and criteria it failed on, the review's per-round severity counts and fix-wave heads,
   * and what the handback shipped.
   *
   * OPTIONAL and lean-only, and it is declared here rather than in `work-lean-result.ts`
   * because a key the projected object does not declare is a key the saved file would
   * carry without its shape ever being judged. `work` writes none of it. Absent on a
   * build from before the object existed; a host detects the field via
   * `--capabilities`' `features.leanGates`. Once present, a gates FIELD is `null` when
   * the record holds no value — the opposite rule to the two above, whose absence is
   * itself the answer, and docs/headless.md says which governs which.
   */
  gates?: GatesResult;
  /** Number of visits to each step that ran more than once; absent when none repeated. */
  roundsPerStep?: Record<string, number>;
  /** The most frequently failing check or gate, by stable name only. */
  mostFrequentFailingCheck?: FailingCheck;
  /**
   * The engine that ran the cycle: `classic` for `work`, `lean` for `work-lean`.
   * Absent where no engine ran (`not-started`, a refused start).
   */
  driver?: "classic" | "lean";
  /** Present whenever a state existed to sum. */
  usage?: ResultUsage;
  /**
   * Re-running `work <issue>` without `--restart` continues this cycle. False
   * on a refusal (exit 40: a live process owns the cycle) and when
   * PI_ENSEMBLE_RESUME=0.
   */
  resumable: boolean;
  /** Diagnostic path for a person. Not a host contract: do not parse the file. */
  stateFile: string;
  durationMs: number;
  steps: StepTiming[];
  exitCode: number;
  /** #1468 — the PR a `--continue-pr` cycle continued; `startHeadSha` is its head at the start. */
  continuedPr?: { number: number; headRefName: string; startHeadSha: string; mainlineSha: string };
  /** What explore did with the host's comments blob; absent when no manifest named one. */
  comments?: CommentsReport;
  /** Present once the cycle emitted a handoff (#1327). */
  handoff?: HandoffResult;
  /** Clarification questions (exit 11): the cap's bullet evidence, numbered q1, q2… */
  questions?: string[];
  /**
   * #1189 — present only when the runner detected a divergence between the
   * driver's in-memory terminal state and the on-disk state file. In that
   * case `exitCode` is 30 (EXIT.crash) regardless of `status`: the in-memory
   * state may be a clean terminal state (e.g. `merged`) that the on-disk
   * file contradicts — the 30 signals that the two disagree, not that the
   * driver crashed. The `state-diverged` error code is carried on the
   * top-level `HeadlessRunResult.error`, not on this result.
   */
  diverged?: boolean;
}

/** The JSON document `--json` writes to stdout. */
export interface ResultDocument {
  schemaVersion: typeof RESULT_SCHEMA_VERSION;
  /** The 40-hex commit the running build was made from, or null (build.ts). */
  buildCommit: string | null;
  /** The release version of the running build (extension/package.json). */
  buildVersion: string;
  exitCode: number;
  issues: IssueResult[];
  error?: { code: string; message: string };
  /** #1325 — the host budget and parallelism limits (added by the CLI; additive). */
  resources?: ResourceReport;
}

export function resultDocument(
  run: { exitCode: number; results: IssueResult[]; error?: { code: string; message: string } },
  build: { commit: string | null; version: string },
): ResultDocument {
  const doc: ResultDocument = {
    schemaVersion: RESULT_SCHEMA_VERSION,
    buildCommit: build.commit,
    buildVersion: build.version,
    exitCode: run.exitCode,
    issues: run.results,
  };
  if (run.error) doc.error = run.error;
  return doc;
}

/** The result for an issue that has no state to project. */
export function notStartedResult(
  issue: number,
  stateFile: string,
  exitCode: number,
  extra: Partial<IssueResult> = {},
): IssueResult {
  return {
    issue,
    status: "not-started",
    stateFile,
    durationMs: 0,
    steps: [],
    exitCode,
    resumable: false,
    ...extra,
  };
}

/** The marker the body actually carries, so the two can never disagree. */
function markerOf(body: string | undefined): string | undefined {
  const m = body ? parseHandoffMarker(body) : undefined;
  return m ? handoffMarker(m.issue, m.cap) : undefined;
}

/** The last handoff the cycle emitted, with its body. */
export function handoffOf(state: WorkState, cap: string | undefined): HandoffResult | undefined {
  const e = lastEvent(state, "handoff-emitted");
  if (!e) return undefined;
  const h: HandoffResult = {
    channel: e.delivery === "host" ? "host" : "forge",
    marker: markerOf(e.body) ?? handoffMarker(state.issue, cap),
    labelApplied: e.labelApplied,
  };
  const integrity = gateIntegrityEventsFromEventLog(state.eventLog);
  if (integrity.length > 0) h.gateIntegrityEvents = integrity;
  // #1696 — on the host channel a false label is the contract, not a failure;
  // say which, so a host does not report a decline as an outage.
  if (e.labelSkipped) h.labelSkipped = e.labelSkipped;
  if (e.bodyRefusal !== undefined) {
    // A refused body means NO comment was posted. Publish nothing as the handoff
    // text (the refusal is matcher output, not prose for a host) and say why
    // rather than printing an empty body as if it were the comment. The reason is
    // the matcher's category/line, which is the only part of a refusal that is
    // not itself the private text (#1820 round 3): a host needs to be able to
    // tell "remove the term from the issue" from "the forge was unreachable".
    h.bodyError = "refused";
    h.bodyRefusalReason = e.bodyRefusal;
  } else if (e.body !== undefined) h.body = e.body;
  else h.bodyError = "not-recorded";
  if (e.handoffBodyPath) h.bodyFile = e.handoffBodyPath;
  if (e.commentUrl) h.commentUrl = e.commentUrl;
  if (e.repeat)
    h.repeat = { count: e.repeat.count, firstAt: e.repeat.firstAt, marker: e.repeat.marker };
  return h;
}
