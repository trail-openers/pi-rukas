import { buildFixPrompt, fencedIssueBody } from "./adversarial-prompts.ts";
import { LEAN_CHECKPOINT_RULE } from "./developer-mutant-doctrine.ts";
import type { PublicTextCheck } from "./forge-comments.ts";
import { inert } from "./lean-derive-inert.ts";
import { TICKET_REVIEW_LEFT_MAX, type TicketReviewRecord } from "./lean-direct-fields.ts";
import { protectedPromptBlock } from "./lean-direct-prompt.ts";
import { ISSUE_AGE_NOTE, TESTS_NOTE } from "./lean-direct-proof-review-prompt.ts";
import type { DirectVerify } from "./lean-direct-verify.ts";
import { WITHHELD } from "./lean-public-words.ts";
import { clip, reviewData, whyOf } from "./lean-ticket-reviewers.ts";
import type { TicketReviewRequest, TicketReviewRoundResult } from "./lean-ticket-reviewers.ts";
import type { BuildExec } from "./lean/build-types.ts";
import { criteriaBlock } from "./lean/spec-blocks.ts";
import type { PiSpec } from "./lean/spec.ts";
import type { DispatchUsageRow } from "./lean/step-budget.ts";
import { NO_HOOKS } from "./lean/submodule-reads.ts";
import { resourceExhaustionSentence } from "./reviewer-resource-failures.ts";
import { redactSecrets } from "./secret-patterns.ts";
import { flattenAndClip } from "./text-flatten.ts";

export type { TicketReviewRecord } from "./lean-direct-fields.ts";
export type {
  TicketReviewRequest,
  TicketReviewRoundResult,
} from "./lean-ticket-reviewers.ts";
export { runTicketReviewRound } from "./lean-ticket-reviewers.ts";

export interface TicketReviewDeliveredOptions {
  issue: number;
  base: string;
  head: string;
  branch: string;
  issueBody?: string;
  criteria: string;
  review: (request: TicketReviewRequest) => Promise<TicketReviewRoundResult>;
  /** The run's kill signal, forwarded to every reviewer request. */
  signal?: AbortSignal;
  diff: () => Promise<string>;
  fix: (prompt: string) => Promise<{ head: string; verify: DirectVerify }>;
  room: () => number;
}

const REQUIREMENTS =
  "Check every requirement of the issue against the change; a requirement that is not met is CRITICAL.";
const CORRECTION =
  "The change was corrected once after these findings. Read the whole change again, the correction included. For each finding say whether it is completely fixed; a finding fixed only in part is CRITICAL. Check every requirement of the issue against the change; a requirement that is not met is CRITICAL. Also look for what the correction itself broke.";

const FINDING_ROW_MAX = 2000;

function findingsOf(rows: readonly string[] | undefined): string[] {
  return (rows ?? [])
    .map((row) => flattenAndClip(redactSecrets(row).text, FINDING_ROW_MAX))
    .filter((row) => row !== "");
}

/** Only the persisted list is capped; both review consumers receive every finding. */
function recordFindings(findings: readonly string[]): string[] {
  if (findings.length <= TICKET_REVIEW_LEFT_MAX)
    return findings.map(clip).filter((row) => row !== "");
  const omitted = findings.length - TICKET_REVIEW_LEFT_MAX + 1;
  return [
    ...findings.slice(0, TICKET_REVIEW_LEFT_MAX - 1).map(clip),
    `${String(omitted)} findings not listed`,
  ].filter((row) => row !== "");
}

function contextOf(
  o: TicketReviewDeliveredOptions,
  round: 1 | 2,
  first: readonly string[],
): string {
  const issue =
    o.issueBody?.trim() === undefined ? "" : `\n\nIssue:\n${fencedIssueBody(o.issueBody)}`;
  const criteria = o.criteria === "" ? "" : `\n\nAcceptance criteria:\n${reviewData(o.criteria)}`;
  const firstRound = `\n\n${TESTS_NOTE} ${REQUIREMENTS} ${ISSUE_AGE_NOTE}`;
  const correction =
    round === 1
      ? ""
      : `\n\nFindings from round 1:\n${reviewData(first.join("\n\n"))}\n\n${CORRECTION}`;
  return `Review the whole change for issue #${String(o.issue)}.${issue}${criteria}${round === 1 ? firstRound : `\n\n${TESTS_NOTE} ${ISSUE_AGE_NOTE}`}${correction}`;
}

