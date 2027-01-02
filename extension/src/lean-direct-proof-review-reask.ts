/**
 * lean-direct-proof-review-reask — #2757: when the proof reviewer's reply is unreadable, ask it ONCE
 * more, on its own session, for the finding lines and the done line alone.
 *
 * bench c55 (conan): a reviewer that worked for 918 s put its findings under the heading
 * `Findings (all red at base too - ...):`, which the strict grammar reads as a malformed finding
 * line, and the whole review was lost to formatting. The grammar stays strict — a dropped finding
 * must never read as a clean review — so the answer goes through the SAME `parseProofReply`.
 *
 * The child is the fixer's own continuation seam (`ReviewDeps.continueSession`, production
 * `spawnDeveloperContinuationChild`), not the adversarial verdict re-ask's: that child refuses a
 * non-reviewer role, and the proof reviewer is a `developer` seat. Resuming it keeps the role, the
 * scratch tree (with the checks it wrote, never reset before the ask) and the same write fence.
 * The bound is the reviewer's own (`adversarialChildBoundMs`), clamped by the step's re-armed
 * budget; no new wall-clock constant. One try. A child that ran is billed as its own
 * `proof-reviewer` row, whatever it answered; a refusal that spawned nothing bills nothing. A
 * re-ask the bound ended is read through the step budget's own `fired`, as the reviewer's kill is.
 *
 * The answer is held to the FIRST reply's evidence (`proofReplyEvidence`), fail-closed. It is
 * refused when it reports no finding over a first reply that had a finding-shaped line, fewer
 * findings than the first reply wrote in grammar, more findings than the first reply had
 * finding-shaped lines, or no restatement (same normalised check path, severity no lower) of one of
 * the first reply's grammar-valid findings. What is RUN is the first reply's grammar-valid findings
 * verbatim — severity, check, command and claim as first written — plus only those re-ask findings
 * on a check no first-reply finding names, after them. So a re-ask cannot drop, downgrade or re-word
 * a finding the first reply already wrote in grammar; what it adds is bounded by the first reply's
 * shaped-line count and is only as trustworthy as the re-ask itself. The one reply that may re-ask
 * to zero findings is one with no finding-shaped line at all, i.e. one that failed only on its done
 * line. An absolute check path inside the tree is compared as its relative one (#2761).
 *
 * The seam itself (`askReviewerOnce`) is shared with #2761's path re-ask; the review spends at most
 * one of the two.
 */
import path from "node:path";
import { refusalLoopBody } from "./async-jobs-report.ts";
import type { ContinuationOutcome } from "./developer-session-continuation.ts";
import { continuationBoundMs, continuationRow } from "./fixer-truncation.ts";
import {
  PROOF_SEVERITIES,
  type ProofFinding,
  REVIEW_DONE,
  parseProofReply,
  proofReplyEvidence,
  treeRelative,
} from "./lean-direct-proof-review-checks.ts";
import { type ProofNormalised, statedSeverity } from "./lean-direct-proof-review-normalise.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { type BudgetArms, type DispatchUsageRow, budgetSentence } from "./lean/step-budget.ts";
import { adversarialChildBoundMs } from "./review-bounds.ts";
import type { DispatchResult } from "./types.ts";
import type { WriteFence } from "./write-fence-contract.ts";

/** The re-ask continuation's wall when no operator bound is set: it is a resumed session with no
 *  silence detector, so nothing else ends a hung one (#2759 kept it; it was the reviewer's 30 min). */
const REASK_CONTINUATION_BOUND_MS = 30 * 60_000;

/** The one prompt the re-ask is given: the grammar again, and nothing to do but restate. */
export const PROOF_REASK_PROMPT = [
  "Your previous reply could not be read: a line in it looked like a finding but was not in the required format, or it did not end with the done line.",
  "Do not run, write or change anything. Reply with ONLY the finding lines for the findings you already reported, one per line, then the done line as the very last line. No heading, no bullet, bold or backticks, no prose, no code fence:",
  "",
  "FINDING: <CRITICAL|HIGH|MEDIUM|LOW> | <check path relative to this tree> | <command that runs it from this tree's root> | <one-line claim>",
  REVIEW_DONE,
].join("\n");

