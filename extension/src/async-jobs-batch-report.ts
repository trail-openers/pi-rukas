/**
 * async-jobs-batch-report — the batch report (#543 split, AGENTS.md §12).
 *
 * `formatBatchReport` renders one section per member of a `dispatch_parallel`
 * batch and a single shared footer. It shares every judgement with the
 * single-job report — the outcome headline, the truncation badge, the usage
 * and observed-work tags, and the developer gate line — by importing them
 * from async-jobs-report.ts rather than restating them, which is the property
 * that matters: a batch row and a single row must never describe the same
 * result differently. The operator-config `VIOLATION:` block is one of those
 * shared judgements (#2019) — a batch member whose run hijacked the operator's
 * git/gh config has to say so here as plainly as the single report does. A
 * member whose run THREW has no `DispatchResult` at all (`{ failed: true,
 * error }` — async-jobs-batch.ts), so it renders no block: the operator-config
 * restore for that member still ran and is recorded on the trace, not here.
 */

import {
  GATE_LINE,
  describeOutcome,
  fmtElapsed,
  fmtObservedWork,
  fmtTokens,
  fmtUsage,
  isFinishedDeveloper,
  isTruncatedNarration,
  refusalLoopBody,
  truncationBadge,
} from "./async-jobs-report.ts";
import {
  dispatchEmptyBody,
  hasDispatchFailureCause,
  isEmptyDispatchFailure,
  isEmptyDispatchResult,
  withDispatchCauseFallback,
} from "./dispatch-empty-cause.ts";
import { gateIntegrityReport } from "./gate-integrity.ts";
import type { DispatchResult } from "./types.ts";

export interface BatchReportInput {
  batchLabel: string;
  batchId: string;
  startedAt: number;
  members: Array<{
    jobId: string;
    label: string;
    result: DispatchResult | { failed: true; error: string; dispatch?: DispatchResult };
    /** #1015 — pre-computed git-state line for developer/ops members. */
    gitLine?: string;
  }>;
}

export function formatBatchReport(input: BatchReportInput): string {
  const ms = Date.now() - input.startedAt;
  const totalTokens = input.members.reduce((acc, m) => {
    if ("failed" in m.result) return acc;
    const u = m.result.usage;
    return acc + (u ? u.input + u.output + u.cacheRead + u.cacheWrite : 0);
  }, 0);
  const okCount = input.members.filter(
    (m) =>
      !("failed" in m.result) &&
      m.result.ok &&
      m.result.killCause !== "refusal-loop" &&
      !isEmptyDispatchFailure(m.result),
  ).length;
  const tokenTag = totalTokens > 0 ? ` · ${fmtTokens(totalTokens)} tokens` : "";
  const hasRefusalLoop = input.members.some(
    (m) => !("failed" in m.result) && m.result.killCause === "refusal-loop",
  );
  const head = `[ensemble:async] Batch \`${input.batchLabel}\` (batch ${input.batchId}) ${hasRefusalLoop ? "stopped with refusal-loop" : "finished"} — ${okCount}/${input.members.length} ok, ${fmtElapsed(ms)}${tokenTag}`;
  const sections = input.members.map((m) => {
    if ("failed" in m.result) {
      const cause =
        m.result.dispatch !== undefined &&
        (isEmptyDispatchResult(m.result.dispatch) || hasDispatchFailureCause(m.result.dispatch))
          ? dispatchEmptyBody(m.result.dispatch, hasDispatchFailureCause(m.result.dispatch))
          : undefined;
      return `=== ${m.label} (job ${m.jobId}) — FAILED ===\nerror: ${m.result.error.slice(-200)}${cause === undefined ? "" : `\ncause: ${cause}`}`;
    }
    const result = withDispatchCauseFallback(m.result);
    const turns = result.usage?.turns ?? 0;
    const elapsed = fmtElapsed(result.ms);
    // Same outcome description the single-job report uses. Before this, a child
    // killed by a 429 read as `fail (exit 0) · (no output)`, which hid the cause
    // completely and got the failure misdiagnosed as a bad prompt.
    const { status, bodyPrefix } = describeOutcome(result);
    const text = result.text?.trim();
    const failureCause = hasDispatchFailureCause(result);
    const emptyCause =
      isEmptyDispatchResult(result) || failureCause
        ? dispatchEmptyBody(result, failureCause && !result.text?.trim())
        : undefined;
    const refusalBody = refusalLoopBody(result);
    const body = bodyPrefix
      ? [
          bodyPrefix,
          ...(emptyCause !== undefined ? ["", emptyCause] : text ? ["", text] : []),
        ].join("\n")
      : refusalBody
        ? isEmptyDispatchResult(result)
          ? [refusalBody, ...(emptyCause === undefined ? [] : ["", emptyCause])].join("\n")
          : refusalBody
        : (emptyCause ?? text ?? "(no output)");
    // #546 — the same truncation tag the single-job report earns, so a
    // narration-tail child cannot hide inside a batch.
    const truncated =
      !result.killCause && !result.errorStop && text !== "" && isTruncatedNarration(text, turns);
    const badge = truncated ? truncationBadge(result) : "";
    const gitTail = m.gitLine ? `\n${m.gitLine}` : "";
    // The operator-config violations render in BOTH report shapes — the single
    // report does it via the same block (`async-jobs-report.ts`). A member of a
    // batch whose run hijacked the operator's git/gh config and got restored has
    // to be visible in the batch report too, and not only as a traceWarn line
    // nobody reads: silence here would make `dispatch_parallel` the way to
    // dispatch a hijack with no disclosure. Same `VIOLATION:` prefix, same
    // placement (after the body, before the footer), same reason — the status
    // line stays the member's own outcome, so a restored file never reads as a
    // failed dispatch.
    const violations = (result.operatorConfig ?? []).map((line) => `VIOLATION: ${line}`);
    const violationBlock = violations.length > 0 ? `\n${violations.join("\n")}` : "";
    const integrity = gateIntegrityReport(result);
    const integrityBlock = integrity === undefined ? "" : `\nGATE INTEGRITY: ${integrity}`;
    return `=== ${m.label} (job ${m.jobId}) — ${status} · ${turns} turns · ${elapsed}${fmtObservedWork(result)}${fmtUsage(result)}${badge} ===\n${body}${violationBlock}${integrityBlock}${gitTail}`;
  });
  // #911 — the gate line appears at most once in the shared footer: any
  // developer member that actually finished ("finished" via the shared
  // describeOutcome, not raw ok) is enough, and a batch of non-developers or
  // failed developers gets no gate line at all.
  const anyDeveloperFinished = input.members.some(
    (m) => !("failed" in m.result) && isFinishedDeveloper(m.label, m.result),
  );
  const footer = hasRefusalLoop
    ? "---\n(See /runs for full transcripts.)"
    : anyDeveloperFinished
      ? `---\n${GATE_LINE}\n\nYou started this async batch earlier. Continue the workflow.`
      : "---\nYou started this async batch earlier. Continue the workflow.";
  return `${head}\n\n${sections.join("\n\n")}\n\n${footer}`;
}
