/**
 * lean-direct-proof-review-reask — #2757: when the proof reviewer's reply is unreadable, ask it ONCE
 * more, on its own session, for the finding lines and the done line alone.
 *
 * pi-ab-bench c55 (conan): a reviewer that worked for 918 s put its findings under the heading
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
 * The answer is held to the FIRST reply's evidence (`proofReplyEvidence`), fail-closed: a re-ask
 * that answers `REVIEW: DONE` alone over a reply that had finding-shaped lines, that returns fewer
 * findings than the first reply wrote in grammar, or that drops or downgrades one of them (matched
 * on check path, severity no lower) is unreadable — a re-ask must never turn a review with findings
 * into a clean one. The one reply that may re-ask to zero findings is one with no finding-shaped
 * line at all, i.e. one that failed only on its done line.
 */
import type { ContinuationOutcome } from "./developer-session-continuation.ts";
import { continuationBoundMs, continuationRow } from "./fixer-truncation.ts";
import {
  PROOF_SEVERITIES,
  type ProofFinding,
  REVIEW_DONE,
  parseProofReply,
  proofReplyEvidence,
} from "./lean-direct-proof-review-checks.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { type BudgetArms, type DispatchUsageRow, budgetSentence } from "./lean/step-budget.ts";
import { adversarialChildBoundMs } from "./review-bounds.ts";
import type { DispatchResult } from "./types.ts";
import type { WriteFence } from "./write-fence-contract.ts";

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
  | { ok: true; findings: ProofFinding[] }
  | { ok: false; why: string }
);

const rank = (f: ProofFinding): number => PROOF_SEVERITIES.indexOf(f.severity);

/** Why `answer` falls short of what the first reply already wrote, or `undefined` when it does not. */
function shortOf(
  first: ReturnType<typeof proofReplyEvidence>,
  answer: ProofFinding[],
): string | undefined {
  if (answer.length === 0 && first.shaped > 0)
    return `it reported no finding over a first reply with ${String(first.shaped)} finding-shaped line(s)`;
  if (answer.length < first.valid.length)
    return `it reported ${String(answer.length)} finding(s) where the first reply wrote ${String(first.valid.length)} in grammar`;
  const left = [...answer];
  for (const f of first.valid) {
    const i = left.findIndex((g) => g.check === f.check && rank(g) <= rank(f));
    if (i < 0) return `it dropped or downgraded the first reply's ${f.severity} ${f.check}`;
    left.splice(i, 1);
  }
  return undefined;
}

/** Ask the reviewer once more for its finding lines, and read the answer by the strict grammar. */
export async function reaskProofReply(
  deps: Pick<ReviewDeps, "continueSession">,
  opts: {
    reviewer: DispatchResult;
    cwd: string;
    writeFence: WriteFence;
    budget: BudgetArms;
    role: string;
    rows: DispatchUsageRow[];
    workCycleTrust?: boolean;
  },
): Promise<ProofReaskResult> {
  const first = proofReplyEvidence(opts.reviewer.text ?? "");
  const head = { firstShaped: first.shaped, ran: false };
  const seam = deps.continueSession;
  if (seam === undefined) return { ...head, ok: false, why: "the step has no session seam" };
  const transcript = opts.reviewer.transcriptPath;
  if (typeof transcript !== "string" || transcript === "")
    return { ...head, ok: false, why: "the reviewer left no session to resume" };
  const boundMs = continuationBoundMs(opts.budget, adversarialChildBoundMs());
  const started = Date.now();
  let outcome: ContinuationOutcome;
  try {
    outcome = await seam({
      transcriptPath: transcript,
      role: opts.reviewer.role,
      cwd: opts.cwd,
      writeFence: opts.writeFence,
      boundMs,
      prompt: PROOF_REASK_PROMPT,
      ...(opts.workCycleTrust === undefined ? {} : { workCycleTrust: opts.workCycleTrust }),
    });
  } catch (err) {
    return {
      ...head,
      ok: false,
      why: `the child threw: ${(err as Error)?.message ?? String(err)}`,
    };
  }
  if (!outcome.ok && UNSPAWNED.has(outcome.reason))
    return { ...head, ok: false, why: `the child failed (${outcome.reason})` };
  // A child ran, so it is billed once; a failed one reports no `ms`, so the seam's elapsed stands in.
  const elapsed = Date.now() - started;
  opts.rows.push(
    continuationRow(outcome.ok ? outcome : { ...outcome, ms: elapsed }, opts.role, undefined),
  );
  const ran = { firstShaped: first.shaped, ran: true };
  if (!outcome.ok) {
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
          })
        : undefined;
    const why = fired === undefined ? outcome.reason : budgetSentence("review", fired);
    return { ...ran, ok: false, why: `the child failed (${why})` };
  }
  const reply = parseProofReply(outcome.text);
  if (!reply.ok) return { ...ran, ok: false, why: `its answer was unreadable too: ${reply.why}` };
  const short = shortOf(first, reply.findings);
  return short === undefined
    ? { ...ran, ok: true, findings: reply.findings }
    : { ...ran, ok: false, why: `its answer fell short of the first reply: ${short}` };
}