/** Child outcomes that spawned nothing, so cost nothing. */
const UNSPAWNED: ReadonlySet<string> = new Set(["no-session", "unverified-role", "spawn-failed"]);

/** The re-ask's answer, or why there is none; `ran` says whether a child was spent on it, and
 *  `firstShaped` how many finding-shaped lines the first reply carried (it rides the reason). */
export type ProofReaskResult = { firstShaped: number; ran: boolean } & (
  | { ok: true; findings: ProofFinding[]; normalised?: ProofNormalised }
  | { ok: false; why: string }
);

const rank = (f: ProofFinding): number => PROOF_SEVERITIES.indexOf(f.severity);
const norm = (check: string): string => path.posix.normalize(check);

/**
 * The findings to run, or why `answer` falls short of the first reply. The first reply's
 * grammar-valid findings are kept verbatim and go first; from the answer, only findings on a check no
 * first-reply finding names are added. Each first-reply finding, most severe first, must be restated
 * on its (normalised) check at a severity no lower; the least severe such restatement is taken, so
 * two findings on one check match in either order.
 */
function heldTo(
  first: ReturnType<typeof proofReplyEvidence>,
  answer: ProofFinding[],
): { findings: ProofFinding[] } | { short: string } {
  if (answer.length === 0 && first.shaped > 0)
    return {
      short: `it reported no finding over a first reply with ${String(first.shaped)} finding-shaped line(s)`,
    };
  if (answer.length < first.valid.length)
    return {
      short: `it reported ${String(answer.length)} finding(s) where the first reply wrote ${String(first.valid.length)} in grammar`,
    };
  if (answer.length > first.shaped)
    return {
      short: `it reported ${String(answer.length)} finding(s) over a first reply with ${String(first.shaped)} finding-shaped line(s)`,
    };
  const left = [...answer];
  for (const f of [...first.valid].sort((x, y) => rank(x) - rank(y))) {
    let pick = -1;
    left.forEach((g, i) => {
      const fits = norm(g.check) === norm(f.check) && rank(g) <= rank(f);
      if (fits && (pick < 0 || rank(g) > rank(left[pick] as ProofFinding))) pick = i;
    });
    if (pick < 0)
      return { short: `it dropped or downgraded the first reply's ${f.severity} ${f.check}` };
    left.splice(pick, 1);
  }
  const named = new Set(first.valid.map((f) => norm(f.check)));
  const findings = [...first.valid, ...answer.filter((g) => !named.has(norm(g.check)))];
  // Every finding the first reply stated in prose needs one of its own among those that will RUN, at
  // a severity no lower: an answer dropped above for its check path answers for nothing.
  const ranks = findings.map(rank).sort((x, y) => x - y);
  const stated = first.stated
    .map((l) => (PROOF_SEVERITIES as readonly string[]).indexOf(statedSeverity(l)))
    .sort((x, y) => x - y);
  return stated.some((s, i) => (ranks[i] ?? PROOF_SEVERITIES.length) > s)
    ? { short: `it did not answer for ${String(stated.length)} finding(s) stated in prose` }
    : { findings };
}

/** What one re-ask needs: the reviewer's result (its session), where and how it may run. */
export type ReaskOpts = {
  reviewer: DispatchResult;
  cwd: string;
  writeFence: WriteFence;
  budget: BudgetArms;
  role: string;
  rows: DispatchUsageRow[];
  workCycleTrust?: boolean;
};

/** One ask's answer text, or why there is none; `ran` says whether a child was spent on it. */
export type AskResult = { ran: boolean } & (
  | { ok: true; text: string }
  | { ok: false; why: string }
);

/**
 * Ask the reviewer `prompt` ONCE on its own session (the seam both re-ask triggers share: #2757's
 * unreadable reply and #2761's refused check paths). A child that ran is billed as its own row.
 */