function boundOf(room: () => number, round: 1 | 2): number | undefined {
  const left = room();
  if (!Number.isFinite(left)) return undefined;
  return Math.max(1, Math.floor(left / (round === 1 ? 3 : 2)));
}

/** Run the two whole-change reviews and, when needed, their one correction round. */
export async function reviewDelivered(
  o: TicketReviewDeliveredOptions,
): Promise<{ record: TicketReviewRecord; rows: DispatchUsageRow[] }> {
  const rows: DispatchUsageRow[] = [];
  let resourceExhaustedReviews = 0;
  const withResource = (record: TicketReviewRecord): TicketReviewRecord =>
    resourceExhaustedReviews > 0 ? { ...record, resourceExhaustedReviews } : record;
  const round = async (
    at: string,
    n: 1 | 2,
    first: readonly string[],
  ): Promise<TicketReviewRoundResult> => {
    try {
      const childBoundMs = boundOf(o.room, n);
      const result = await o.review({
        round: n,
        base: o.base,
        head: at,
        branch: o.branch,
        ...(o.issueBody === undefined ? {} : { issueBody: o.issueBody }),
        criteria: o.criteria,
        context: contextOf(o, n, first),
        ...(childBoundMs === undefined ? {} : { childBoundMs }),
        ...(o.signal === undefined ? {} : { signal: o.signal }),
      });
      rows.push(...(result.rows ?? []));
      const count =
        result.resourceExhaustedReviews ??
        (result.rows ?? []).reduce((total, row) => total + (row.resourceExhaustedReviews ?? 0), 0);
      resourceExhaustedReviews += count;
      const why = whyOf(result.why);
      return {
        complete: result.complete === true,
        findings: findingsOf(result.findings),
        ...(why === undefined ? {} : { why }),
        ...(count > 0 ? { resourceExhaustedReviews: count } : {}),
      };
    } catch (err) {
      return {
        complete: false,
        why: clip(`ticket review could not run: ${(err as Error).message}`),
      };
    }
  };

  const firstHead = o.head;
  const firstContext = contextOf(o, 1, []);
  const first = await round(firstHead, 1, []);
  const firstFindings = first.findings ?? [];
  if (firstFindings.length === 0) {
    return {
      record: withResource({
        rounds: 1,
        complete: first.complete,
        left: [],
        ...(first.why === undefined ? {} : { why: first.why }),
      }),
      rows,
    };
  }
  if (o.room() <= 0) {
    return {
      record: withResource({
        rounds: 1,
        complete: first.complete,
        left: recordFindings(firstFindings),
        why: whyOf("no time left before the deadline for a fix round", first.why),
      }),
      rows,
    };
  }

  let fixed: { head: string; verify: DirectVerify };
  try {
    const prompt = `${buildFixPrompt({
      findings: reviewData(firstFindings.join("\n\n")),
      context: firstContext,
      diff: await o.diff(),
      round: 1,
      ...(o.issueBody === undefined ? {} : { issueBody: o.issueBody }),
      reviewCriteria: o.criteria === "" ? undefined : reviewData(o.criteria),
      diffRange: { base: o.base, head: firstHead },
    })}\n\n${LEAN_CHECKPOINT_RULE}`;
    fixed = await o.fix(prompt);
  } catch (err) {
    return {
      record: withResource({
        rounds: 1,
        complete: first.complete,
        left: recordFindings(firstFindings),
        why: whyOf(`the fix round could not run: ${(err as Error).message}`, first.why),
      }),
      rows,
    };
  }
  if (fixed.head === firstHead) {
    return {
      record: withResource({
        rounds: 1,
        complete: first.complete,
        left: recordFindings(firstFindings),
        why: whyOf("the fix round left no new commit", first.why),
      }),
      rows,
    };
  }

  const second = await round(fixed.head, 2, firstFindings);
  const left = second.complete
    ? (second.findings ?? [])
    : [...firstFindings, ...(second.findings ?? [])];
  return {
    record: withResource({
      rounds: 2,
      complete: second.complete,
      left: recordFindings([...new Set(left)]),
      ...(second.why === undefined ? {} : { why: second.why }),
    }),
    rows,
  };
}

