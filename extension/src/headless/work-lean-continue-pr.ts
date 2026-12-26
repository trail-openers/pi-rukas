/**
 * headless/work-lean-continue-pr — projecting one `work-lean --continue-pr` refresh into the
 * schema-5 answer document the lean verbs answer with (issue #2982).
 *
 * The refresh is an ENTRY path, not a run: it never opens the lean step log, so it has no `LeanRun` for
 * `work-lean-result.ts` to project. This module builds the issue entry directly and hands it to the SAME
 * `leanAnswerDocument` the answered arm uses, so the document's top-level key set is the classic
 * builder's and `schemaVersion` stays 5 — the host reads one reader for both engines. The fields a
 * refresh adds are additive: `continuedPr` (the head and the gate verdict it pushed under) on success,
 * and `failure.kind` from the entry's three words (`no-open-pr-for-issue`, `branch-gone`,
 * `base-conflict`) — plus the ordinary `verify` when the merged head failed its own gate — on a refusal.
 *
 * A refresh that landed is not a merge: the PR was brought up to date, verified and pushed, and a new
 * head leaves it a draft until a person or a later run marks it ready. So it exits 0 (the operation
 * completed) with `status: "handoff"` and a typed `prState`, and a refresh that could not adopt anything
 * is refused at 40 with its entry `failure`.
 */
import { publicWords } from "../lean-public-words.ts";
import { type ContinuePrResult, continuePrAdopt, continuePrDeps } from "../lean/continue-pr.ts";
import { oneLine } from "../lean/text-fence.ts";
import { EXIT } from "./exit-code.ts";
import type { VerbContext, VerbOutcome } from "./verb.ts";
import { leanAnswerDocument } from "./work-answer.ts";

/** How long one host-facing message on this document may be. Redaction before clip is `publicWords`'s. */
const TEXT_MAX = 500;

/** The routine's state word for a refresh, distinct from the engine's three terminal states. */
const STATE = "continued-pr";

/** A host may post any message here, so every string is made safe to print and bounded. */
function shown(text: string, repoRoot: string): string {
  return oneLine(publicWords(text, repoRoot), TEXT_MAX);
}

/**
 * The seam the verb calls: `(repoRoot, issue) => result`. Production is the real adopt; a case injects
 * one so the three entry decisions and the happy path drive the verb without a forge or an origin.
 */
export type ContinuePrFn = (repoRoot: string, issue: number) => Promise<ContinuePrResult>;

/** The production refresh: the real git, the real forge lookup, the real verify gate. */
export const defaultContinuePr: ContinuePrFn = (repoRoot, issue) =>
  continuePrAdopt(repoRoot, issue, continuePrDeps());

/** The one document a `--continue-pr` answers with, and the code beside it. Pure — reads `result` only. */
export function continuePrOutcome(
  issue: number,
  repoRoot: string,
  r: ContinuePrResult,
): VerbOutcome {
  const entry: Record<string, unknown> = {
    issue,
    driver: "lean",
    exitCode: r.ok ? EXIT.merged : EXIT.refused,
    state: STATE,
    resumable: false,
  };
  if (r.ok) {
    entry.status = "handoff";
    entry.branch = r.branch;
    entry.prUrl = r.prUrl;
    entry.prState = r.draft === undefined ? undefined : r.draft ? "draft" : "ready";
    entry.continuedPr = { head: r.head, verifyVerdict: r.verifyVerdict };
    const summary = `work-lean #${issue}: continued PR ${r.prUrl} at ${r.head.slice(0, 12)} (${r.verifyVerdict} on its own gate)`;
    return {
      exitCode: EXIT.merged,
      doc: leanAnswerDocument({
        exitCode: EXIT.merged,
        issues: [entry],
        state: STATE,
        summary: shown(summary, repoRoot),
      }),
    };
  }
  entry.status = "aborted";
  entry.failure = { kind: r.kind, message: shown(r.message, repoRoot) };
  const summary = `work-lean #${issue}: --continue-pr ${r.kind} — ${r.message}`;
  return {
    exitCode: EXIT.refused,
    doc: leanAnswerDocument({
      exitCode: EXIT.refused,
      issues: [entry],
      state: STATE,
      summary: shown(summary, repoRoot),
    }),
  };
}

/**
 * Drive one `--continue-pr` and build its document. The verb owns the print channel, so this returns the
 * outcome and the verb emits it through the composition's single writer.
 */
export async function runContinuePrVerb(
  issue: number,
  ctx: VerbContext,
  adopt: ContinuePrFn = defaultContinuePr,
): Promise<VerbOutcome> {
  try {
    return continuePrOutcome(issue, ctx.repoRoot, await adopt(ctx.repoRoot, issue));
  } catch (err) {
    // An unobservable fault (a forge that would not answer, an unreadable origin, a push that did not
    // land) is NOT one of the entry's three words: it crashes, exactly as an engine throw does, rather
    // than the verb guessing at a cause the routine never read.
    const message = oneLine(
      publicWords((err as Error)?.message ?? String(err), ctx.repoRoot),
      TEXT_MAX,
    );
    return {
      exitCode: EXIT.crash,
      doc: leanAnswerDocument({
        exitCode: EXIT.crash,
        issues: [
          {
            issue,
            driver: "lean",
            status: "aborted",
            exitCode: EXIT.crash,
            state: STATE,
            resumable: false,
          },
        ],
        state: STATE,
        summary: `work-lean #${issue}: --continue-pr crashed — ${message}`,
      }),
    };
  }
}
