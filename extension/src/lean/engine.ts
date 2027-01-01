/**
 * lean/engine — the runner. Small on purpose: load, loop, save.
 *
 * The invariant everything else rests on: **a step that has an outcome is never re-run.** Resuming
 * finds the step for the current state — with an outcome, apply `next()`; without one, run that
 * one step again. Nothing else replays, so a crash cannot double-bill a build.
 *
 * The engine knows nothing about models, git or the forge, and its only clock is the injected
 * `now`. Handlers are awaited strictly serially; a throw becomes its error outcome in
 * `error-outcome.ts`.
 */
import { isFullCommitSha } from "../commit-sha.ts";
import { EXIT } from "../headless/exit-code.ts";
import { lowerCallerMerge } from "../lean-caller-merge.ts";
import { startedCaller } from "../lean-caller-verify-args.ts";
import { reportErroredReview } from "../lean-errored-review-report.ts";
import { handlerErrorReason } from "../lean-handler-error-reason.ts";
import { runWithSessionRepoRoot } from "../session-repo-root.ts";
import { trace } from "../trace.ts";
import {
  type CycleBudgetMs,
  cycleDeadlineVerdict,
  flagBudgetMs,
  warnTimeoutFlagPrecedence,
} from "../work-driver-deadline.ts";
import { deadlineStopsSteps, leanDeadline } from "./deadline.ts";
import { apply, buildRun, installEndRun, newRunSeedProblem } from "./engine-apply.ts";
import { engineFacts } from "./engine-facts.ts";
import { killCause, settleHandler } from "./engine-kill.ts";
import { type HandbackHandler, stopAtBoundary } from "./engine-report.ts";
import { errorOutcome } from "./error-outcome.ts";
import { refuseLegacyWorkState } from "./legacy-work-state.ts";
import { acquireLock } from "./lock.ts";
import { exitCodeFor, hasTransition } from "./machine.ts";
import { withCurrentOwner, writeAheadStep } from "./progress-record.ts";
import { verifiedPosition } from "./resume.ts";
import type { SeedFields } from "./run-opts.ts";
import { createSettlementProgress } from "./settle-progress.ts";
import {
  type LeanRun,
  type LeanState,
  LeanStateError,
  type Outcome,
  REPORT_STATES,
  type Step,
  leanStateFile,
  loadRun,
  newestDecided,
  nextAttempt,
  saveRun,
  stepKey,
} from "./state.ts";

/** Everything a handler may look at. Nothing more — handlers take their args from here. */
export interface HandlerCtx {
  repoRoot: string;
  issue: number;
  /**
   * The log as of BEFORE this step ran, so a handler can read what earlier steps decided. It
   * survives a crash. Handlers must not mutate it.
   */
  run: LeanRun;
  /** The same array as `run.steps`, named for the reporting handlers that take it under this name. */
  steps: Step[];
  /** The step being executed, already written ahead with its startedAt. */
  stepKey: string;
  /** The injected clock. The only way a handler sees time. */
  now: () => number;
  /** The caller's kill signal, so a handler can stop starting work after the engine cuts it off. */
  signal?: AbortSignal;
  /**
   * Save fields the step owns onto its own write-ahead entry before it decides, so a crash
   * mid-step leaves them for the re-run; the decided outcome carries them too. Throws on a
   * field `OWNER_OF_FIELD` does not give this state. Absent outside the engine.
   */
  noteProgress?: (fields: Partial<Outcome>) => void;
  /** Internal: invalidate a step's child session when this settlement ends. */
  registerProgressClose?: (
    close: () => void | Promise<void>,
    options?: { drainHandler?: boolean },
  ) => void;
}

export type LeanHandler = (ctx: HandlerCtx) => Promise<Outcome>;

/** One handler per non-terminal state; a missing handler ends the run handed-back. */
export type LeanHandlers = Partial<Record<LeanState, LeanHandler>>;