export interface TicketReviewDirectOptions {
  issue: number;
  base: string;
  head: string;
  verify: DirectVerify;
  branch: string;
  issueBody?: string;
  spec: PiSpec;
  review: TicketReviewDeliveredOptions["review"];
  signal?: AbortSignal;
  room: () => number;
  exec: BuildExec;
  wt: string;
  child: (prompt: string, share?: number, childBoundMs?: number) => Promise<boolean>;
  foldAt: (at: string, nonTest: number) => Promise<{ report?: { files: readonly unknown[] } }>;
  readHead: () => Promise<string>;
  askGate: () => Promise<DirectVerify>;
  /** The project's own protected globs, named in the fix round's brief beside the built-ins (#3269). */
  protectedPaths?: readonly string[];
}

/** Build the direct step's diff and fix hooks without growing that capped module. */
export async function reviewDirect(o: TicketReviewDirectOptions): Promise<{
  record: TicketReviewRecord;
  rows: DispatchUsageRow[];
  head: string;
  verify: DirectVerify;
}> {
  let head = o.head;
  let verify = o.verify;
  const reviewed = await reviewDelivered({
    issue: o.issue,
    base: o.base,
    head,
    branch: o.branch,
    ...(o.issueBody === undefined ? {} : { issueBody: o.issueBody }),
    criteria: criteriaBlock(o.spec),
    review: o.review,
    ...(o.signal === undefined ? {} : { signal: o.signal }),
    room: o.room,
    diff: () =>
      o
        .exec("git", {
          argv: [...NO_HOOKS, "diff", "--binary", o.base, head],
          cwd: o.wt,
          timeout: 30_000,
          maxBuffer: 16 * 1024 * 1024,
        })
        .then((result) => result.stdout),
    fix: async (prompt) => {
      const left = o.room();
      if (Number.isFinite(left) && left <= 0)
        throw new Error("no time left before the deadline for a fix round");
      const guard = protectedPromptBlock(o.protectedPaths);
      await o.child(
        guard === "" ? prompt : `${prompt}\n\n${guard}`,
        undefined,
        Number.isFinite(left) ? Math.max(1, Math.floor(left / 2)) : undefined,
      );
      const at = (await o.foldAt(head, -1)).report?.files.length ? await o.readHead() : "";
      if (at === "" || at === head) return { head, verify };
      head = at;
      verify = await o.askGate();
      return { head, verify };
    },
  });
  return { ...reviewed, head, verify };
}

/** Check each review row in the form the PR disclosure renders it. A refused row is one fixed
 * sentence; passing rows keep the checked text so path normalisation is not lost. */
export async function ticketReviewForPublish(
  record: TicketReviewRecord,
  check: (text: string) => Promise<PublicTextCheck | undefined>,
): Promise<TicketReviewRecord> {
  const left: string[] = [];
  for (const row of record.left) left.push((await check(inert(row)))?.text ?? WITHHELD);
  const why =
    record.why === undefined ? undefined : ((await check(inert(record.why)))?.text ?? WITHHELD);
  return { ...record, left, ...(why === undefined ? {} : { why }) };
}

/** A short, inert disclosure shared by the step reason and the hand-back. */
export function ticketReviewDisclosure(record: TicketReviewRecord, limit = 3): string {
  const rows = record.left.slice(0, limit);
  const dropped = record.left.length - rows.length;
  const list = rows.join("; ");
  const more = dropped > 0 ? ` / +${String(dropped)} more` : "";
  const resource =
    record.resourceExhaustedReviews === undefined || record.resourceExhaustedReviews === 0
      ? undefined
      : `reviewer resource exhaustion: ${resourceExhaustionSentence(record.resourceExhaustedReviews)}`;
  return [
    list === "" ? undefined : `ticket review left: ${inert(list)}${more}`,
    record.why === undefined ? undefined : `ticket review: ${inert(record.why)}`,
    resource,
  ]
    .filter((part): part is string => part !== undefined)
    .join("; ");
}
