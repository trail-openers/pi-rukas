/**
 * lens-review-finish — the ONE exit path of the lens review (the #966
 * single-finish-path invariant), split from lens-review.ts (the 500-line
 * gate).
 *
 * `runLensReview` routes EVERY run shape through `finishLensReview`: it
 * writes the ledger entry (fire-and-forget in production — the write is a
 * side effect, never a gate on the result) and posts the #973 residual-findings
 * disclosure for ISSUES_FOUND, plus the reviewer resource-exhaustion count for
 * any verdict when a review was affected.
 * #980 — the branch arrives ALREADY RESOLVED (the shared `resolveReviewBranch`
 * outcome computed once in `runLensReview`), so the ledger write and the
 * disclosure marker key on the SAME branch string by construction; when it
 * is undefined the ledger write skips (traced) and the summary carries the
 * VISIBLE "disclosure NOT posted" note instead of the pre-#980 silent skip.
 *
 * #966 — the ledger's `passed` is derived from the RESOLVED verdict (via
 * `lensPassed` inside `writeLensLedgerEntry`), and every run shape that fails,
 * aborts or kills its lenses reaches this exit with a REVIEW_INCOMPLETE
 * verdict, so the `passed:true` path is protected by construction: no caller
 * feeds this exit a passing verdict for an all-fail/all-abort run. The only
 * remaining path that writes nothing is the unresolvable-branch skip (the
 * "not recorded" note makes it VISIBLE where the pre-#980 skip was silent),
 * and the disclosure note is the one visible path in place of a post.
 *
 * #984 — `finishLensReview` returns a `{ summary, ledgerWrite }` tuple: the
 * `ledgerWrite` promise is the test-only await seam for the fire-and-forget
 * write (see `writeLensLedgerEntry` — the promise is the #984 test seam).
 */

import { mergeGateIntegrityEvents } from "./gate-integrity.ts";
import { DETACHED_KEY_PREFIX } from "./lens-budget-key.ts";
import {
  type LensLedgerOutcome,
  type LensPatchIdentity,
  writeLensLedgerEntry,
} from "./lens-ledger.ts";
import type { LensReviewSummary } from "./lens-review-format.ts";
import { postLensResidualDisclosure } from "./lens-review-residuals.ts";
import type { Severity } from "./lens-review.ts";
import { NOT_RECORDED_NOTE } from "./review-branch.ts";
import type { LedgerEntry } from "./review-ledger.ts";
import { type ReviewSeverity, SEVERITIES } from "./review-threshold.ts";

/** #1537 — the per-severity counts of the BLOCKING findings that go on the
 * ledger row. LOW is never blocking, so it is not recorded.
 *
 * Clamped AT THE WRITE SITE: a count is a non-negative integer or 0. The values
 * come off `summary.bySeverity`, which is computed, but a row is persisted JSON
 * that a later guard reads, and that reader (`nothingBlocking`) refuses any rank
 * that is not an integer ≥ 0 — so a NaN or a negative here would be recorded as
 * an unreadable row rather than as the zero it means. */
function blockingCountsOf(summary: LensReviewSummary): LedgerEntry["blockingCounts"] {
  const { CRITICAL, HIGH, MEDIUM } = summary.bySeverity;
  const atLeastZero = (n: number) => (Number.isInteger(n) && n > 0 ? n : 0);
  return { CRITICAL: atLeastZero(CRITICAL), HIGH: atLeastZero(HIGH), MEDIUM: atLeastZero(MEDIUM) };
}

/** #1537 — the bar the row's counts were scored at: the SAME resolved threshold
 * `lensPassed` derived `passed` from, so the two can never disagree. A value
 * outside the canonical severity list is not a bar and records nothing (the
 * reader then fails closed on the row rather than inventing a bar); `LOW` is
 * never a blocking bar, so it is not recorded either. */
function blockingBarOf(threshold: Severity): ReviewSeverity | undefined {
  return SEVERITIES.includes(threshold as ReviewSeverity) && threshold !== "LOW"
    ? (threshold as ReviewSeverity)
    : undefined;
}

/**
 * The findings-memory fields spread onto the finished summary (#1934), kept with
 * the other disclosure this exit owns (the ledger write, the #973 residual post).
 * An empty collection is OMITTED, not spread as `[]`: the renderers test
 * presence, so an empty array reads as a round that resolved nothing. `lapsed` is
 * the #1934 AC4 field — a confirmation this round found no longer binds to the
 * commit under review, so its row is open again and the operator must see it.
 */
export function memorySummaryFields(
  found: Pick<LensReviewSummary, "suppressed" | "resolved" | "setAside" | "lapsed">,
): Pick<LensReviewSummary, "suppressed" | "resolved" | "setAside" | "lapsed"> {
  const { suppressed, resolved, setAside, lapsed } = found;
  const on = (v: unknown[] | undefined): boolean => v !== undefined && v.length > 0;
  return {
    ...(on(suppressed) ? { suppressed } : {}),
    ...(on(resolved) ? { resolved } : {}),
    ...(on(setAside) ? { setAside } : {}),
    ...(on(lapsed) ? { lapsed } : {}),
  };
}