export interface RunLeanOpts {
  repoRoot: string;
  issue: number;
  handlers: LeanHandlers;
  /** Injected clock; the engine's only clock. */
  now?: () => number;
  /** Fields a brand-new run starts with; of a resumed one only `callerMerge: "never"` counts. The pair
   * `baseSha`/`baseRef` is written together or not at all — see {@link LeanBase}. */
  seed?: SeedFields;
  /** Safety net for a table that loops on a bug of its own. Never a feature. */
  maxSteps?: number;
  /**
   * The caller's whole-cycle arm as a DURATION resolved to an epoch once (`flagBudgetMs`):
   * the lean verb's `--timeout <minutes>`. `PI_ENSEMBLE_CYCLE_DEADLINE` outranks it — that
   * arm is a host's absolute word and it owns the clock — and with
   * `PI_ENSEMBLE_TIMEOUT_FLAG_PRECEDENCE=0` so does `PI_ENSEMBLE_CYCLE_BUDGET_MS`; on the
   * shipped default the explicit flag outranks the host's exported budget.
   */
  budgetMs?: CycleBudgetMs;
  /**
   * The caller's kill (`start_lean_driver`'s job signal). Once aborted, the next step boundary
   * stops the run as the deadline does — handed-back, reporting steps exempt — and a step
   * already running gets {@link KILL_ESCALATION_GRACE_MS} to answer it: past that the step is
   * cut and the run stops the same way. The signal also lets a handler stop starting work; the
   * engine still bounds the wait rather than waiting for the handler to answer.
   */
  signal?: AbortSignal;
  /**
   * The grace a running step gets once the kill has arrived, before it is cut. Injectable for
   * the reason `now` is: production reads `KILL_ESCALATION_GRACE_MS` and a case has to watch it
   * fire without waiting half a minute for it.
   */
  stepKillGraceMs?: number;
  /** Asked of a finished record, under the lock: `true` drops it and starts fresh (`lean-refusal.ts`). */
  isStale?: (run: LeanRun) => Promise<boolean>;
}

export interface RunLeanResult {
  run: LeanRun;
  /** 0 landed, 10 handed-back, 11 not-ready. */
  code: number;
  state: LeanState;
}

/** ~10 transitions is the longest legal path; each leaves room for one re-run. */
const DEFAULT_MAX_STEPS = 100;

/** The seed's own judgement lives in `engine-apply.ts`; the record's caller-facing fields — the
 * merge option among them — are copied HERE, so this file stays the engine's reader of them. */
function newRun(opts: RunLeanOpts): LeanRun {
  const problem = newRunSeedProblem(opts);
  if (problem !== undefined) throw new LeanStateError(problem);
  const seed = opts.seed ?? {};
  return { ...buildRun(opts), callerMerge: seed.callerMerge };
}

/**
 * The record the legacy-state refusal answers with: the shape every other lean
 * record has, ended in `handed-back` with the refusal as its reason. It is never
 * saved — the refusal writes no lean record, so the legacy file is never
 * adopted and a projection of the issue reads only the legacy file.
 */
function legacyRefusalRecord(opts: RunLeanOpts, reason: string): LeanRun {
  const run = newRun(opts);
  const state = "handed-back" as const;
  return { ...run, state, result: { code: EXIT.refused, reason } };
}

export interface Drive {
  repoRoot: string;
  save: (run: LeanRun) => void;
  /** The resolved deadline, so each boundary reads one value. */
  deadlineMs?: number;
}

/** The record writers and report pieces each route into the reporting step needs. */
type ReportWriters = Parameters<typeof reportErroredReview>[2];

function reportWriters(drive: Drive, opts: RunLeanOpts, now: () => number): ReportWriters {
  return {
    repoRoot: opts.repoRoot,
    issue: opts.issue,
    now,
    handler: opts.handlers.handback as HandbackHandler | undefined,
    keyFor: (state: LeanState, n: number) => stepKey(opts.issue, state, n),
    attach: withOutcome,
    finish: (run: LeanRun, reason: string) => endRun(drive, run, "handed-back", reason),
  };
}

/** Stamp the terminal result and persist — the only place `result` is written. */
function endRun(drive: Drive, run: LeanRun, state: LeanState, reason: string): LeanRun {
  const done: LeanRun = { ...run, state, result: { code: exitCodeFor(state), reason } };
  drive.save(done);
  return done;
}
// `apply` ends a run through THIS stamp — one writer of the terminal record, whichever module
// reaches it. Installed at load; the seam throws loudly if a build ever forgets it.
installEndRun(endRun);

/** `endRun` in the shape `runLean` returns, for a gate that stops a resumed run. */
function ended(drive: Drive, run: LeanRun, state: LeanState, reason: string): RunLeanResult {
  const done = endRun(drive, run, state, reason);
  return { run: done, code: done.result?.code ?? exitCodeFor(state), state };
}

/** Attach an outcome to one step, leaving the others alone. */
function withOutcome(run: LeanRun, key: string, outcome: Outcome, endedAt: number): LeanRun {
  return {
    ...run,
    steps: run.steps.map((s) =>
      s.key === key ? { key, state: s.state, startedAt: s.startedAt, endedAt, outcome } : s,
    ),
  };
}

/**
 * Copy `ready`'s two run-level fields off its verdict onto the run — field by
 * field, and only from `ready`, because each is owned by that step's verdict
 * (`OWNER_OF_FIELD`) and a step that cannot own a field on the record cannot put
 * it there either. The config is NOT one of them: every step reads it through the
 * loader at the run's base, so a snapshot on the record would be a second answer
 * to one question, and one a hand edit could change.
 */
