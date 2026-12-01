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
 * `proof-reviewer` row, whatever it answered; a refusal that spawned nothing bills nothing.
 */
import type { ContinuationOutcome } from "./developer-session-continuation.ts";
import { continuationBoundMs, continuationRow } from "./fixer-truncation.ts";
import {
  type ProofFinding,
  REVIEW_DONE,
  parseProofReply,
} from "./lean-direct-proof-review-checks.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import type { BudgetArms, DispatchUsageRow } from "./lean/step-budget.ts";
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

export type ProofReaskResult = { ok: true; findings: ProofFinding[] } | { ok: false; why: string };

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
  const seam = deps.continueSession;
  if (seam === undefined) return { ok: false, why: "the step has no session seam" };
  const transcript = opts.reviewer.transcriptPath;
  if (typeof transcript !== "string" || transcript === "")
    return { ok: false, why: "the reviewer left no session to resume" };
  let outcome: ContinuationOutcome;
  try {
    outcome = await seam({
      transcriptPath: transcript,
      role: opts.reviewer.role,
      cwd: opts.cwd,
      writeFence: opts.writeFence,
      boundMs: continuationBoundMs(opts.budget, adversarialChildBoundMs()),
      prompt: PROOF_REASK_PROMPT,
      ...(opts.workCycleTrust === undefined ? {} : { workCycleTrust: opts.workCycleTrust }),
    });
  } catch (err) {
    return { ok: false, why: `the child threw: ${(err as Error)?.message ?? String(err)}` };
  }
  if (outcome.ok || !UNSPAWNED.has(outcome.reason))
    opts.rows.push(continuationRow(outcome, opts.role, undefined));
  if (!outcome.ok) return { ok: false, why: `the child failed (${outcome.reason})` };
  const reply = parseProofReply(outcome.text);
  return reply.ok
    ? { ok: true, findings: reply.findings }
    : { ok: false, why: `its answer was unreadable too: ${reply.why}` };
}
