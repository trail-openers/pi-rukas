import { buildFixPrompt, fencedIssueBody } from "./adversarial-prompts.ts";
import { adversarialFindingRows } from "./adversarial-verdict.ts";
import { runAdversarialLoop } from "./adversarial.ts";
import { inert } from "./lean-derive-inert.ts";
import {
  TICKET_REVIEW_LEFT_MAX,
  TICKET_REVIEW_ROW_MAX,
  type TicketReviewRecord,
} from "./lean-direct-fields.ts";
import { closeScratch, openScratch } from "./lean-direct-proof-review-tree.ts";
import type { DirectVerify } from "./lean-direct-verify.ts";
import type { BuildExec } from "./lean/build-types.ts";
import { leanChildOpts } from "./lean/child-opts.ts";
import { criteriaBlock } from "./lean/spec-blocks.ts";
import type { PiSpec } from "./lean/spec.ts";
import { type DispatchUsageRow, dispatchUsageRow } from "./lean/step-budget.ts";
import { NO_HOOKS } from "./lean/submodule-reads.ts";
import type { LensReviewSummary } from "./lens-review-format.ts";
import { runLensReview } from "./lens-review.ts";
import { admitLensRound } from "./lens-round-cap.ts";
import { makeRunId } from "./spawn.ts";
import { flattenAndClip } from "./text-flatten.ts";
import type { DispatchResult } from "./types.ts";
import { worktreePath } from "./worktree.ts";

export type { TicketReviewRecord } from "./lean-direct-fields.ts";

export interface TicketReviewRequest {
  round: 1 | 2;
  base: string;
  head: string;
  branch: string;
  issueBody?: string;
  criteria: string;
  context: string;
  childBoundMs?: number;
}

export interface TicketReviewRoundResult {
  complete: boolean;
  findings?: string[];
  why?: string;
  rows?: DispatchUsageRow[];
}

export interface TicketReviewDeliveredOptions {
  issue: number;
  base: string;
  head: string;
  branch: string;
  issueBody?: string;
  criteria: string;
  review: (request: TicketReviewRequest) => Promise<TicketReviewRoundResult>;
  diff: () => Promise<string>;
  fix: (prompt: string) => Promise<{ head: string; verify: DirectVerify }>;
  room: () => number;
}

const REQUIREMENTS =
  "Check every requirement of the issue against the change; a requirement that is not met is CRITICAL.";
const ROUTE =
  "On this route test files are dropped from the change by the driver on purpose, so a missing test is never a finding.";
const CORRECTION =
  "The change was corrected once after these findings. Read the whole change again, the correction included. For each finding say whether it is completely fixed; a finding fixed only in part is CRITICAL. Check every requirement of the issue against the change; a requirement that is not met is CRITICAL. Also look for what the correction itself broke.";

function clip(text: string): string {
  return flattenAndClip(text, TICKET_REVIEW_ROW_MAX);
}

const FINDING_ROW_MAX = 2000;

function findingsOf(rows: readonly string[] | undefined): string[] {
  return (rows ?? [])
    .map((row) => flattenAndClip(row, FINDING_ROW_MAX))
    .filter((row) => row !== "");
}

function listedFindings(findings: readonly string[]): string[] {
  if (findings.length <= TICKET_REVIEW_LEFT_MAX) return [...findings];
  const omitted = findings.length - TICKET_REVIEW_LEFT_MAX + 1;
  return [
    ...findings.slice(0, TICKET_REVIEW_LEFT_MAX - 1),
    `${String(omitted)} findings not listed`,
  ];
}

function recordFindings(findings: readonly string[]): string[] {
  return listedFindings(findings)
    .map(clip)
    .filter((row) => row !== "");
}

function whyOf(...parts: Array<string | undefined>): string | undefined {
  const why = parts
    .filter((part): part is string => part !== undefined && part.trim() !== "")
    .join("; ");
  return why === "" ? undefined : clip(why);
}