function applyReadyFacts(run: LeanRun, outcome: Outcome): LeanRun {
  return {
    ...run,
    ...(outcome.baseSha === undefined || run.baseSha !== "" ? {} : { baseSha: outcome.baseSha }),
    ...(outcome.derivedSpec === undefined ? {} : { derivedSpec: outcome.derivedSpec }),
  };
}

/**
 * Has this run earned the merge? The direct certificate and the newest DECIDED `ci` both green, and no `draft`
 * left standing. Rules live in `engine-facts.ts`, shared with the stamp check.
 */
const landEarned = engineFacts.landEarned;

/** The reason the record gives for refusing the merge, for the handback line. */
const landRefusal = engineFacts.landRefusal;

/** Why a stamped `result` is not the answer its own step log gives, or `undefined` when it is. */
const stampedResultRefusal = engineFacts.stampedResultRefusal;

/** Run one handler, record its outcome (or its throw), save once. */
async function settle(
  drive: Drive,
  opts: RunLeanOpts,
  run: LeanRun,
  key: string,
  state: LeanState,
  now: () => number,
): Promise<LeanRun> {
  const handler = opts.handlers[state] as LeanHandler;
  let outcome: Outcome;
  const settlement = createSettlementProgress(run, key, state, now, (saved) => drive.save(saved));
  try {
    // A pending entry belongs to the process that died before it settled.
    settlement.closePending();
    const settled = await settleHandler(
      state,
      handler,
      {
        repoRoot: opts.repoRoot,
        issue: opts.issue,
        // The handler sees the caller's copy: what a handler reads is "the log before this visit".
        run,
        steps: run.steps,
        stepKey: key,
        now,
        signal: opts.signal,
        noteProgress: settlement.noteProgress,
        registerProgressClose: settlement.registerProgressClose,
      },
      opts.signal,
      opts.stepKillGraceMs,
      state === "direct" ? settlement.drainCut : undefined,
    );
    // A direct cut has already made one bounded attempt to drain its progress closers. Awaiting
    // the same close again here would wait forever when one of those closers never settles.
    if (settled !== "cut" || state !== "direct") await settlement.close();
    if (settled === "cut") {
      // The step never answered. Save the log as it stands — the open entry is what makes a
      // resume re-run this one step and nothing else — and stop the run the way the boundary
      // would have, so a kill cannot leave a run registered as running behind a wedged child.
      const current = settlement.current;
      drive.save(current);
      return await stopAtBoundary({
        end: (r, reason) => endRun(drive, r, "handed-back", reason),
        request: reportWriters(drive, opts, now),
        run: current,
        stoppedAt: state,
        cause: killCause(current, state),
        reportCause: "job killed",
        now,
      });
    }
    outcome = settled;
  } catch (err) {
    await settlement.close();
    outcome = errorOutcome(state, err);
  }
  // What the step saved before it decided rides its outcome on every arm, a throw included.
  const current = settlement.current;
  const progress = current.steps.find((s) => s.key === key)?.progress;
  const logged = withOutcome(current, key, { ...progress, ...outcome }, now());
  // `ready`'s verdict also has to land on the RUN, not only its step record:
  // `derivedSpec` is the only copy of a contract that exists on no issue. Keyed on the
  // step's STATE — `key` is `<issue>:<state>:<n>`, so it is never the bare `ready`.
  const withFacts = state === "ready" ? applyReadyFacts(logged, outcome) : logged;
  if (outcome.kind === "error") {
    drive.save(withFacts);
    const reason = handlerErrorReason(state, outcome.message);
    // #2667: a `review` that threw over a certified head owes the reporting step the throw would
    // skip; every other state's throw, and an errored review over nothing green, takes the stamp.
    const reported =
      state === "review"
        ? await reportErroredReview(withFacts, reason, reportWriters(drive, opts, now))
        : undefined;
    return reported ?? endRun(drive, withFacts, "handed-back", reason);
  }
  // An outcome the table does not list is a handler bug, whatever the state. The `adopted` pair
  // carries a second half the table cannot express (#2929) — the kind is only legal with the head
  // its entry check resolved — and a handler that returns the pair without one is the same class
  // of bug: `illegalArrival` refuses it in the engine's own words, never toward a push.
  if (!hasTransition(state, outcome.kind)) {
    drive.save(withFacts);
    return endRun(
      drive,
      withFacts,
      "handed-back",
      `no transition for ${state} + ${JSON.stringify(outcome.kind)}`,
    );
  }
  const lyingAdoption =
    outcome.kind === "adopted" && !isFullCommitSha(outcome.adoptedHead ?? "")
      ? `an adopted verdict must carry adoptedHead, the 40-hex commit the entry check resolved (${JSON.stringify(outcome.adoptedHead)})`
      : undefined;
  if (lyingAdoption !== undefined) {
    drive.save(withFacts);
    return endRun(drive, withFacts, "handed-back", lyingAdoption);
  }
  return apply(drive, withFacts, outcome);
}