/**
 * The result of the single `finishLensReview` exit. `summary` is the
 * LensReviewSummary (byte-identical to the pre-#984 shape). `ledgerWrite`
 * is the fire-and-forget write's promise (the #984 test seam — see
 * `writeLensLedgerEntry`); awaiting it is safe.
 */
export type LensFinishResult = {
  summary: LensReviewSummary;
  ledgerWrite: Promise<LensLedgerOutcome>;
};

async function finish(
  summary: LensReviewSummary,
  threshold: Severity,
  cwd: string | undefined,
  branch: string | undefined,
  ledger: {
    hasCritical?: boolean;
    headSha?: string;
    head?: string;
    overrideCap?: boolean;
    /** #1127 — the round-budget key when the branch was not resolved (a
     * branch the commit sits on, the PR head, or `detached:<sha>`). */
    ledgerKey?: string;
    /** #1934 — the identity the review resolved once, shared with the findings
     * record so the row's `patchId` and the one its confirmations were compared
     * against are the same string. */
    identity?: LensPatchIdentity;
  } = {},
  pr?: number,
): Promise<LensFinishResult> {
  // #984 — the fire-and-forget write is intentionally NOT awaited here (#912
  // fire-and-forget; the summary must never be gated on the ledger write). The
  // promise is returned as `ledgerWrite` only so tests can await it (the
  // deterministic-await seam); see `writeLensLedgerEntry` for the contract.
  const integrity = mergeGateIntegrityEvents(
    summary.gateIntegrityEvents,
    summary.lenses.flatMap((lens) => lens.gateIntegrityEvents ?? []),
  );
  if (integrity.length > 0) summary.gateIntegrityEvents = integrity;
  const ledgerWrite = writeLensLedgerEntry(
    summary.verdict,
    threshold,
    cwd,
    branch,
    ledger.hasCritical,
    ledger.headSha,
    ledger.head,
    // #988 — the finish path IS `runLensReview`'s single resolution site;
    // thread it so the fire-and-forget write does not re-resolve. #1127 — a
    // budget key stands in for an unresolved branch so the round is recorded.
    ledger.ledgerKey ?? branch,
    // #1127 — the operator's round-cap override, recorded on the entry.
    ledger.overrideCap,
    // #1537 — the round-cap rule's second arm: how many blocking findings the
    // verdict carried, per severity, and the bar those counts were scored at
    // (from the same resolved threshold that decided `passed`). New fields go
    // LAST so the pre-#1537 positional order above stays intact.
    blockingCountsOf(summary),
    blockingBarOf(threshold),
    // #1934 — the shared identity, so this row's `patchId` is the one the round
    // recorded against.
    ledger.identity,
    integrity,
  );
  // The commit the row testifies about, on the result too, so a caller can print it beside
  // the head it is about to ship. An incomplete round reviewed nothing (its row carries the
  // last completed head instead, review-ledger-round.ts), so it names none.
  if (ledger.headSha !== undefined && !summary.verdict.startsWith("REVIEW_INCOMPLETE"))
    summary.reviewedHead = ledger.headSha;
  // #973 — the residual-findings disclosure: posted when the verdict is
  // ISSUES_FOUND AND the branch's PR/MR resolves (see postLensResidual for
  // the trigger, the marker, and the fail-closed semantics). A round with
  // resource-exhausted reviews also posts that count for every verdict, so an
  // APPROVED result cannot hide reviews that could not run their commands.
  // Awaited so the tool result reports a failed post (the guard then refuses —
  // fail closed) before the summary is returned. #980 — the same VISIBLE rule
  // applies when the branch is unresolvable: the pre-#980 `&& branch` gate
  // skipped the post silently (the tool result was byte-identical to a
  // successful run).
  if (
    summary.verdict === "ISSUES_FOUND" ||
    (summary.resourceExhaustedReviews !== undefined && summary.resourceExhaustedReviews > 0)
  ) {
    if (branch || pr) {
      summary.note = await postLensResidualDisclosure({
        summary,
        branch,
        pr,
        cwd: cwd ?? process.cwd(),
      });
    } else {
      summary.note =
        "Residual-findings disclosure NOT posted — no branch could be resolved for this review (detached head with no `branch` argument and no branch-named `head`), so no open PR/MR could be looked up. The merge guard's round-cap path will refuse until the marker is posted on the PR — run the review with an explicit `branch` (or on the branch's own checkout) and re-run.";
    }
  }
  // The row is keyed on the resolved branch, else on the round key — and a
  // `detached:` key is one no PR head can carry, so such a review is on file
  // for nothing the merge guard reads.
  const key = ledger.ledgerKey ?? branch;
  if (!branch && (key === undefined || key.startsWith(DETACHED_KEY_PREFIX))) {
    summary.unrecorded = true;
    summary.note = summary.note ? `${summary.note}\n\n${NOT_RECORDED_NOTE}` : NOT_RECORDED_NOTE;
  }
  return { summary, ledgerWrite };
}

/** The ONE exit path — see the module header. */
export { finish as finishLensReview };