function contextOf(
  o: TicketReviewDeliveredOptions,
  round: 1 | 2,
  first: readonly string[],
): string {
  const issue =
    o.issueBody?.trim() === undefined ? "" : `\n\nIssue:\n${fencedIssueBody(o.issueBody)}`;
  const criteria = o.criteria === "" ? "" : `\n\nAcceptance criteria:\n${o.criteria}`;
  const firstRound = `\n\n${ROUTE} ${REQUIREMENTS}`;
  const correction =
    round === 1
      ? ""
      : `\n\nFindings from round 1:\n${listedFindings(first)
          .map((finding) => `- ${finding}`)
          .join("\n")}\n\n${CORRECTION}`;
  return `Review the whole change for issue #${String(o.issue)}.${issue}${criteria}${firstRound}${correction}`;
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
      });
      rows.push(...(result.rows ?? []));
      const why = whyOf(result.why);
      return {
        complete: result.complete === true,
        findings: findingsOf(result.findings),
        ...(why === undefined ? {} : { why }),
      };
    } catch (err) {
      return { complete: false, why: `ticket review could not run: ${(err as Error).message}` };
    }
  };

  const firstHead = o.head;
  const firstContext = contextOf(o, 1, []);
  const first = await round(firstHead, 1, []);
  const firstFindings = first.findings ?? [];
  if (firstFindings.length === 0) {
    return {
      record: {
        rounds: 1,
        complete: first.complete,
        left: [],
        ...(first.why === undefined ? {} : { why: first.why }),
      },
      rows,
    };
  }
  if (o.room() <= 0) {
    return {
      record: {
        rounds: 1,
        complete: first.complete,
        left: recordFindings(firstFindings),
        why: whyOf("no time left before the deadline for a fix round", first.why),
      },
      rows,
    };
  }

  let fixed: { head: string; verify: DirectVerify };
  try {
    const prompt = buildFixPrompt({
      findings: listedFindings(firstFindings).join("\n\n"),
      context: firstContext,
      diff: await o.diff(),
      round: 1,
      ...(o.issueBody === undefined ? {} : { issueBody: o.issueBody }),
      reviewCriteria: o.criteria,
      diffRange: { base: o.base, head: firstHead },
    });
    fixed = await o.fix(prompt);
  } catch (err) {
    return {
      record: {
        rounds: 1,
        complete: first.complete,
        left: recordFindings(firstFindings),
        why: whyOf(`the fix round could not run: ${(err as Error).message}`, first.why),
      },
      rows,
    };
  }
  if (fixed.head === firstHead) {
    return {
      record: {
        rounds: 1,
        complete: first.complete,
        left: recordFindings(firstFindings),
        why: whyOf("the fix round left no new commit", first.why),
      },
      rows,
    };
  }

  const second = await round(fixed.head, 2, firstFindings);
  const left = second.complete
    ? (second.findings ?? [])
    : [...firstFindings, ...(second.findings ?? [])];
  return {
    record: {
      rounds: 2,
      complete: second.complete,
      left: recordFindings([...new Set(left)]),
      ...(second.why === undefined ? {} : { why: second.why }),
    },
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
  room: () => number;
  exec: BuildExec;
  wt: string;
  child: (prompt: string) => Promise<boolean>;
  foldAt: (at: string, nonTest: number) => Promise<{ report?: { files: readonly unknown[] } }>;
  readHead: () => Promise<string>;
  askGate: () => Promise<DirectVerify>;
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
    room: o.room,
    diff: () =>
      o
        .exec("git", {
          argv: [...NO_HOOKS, "diff", "--binary", o.base, head],
          cwd: o.wt,
          timeout: 30_000,
          maxBuffer: 16 * 1024 * 1024,
        })
        .then((result) => result?.stdout ?? "")
        .catch(() => ""),
    fix: async (prompt) => {
      await o.child(prompt);
      const at = (await o.foldAt(head, -1)).report?.files.length ? await o.readHead() : "";
      if (at === "" || at === head) return { head, verify };
      head = at;
      verify = await o.askGate();
      return { head, verify };
    },
  });
  return { ...reviewed, head, verify };
}