/**
 * Drive a run to a terminal state. A handler that throws does NOT retry: the step records
 * `{kind: "error", message}` and the run ends `handed-back`.
 */
export async function runLean(opts: RunLeanOpts): Promise<RunLeanResult> {
  return runWithSessionRepoRoot(opts.repoRoot, () => runLeanInner(opts));
}

async function runLeanInner(opts: RunLeanOpts): Promise<RunLeanResult> {
  // The upgrade refusal BEFORE the lock and before any record: a legacy
  // `.pi/work-state/<issue>.json` is a cycle no live engine resumes, and a run
  // that wrote a lean record beside it would answer the collision differently on
  // the next start. Nothing about another issue's leftover reaches here — each
  // run asks only about its own issue.
  const legacy = refuseLegacyWorkState(opts.repoRoot, opts.issue);
  if (legacy !== undefined) {
    return {
      run: legacyRefusalRecord(opts, legacy.reason),
      code: legacy.code,
      state: legacy.state,
    };
  }
  const now = opts.now ?? Date.now;
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
  const release = acquireLock(opts.repoRoot, opts.issue);
  try {
    const file = leanStateFile(opts.repoRoot, opts.issue);
    const found = loadRun(opts.repoRoot, opts.issue);
    const loaded = found !== undefined && (await opts.isStale?.(found)) ? undefined : found;
    // The drive carries the deadline once, so every boundary reads one value.
    const drive: Drive = {
      repoRoot: opts.repoRoot,
      save: (run) => saveRun(opts.repoRoot, run),
      deadlineMs: loaded?.deadlineMs,
    };
    let run: LeanRun;
    if (loaded === undefined) {
      run = newRun(opts);
    } else {
      // Drive from the DERIVED position, never the snapshot.
      const position = verifiedPosition(file, loaded);
      run = { ...loaded, state: position.state, counters: position.counters };
      const derivedState = position.state;
      if (run.result !== undefined) {
        // A second `/work-lean` on a finished issue. The verbatim return is only for a record
        // whose result its OWN log earned: `result` is a cache, not the record.
        const refusal = stampedResultRefusal(file, derivedState, run);
        if (refusal !== undefined) throw new LeanStateError(refusal);
        return { run, code: run.result.code, state: run.state };
      }
      run = lowerCallerMerge(run, opts.seed?.callerMerge, drive.save);
      run = startedCaller(run, opts.seed);
      if (run.state === "land" && !landEarned(run))
        // The fold reached `land` through `next()`, the edge check, not the arrival check.
        return ended(drive, run, "handed-back", landRefusal(run));
      if (run.state === "landed" && !landEarned(run))
        // Otherwise a record could assert its own merge by writing the step that says so.
        return ended(drive, run, "handed-back", landRefusal(run));
    }
    if (run.result === undefined) {
      run = withCurrentOwner(run);
      drive.save(run);
    }
    return await driveLoop(drive, opts, run, now, maxSteps);
  } finally {
    release();
  }
}

async function driveLoop(
  drive: Drive,
  opts: RunLeanOpts,
  initial: LeanRun,
  now: () => number,
  maxSteps: number,
): Promise<RunLeanResult> {
  let iterations = 0;
  // The loop's current position, not the parameter: biome's noParameterAssign forbids reassigning.
  let run = initial;

  while (run.result === undefined) {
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
        request: reportWriters(drive, opts, now),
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
    run = await startStep(drive, opts, run, state, now);
  }

  return { run, code: run.result?.code ?? exitCodeFor(run.state), state: run.state };
}

/** Write one step ahead and run it: the half of the loop's body that touches the record. */
async function startStep(
  drive: Drive,
  opts: RunLeanOpts,
  run: LeanRun,
  state: LeanState,
  now: () => number,
): Promise<LeanRun> {
  const key = stepKey(opts.issue, state, nextAttempt(run, state));
  // Write-ahead BEFORE the handler runs: a process that dies here leaves a step with no outcome,
  // which is the "re-run this one" signal.
  const started = writeAheadStep(run, key, state, now());
  drive.save(started);
  // A line at each boundary: a step can sit inside one model call for twenty minutes. Stderr,
  // because stdout is the JSON stream in `-p` mode.
  trace(`lean #${opts.issue} ${key} start`);
  const done = await settle(drive, opts, started, key, state, now);
  const verdict = newestDecided(done.steps, state)?.outcome?.kind ?? "undecided";
  trace(`lean #${opts.issue} ${key} end: ${verdict}`);
  return done;
}
