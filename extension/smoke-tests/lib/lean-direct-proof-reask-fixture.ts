/**
 * lib/lean-direct-proof-reask-fixture — what the #2757 re-ask suites share: the c55 reply shape, a
 * recording re-ask seam, and the session a stub reviewer reports.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import type {
  ContinuationOutcome,
  DeveloperContinuationFn,
} from "../../src/developer-session-continuation.ts";

export const CHECK = "proof-checks/add.sh";
export const FINDING = `FINDING: HIGH | ${CHECK} | sh ${CHECK} | a is no longer 1`;
/** The c55 conan reply's shape, with text after the parenthesis: a heading the normaliser will not
 *  skip, so the parser reads it as a malformed finding line. */
export const HEADED = `I wrote one check.\n\nFindings (all red at base too - gaps in the fix, not proven regressions; base has no validation at all) and notes:\n${FINDING}\nREVIEW: DONE`;
/** #2910: the field reviewer's denial — the none sentinel wearing its own commentary after a dash. */
export const NONE_SENTINEL =
  "FINDING: none - no defect provable red at head and green at base";
export const SESSION = "/sessions/proof-reviewer.jsonl";
export const USAGE = { input: 11, output: 7, cacheRead: 0, cacheWrite: 0, cost: 0.01, turns: 1 };
/** What a stub reviewer adds to its result so the step has a session to resume. */
export const withSession = { transcriptPath: SESSION };

export type Ask = Parameters<DeveloperContinuationFn>[0] & { checkPresent: boolean };

/** A re-ask seam that records what it was handed, runs `effect` (a ref move, a clock tick) and
 *  answers `answer`. */
export function seam(answer: ContinuationOutcome, effect: (args: Ask) => void = () => {}) {
  const asks: Ask[] = [];
  const fn: DeveloperContinuationFn = async (args) => {
    const ask = { ...args, checkPresent: existsSync(path.join(args.cwd, CHECK)) };
    asks.push(ask);
    effect(ask);
    return answer;
  };
  return { asks, fn };
}