/** A short, inert disclosure shared by the step reason and the hand-back. */
export function ticketReviewDisclosure(record: TicketReviewRecord, limit = 3): string {
  const rows = record.left.slice(0, limit);
  const dropped = record.left.length - rows.length;
  const list = rows.join("; ");
  const more = dropped > 0 ? ` / +${String(dropped)} more` : "";
  return [
    list === "" ? undefined : `ticket review left: ${inert(list)}${more}`,
    record.why === undefined ? undefined : `ticket review: ${inert(record.why)}`,
  ]
    .filter((part): part is string => part !== undefined)
    .join("; ");
}

interface ProductionRoundOptions extends TicketReviewRequest {
  repoRoot: string;
  ledgerCwd: string;
  issue: number;
  exec: BuildExec;
  headless: boolean;
}

function adversarialRow(result: DispatchResult): DispatchUsageRow {
  return { ...dispatchUsageRow(result), role: "adversarial-review" };
}

function lensRow(summary: LensReviewSummary, complete: boolean): DispatchUsageRow {
  return dispatchUsageRow({
    role: "lens-review",
    ok: complete,
    text: "",
    toolUses: [],
    ms: summary.lenses.reduce((total, lens) => total + lens.ms, 0),
    exitCode: 0,
    usage: summary.usage,
  });
}

function lensFindings(summary: LensReviewSummary): string[] {
  const blocking =
    summary.verdict === "ISSUES_FOUND" || summary.verdict === "CRITICAL_ISSUES_FOUND";
  if (!blocking) return [];
  const rows = summary.findings
    .filter((finding) => finding.severity === "HIGH" || finding.severity === "CRITICAL")
    .map(
      (finding) =>
        `${finding.severity} ${finding.path}:${String(finding.line ?? "?")} ${finding.title}${finding.description === undefined ? "" : ` — ${finding.description}`}`,
    );
  return rows.length === 0 ? [`CRITICAL lens review: ${summary.verdict}`] : rows;
}

async function adversarialReviewer(
  o: ProductionRoundOptions,
  scratch: string,
): Promise<TicketReviewRoundResult> {
  const rows: DispatchUsageRow[] = [];
  let why: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await runAdversarialLoop(
        {
          reportOnly: true,
          reportVerdict: "terminal",
          base: o.base,
          head: o.head,
          workCwd: scratch,
          branch: o.branch,
          issueBody: o.issueBody,
          reviewCriteria: o.criteria,
          context: o.context,
          processGroup: true,
          workCycleTrust: leanChildOpts(o.headless).workCycleTrust,
          ...(o.childBoundMs === undefined ? {} : { childBoundMs: o.childBoundMs }),
        },
        new AbortController().signal,
        makeRunId(),
      );
      rows.push(adversarialRow(result));
      const verdict = result.adversarialRounds?.[0];
      const readable =
        result.loopOutcome !== "infra-failure" &&
        result.loopOutcome !== "invalid-input" &&
        verdict?.verdictParsed === true;
      const findingRows = adversarialFindingRows(result.text);
      if (readable)
        return {
          complete: true,
          findings:
            result.loopOutcome === "rejected"
              ? findingRows.length > 0
                ? findingRows
                : [`CRITICAL adversarial review: ${result.text || "rejected"}`]
              : [],
          rows,
        };
      why = result.text || "the adversarial reviewer returned no readable verdict";
    } catch (err) {
      why = `the adversarial reviewer could not run: ${(err as Error).message}`;
    }
  }
  return { complete: false, why, rows };
}

