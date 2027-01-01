/** The lean drive loop and write-ahead step entry, split from the engine's state loading. */
import { trace } from "../trace.ts";
import {
  cycleDeadlineVerdict,
  flagBudgetMs,
  warnTimeoutFlagPrecedence,
} from "../work-driver-deadline.ts";
import { deadlineStopsSteps, leanDeadline } from "./deadline.ts";
import { killCause } from "./engine-kill.ts";
import { type BoundaryStop, stopAtBoundary } from "./engine-report.ts";
import { endRun, stopForSignal } from "./engine-stamp.ts";
import type { Drive, RunLeanOpts, RunLeanResult } from "./engine.ts";
import { exitCodeFor } from "./machine.ts";
import {
  type LeanRun,
  type LeanState,
  REPORT_STATES,
  newestDecided,
  nextAttempt,
  stepKey,
} from "./state.ts";

type Settle = (
  drive: Drive,
  opts: RunLeanOpts,
  run: LeanRun,
  key: string,
  state: LeanState,
  now: () => number,
) => Promise<LeanRun>;
type ReportWriters = BoundaryStop["request"];

export async function driveLoop(
  drive: Drive,
  opts: RunLeanOpts,
  initial: LeanRun,
  now: () => number,
  maxSteps: number,
  settle: Settle,
  report: ReportWriters,
): Promise<RunLeanResult> {
  let iterations = 0;
  // The loop's current position, not the parameter: biome's noParameterAssign forbids reassigning.
  let run = initial;

  while (run.result === undefined && run.stopCode === undefined) {
    if (opts.childSignal?.aborted === true) {
      run = stopForSignal(drive, run);
      break;
    }
    if (++iterations > maxSteps) {
      run = endRun(drive, run, "handed-back", `step cap ${maxSteps} reached at ${run.state}`);
      break;
    }
    const state = run.state;
    // Resolved BEFORE the handler test below so a run the clock stops says so in its own words
    // rather than in `no handler for state …`. ONE clock reading per resolve: the arm and the
    // line that quotes the arms are both struck from it, so a line can never name an arm the
    // run did not arm.
    const at = now();
    const flag = flagBudgetMs(opts.budgetMs);
    // `drive.deadlineMs` is the arm this run ALREADY holds — a resume, or any boundary after
    // the first — and a run that holds an arm has no disagreement left to report: R1 keeps the
    // arm its first round persisted. The verdict is therefore asked only where the run is
    // still un-armed, and it is the same object the reader answers from, so the line cannot
    // contradict the record. It carries the run's arm (`resolved`) beside the flag's
    // (`flagArm`), both struck at the one instant `at`.
    const armed =
      drive.deadlineMs === undefined && run.deadlineMs === undefined
        ? cycleDeadlineVerdict(process.env, undefined, at, flag)
        : undefined;
    const deadline = drive.deadlineMs ?? leanDeadline(run.deadlineMs, at, flag);
    if (deadline !== undefined && deadline !== run.deadlineMs) {
      run = { ...run, deadlineMs: deadline };
      drive.save(run);
      // The disagreement is said HERE, once, where the arm is first persisted — never inside
      // the pure reader, which every later boundary of the same run also calls.
      warnTimeoutFlagPrecedence(armed, opts.budgetMs, `work-lean #${opts.issue}`);
    }
    const killed = opts.signal?.aborted === true && !REPORT_STATES.includes(state);
    const timedOut = deadline !== undefined && deadlineStopsSteps(deadline, now(), state);
    if (timedOut || killed) {
      // One call decides and performs the whole stop; `stopAtBoundary`'s jsdoc is the contract.
      // This side of the seam must not start WORK here: `endRun` ends the loop.
      run = await stopAtBoundary({
        end: (r, reason) => endRun(drive, r, "handed-back", reason),
        request: report,
        run,
        stoppedAt: state,
        cause: timedOut ? `cycle deadline ${deadline} reached` : killCause(run, state),
        reportCause: timedOut ? "cycle deadline reached" : "job killed",
        now,
      });
      break;
    }
    if (!opts.handlers[state]) {
      // Every state the table routes through has a handler, so this is a state nobody built.
      run = endRun(drive, run, "handed-back", `no handler for state ${state}`);
      break;
    }

    const pending = run.steps.find((s) => s.state === state && s.outcome === undefined);
    if (pending) {
      // Crash mid-step: same key, same startedAt, so the re-run is visibly the same step.
      run = await settle(drive, opts, run, pending.key, state, now);
      continue;
    }

    // No "already decided, apply it" branch: the position the loop drives from is DERIVED by
    // folding the log, which consumes one entry per visit.
    run = await startStep(drive, opts, run, state, now, settle);
  }

  return {
    run,
    code: run.result?.code ?? run.stopCode ?? exitCodeFor(run.state),
    state: run.state,
  };
}

/** Write one step ahead and run it: the half of the loop's body that touches the record. */
async function startStep(
  drive: Drive,
  opts: RunLeanOpts,
  run: LeanRun,
  state: LeanState,
  now: () => number,
  settle: Settle,
): Promise<LeanRun> {
  const key = stepKey(opts.issue, state, nextAttempt(run, state));
  // Write-ahead BEFORE the handler runs: a process that dies here leaves a step with no outcome,
  // which is the "re-run this one" signal.
  const started = { ...run, steps: [...run.steps, { key, state, startedAt: now() }] };
  drive.save(started);
  // A line at each boundary: a step can sit inside one model call for twenty minutes. Stderr,
  // because stdout is the JSON stream in `-p` mode.
  trace(`lean #${opts.issue} ${key} start`);
  const done = await settle(drive, opts, started, key, state, now);
  const verdict = newestDecided(done.steps, state)?.outcome?.kind ?? "undecided";
  trace(`lean #${opts.issue} ${key} end: ${verdict}`);
  return done;
}