export async function askReviewerOnce(
  deps: Pick<ReviewDeps, "continueSession">,
  opts: ReaskOpts,
  prompt: string,
): Promise<AskResult> {
  const seam = deps.continueSession;
  if (seam === undefined) return { ran: false, ok: false, why: "the step has no session seam" };
  const transcript = opts.reviewer.transcriptPath;
  if (typeof transcript !== "string" || transcript === "")
    return { ran: false, ok: false, why: "the reviewer left no session to resume" };
  // A continuation runs under no silence detector, so it keeps a wall of its own (#2759).
  const boundMs = continuationBoundMs(
    opts.budget,
    adversarialChildBoundMs() ?? REASK_CONTINUATION_BOUND_MS,
  );
  const started = Date.now();
  let outcome: ContinuationOutcome;
  try {
    outcome = await seam({
      transcriptPath: transcript,
      role: opts.reviewer.role,
      cwd: opts.cwd,
      writeFence: opts.writeFence,
      boundMs,
      prompt,
      ...(opts.workCycleTrust === undefined ? {} : { workCycleTrust: opts.workCycleTrust }),
    });
  } catch (err) {
    return {
      ran: false,
      ok: false,
      why: `the child threw: ${(err as Error)?.message ?? String(err)}`,
    };
  }
  // A failed continuation reports no `ms`, so the seam's elapsed stands in.
  const elapsed = Date.now() - started;
  if (!outcome.ok && UNSPAWNED.has(outcome.reason)) {
    opts.rows.push(continuationRow({ ...outcome, ms: elapsed }, opts.role, undefined));
    return { ran: false, ok: false, why: `the child failed (${outcome.reason})` };
  }
  // A child ran, so it is billed once; a failed one reports no `ms`, so the seam's elapsed stands in.
  opts.rows.push(
    continuationRow(outcome.ok ? outcome : { ...outcome, ms: elapsed }, opts.role, undefined),
  );
  if (outcome.ok) return { ran: true, ok: true, text: outcome.text };
  // The bound ended it: the step budget names a minutes breach exactly as for the reviewer's kill.
  const fired =
    outcome.reason === "timeout" && opts.budget.opts.childBoundMs !== undefined
      ? opts.budget.fired({
          role: opts.reviewer.role,
          ok: false,
          text: "",
          toolUses: [],
          ms: elapsed,
          exitCode: null,
          killCause: "child-bound",
          killBudgetMs: boundMs,
        })
      : undefined;
  const why =
    outcome.reason === "refusal-loop"
      ? `refusal-loop — ${
          refusalLoopBody({
            killCause: "refusal-loop",
            loopEvidence: outcome.loopEvidence,
          }) ?? "refusal-loop"
        }`
      : fired === undefined
        ? outcome.reason
        : budgetSentence("review", fired);
  return { ran: true, ok: false, why: `the child failed (${why})` };
}

/** Ask the reviewer once more for its finding lines, and read the answer by the strict grammar. */
export async function reaskProofReply(
  deps: Pick<ReviewDeps, "continueSession">,
  opts: ReaskOpts,
): Promise<ProofReaskResult> {
  const raw = proofReplyEvidence(opts.reviewer.text ?? "");
  // #2761: an absolute path inside the tree is its relative one, on both sides of the comparison.
  const first = { ...raw, valid: raw.valid.map((f) => treeRelative(opts.cwd, f)) };
  const asked = await askReviewerOnce(deps, opts, PROOF_REASK_PROMPT);
  const head = { firstShaped: first.shaped, ran: asked.ran };
  if (!asked.ok) return { ...head, ok: false, why: asked.why };
  const reply = parseProofReply(asked.text);
  if (!reply.ok) return { ...head, ok: false, why: `its answer was unreadable too: ${reply.why}` };
  const held = heldTo(
    first,
    reply.findings.map((f) => treeRelative(opts.cwd, f)),
  );
  return "findings" in held
    ? { ...reply, ...head, findings: held.findings }
    : { ...head, ok: false, why: `its answer fell short of the first reply: ${held.short}` };
}