async function lensReviewer(
  o: ProductionRoundOptions,
  scratch: string,
): Promise<TicketReviewRoundResult> {
  const rows: DispatchUsageRow[] = [];
  let why: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const admission = await admitLensRound({ cwd: o.ledgerCwd, head: o.head });
    if (!admission.admitted)
      return {
        complete: false,
        why: admission.refusal.note ?? "lens round admission refused",
        rows,
      };
    let ledgerWrite: Promise<import("./lens-ledger.ts").LensLedgerOutcome> | undefined;
    let released = false;
    try {
      const summary = await runLensReview({
        cwd: scratch,
        ledgerCwd: o.ledgerCwd,
        base: o.base,
        head: o.head,
        full: true,
        branch: o.branch,
        context: o.context,
        processGroup: true,
        workCycleTrust: leanChildOpts(o.headless).workCycleTrust,
        childBoundMs: o.childBoundMs,
        identityHead: o.head,
        overrideCap: admission.overrideCap,
        ledgerKey: admission.key,
        onLedgerWrite: (write) => {
          ledgerWrite = write;
        },
      });
      const ledger =
        ledgerWrite === undefined ? undefined : await ledgerWrite.catch(() => undefined);
      const releaseNote = await admission.release(ledgerWrite);
      released = true;
      rows.push(lensRow(summary, summary.verdict === "APPROVED"));
      const incomplete =
        summary.noReview === true ||
        summary.unrecorded === true ||
        summary.verdict === "REVIEW_INCOMPLETE" ||
        summary.verdict === "REVIEW_INCOMPLETE_STREAK" ||
        summary.verdict === "ROUND_CAP_REACHED" ||
        ledger?.recorded !== true;
      if (!incomplete) return { complete: true, findings: lensFindings(summary), rows };
      why = releaseNote ?? summary.note ?? `lens review ended ${summary.verdict}`;
    } catch (err) {
      why = `the lens reviewer could not run: ${(err as Error).message}`;
    } finally {
      if (!released) await admission.release(ledgerWrite);
    }
  }
  return { complete: false, why, rows };
}

/** Production round: two isolated reviewers, with ledger admission kept in the run repo. */
export async function runTicketReviewRound(
  o: ProductionRoundOptions,
): Promise<TicketReviewRoundResult> {
  const started = Date.now();
  const stamp = started;
  const adversarialScratch = worktreePath(
    o.repoRoot,
    `lean-${String(o.issue)}-ticket-adversarial-${String(stamp)}-${String(o.round)}`,
  );
  const lensScratch = worktreePath(
    o.repoRoot,
    `lean-${String(o.issue)}-ticket-lens-${String(stamp)}-${String(o.round)}`,
  );
  try {
    const opened = await Promise.all([
      openScratch({ exec: o.exec }, o.repoRoot, adversarialScratch, o.head),
      openScratch({ exec: o.exec }, o.repoRoot, lensScratch, o.head),
    ]);
    if (!opened[0] || !opened[1])
      return { complete: false, why: "could not create a ticket review scratch tree" };
    const childBoundMs =
      o.childBoundMs === undefined ? undefined : o.childBoundMs - (Date.now() - started);
    if (childBoundMs !== undefined && childBoundMs <= 0)
      return { complete: false, why: "no time left before the deadline for ticket reviewers" };
    const bounded = { ...o, ...(childBoundMs === undefined ? {} : { childBoundMs }) };
    const [adversarial, lens] = await Promise.all([
      adversarialReviewer(bounded, adversarialScratch),
      lensReviewer(bounded, lensScratch),
    ]);
    return {
      complete: adversarial.complete && lens.complete,
      findings: [...(adversarial.findings ?? []), ...(lens.findings ?? [])],
      why: whyOf(adversarial.why, lens.why),
      rows: [...(adversarial.rows ?? []), ...(lens.rows ?? [])],
    };
  } finally {
    closeScratch(adversarialScratch);
    closeScratch(lensScratch);
  }
}
