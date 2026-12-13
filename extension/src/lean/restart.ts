/**
 * lean/restart — the `--restart` judgement, in one place (issue #2982): a TERMINAL record is
 * superseded and a fresh attempt begins, a NON-terminal one is refused. Restarting a run still
 * in flight would discard work the step log still owes, and resuming without the flag is the
 * way back into it. It rides the engine's existing `isStale` seam (the caller composes it in
 * `command.ts`): `true` drops the record and a fresh run begins under the lock. `run-opts.ts`
 * states what the flag means to the caller; this is the rule.
 */
import type { LeanRun, LeanState } from "./state.ts";
import { isTerminal } from "./state.ts";

/**
 * A `--restart` asked against a run that has not finished. A TYPE, not a message: the
 * `work-lean` verb maps it to the same refusal a held lock earns (exit 40) rather than to a
 * crash, because "you cannot restart a run that is still going" is an answer about the request,
 * not a fault in the engine. It is deliberately NOT a `LeanLockError` — a restart refusal is not
 * "somebody else holds this issue", and keeping the two classes apart stops the verb's
 * lock-specific `--merge never` wording from firing on a run that is merely unfinished.
 */
export class LeanRestartRefusal extends Error {
  override readonly name = "LeanRestartRefusal";
}

/** The refusal one unfinished record earns, built in ONE place so the engine's seam and the
 * tool's start cannot answer the same situation with two different sentences. */
export function restartRefusalFor(issue: number, state: LeanState): LeanRestartRefusal {
  return new LeanRestartRefusal(
    `--restart needs a finished run, but issue ${String(
      issue,
    )} is still at ${state} — resume it without --restart, or wait for it to end`,
  );
}

/**
 * The restart arm of the `isStale` question, ORed in beside the other stale rules by the caller:
 * `false` without the flag (nothing to say), `true` for a finished record (drop it — the fresh
 * run replaces it on the first `saveRun`), and a {@link LeanRestartRefusal} for a record still
 * in flight. The judgement is the state alone: a run that has not reached a terminal state has no
 * verdict to supersede, stamped or not — a stamp is what a finished run writes at its end, not
 * what makes it finished, and a mid-flight record never has one.
 *
 * `startLeanRun` asks it with the record's DERIVED position in place, so one judgement answers
 * both entries: replay the verdict, supersede it, or refuse.
 */
export function restartSupersedes(run: LeanRun, restart: boolean | undefined): boolean {
  if (restart !== true) return false;
  if (isTerminal(run.state)) return true;
  throw restartRefusalFor(run.issue, run.state);
}
