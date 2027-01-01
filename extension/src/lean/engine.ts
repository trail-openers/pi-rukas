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
import { combinedSignal } from "../lean-direct-cancel.ts";
import { reportErroredReview } from "../lean-errored-review-report.ts";
import { handlerErrorReason } from "../lean-handler-error-reason.ts";
import { runWithSessionRepoRoot } from "../session-repo-root.ts";
import type { CycleBudgetMs } from "../work-driver-deadline.ts";
import { apply, buildRun, installEndRun, newRunSeedProblem } from "./engine-apply.ts";
import { driveLoop } from "./engine-drive.ts";
import { engineFacts } from "./engine-facts.ts";
import { killCause, settleHandler } from "./engine-kill.ts";
import { type HandbackHandler, stopAtBoundary } from "./engine-report.ts";
import { clearStopCode, endRun, ended, stopForSignal, withOutcome } from "./engine-stamp.ts";
import { errorOutcome } from "./error-outcome.ts";
import { refuseLegacyWorkState } from "./legacy-work-state.ts";
import { acquireLock } from "./lock.ts";
import { hasTransition } from "./machine.ts";
import { verifiedPosition } from "./resume.ts";
import type { SeedFields } from "./run-opts.ts";
import { progressProblem } from "./state-outcome.ts";
import {
  type LeanRun,
  type LeanState,
  LeanStateError,
  type Outcome,
  type Step,
  leanStateFile,
  loadRun,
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
  /** The caller's job kill, which retains its existing killing behavior. */
  signal?: AbortSignal;
  /** Either cancellation source, for handler-level stop checks. */
  runSignal?: AbortSignal;
  /** The headless signal alone, for cooperative child and executor seams. */
  childSignal?: AbortSignal;
  /**
   * Save fields the step owns onto its own write-ahead entry before it decides, so a crash
   * mid-step leaves them for the re-run; the decided outcome carries them too. Throws on a
   * field `OWNER_OF_FIELD` does not give this state. Absent outside the engine.
   */
  noteProgress?: (fields: Partial<Outcome>) => void;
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
   * The headless lean verb's signal. It aborts children cooperatively and stops at a step
   * boundary without stamping a terminal result; unlike `signal`, it never cuts a handler.
   */
  childSignal?: AbortSignal;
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
  /** 0 landed, 10 handed-back, 11 not-ready, or a derived signal/crash code. */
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

// `apply` ends a run through THIS stamp — one writer of the terminal record, whichever module
// reaches it. Installed at load; the seam throws loudly if a build ever forgets it.
installEndRun(endRun);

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
  let current = run;
  const noteProgress = (fields: Partial<Outcome>): void => {
    const problem = progressProblem(fields, state);
    if (problem !== undefined) throw new LeanStateError(`${key}: ${problem}`);
    current = {
      ...current,
      steps: current.steps.map((s) =>
        s.key === key ? { ...s, progress: { ...s.progress, ...fields } } : s,
      ),
    };
    drive.save(current);
  };
  const signalled = (): boolean => opts.childSignal?.aborted === true;
  if (signalled()) return stopForSignal(drive, current);
  let handlerFinished = false;
  let finishedAtSignal: boolean | undefined;
  const onSignal = (): void => {
    finishedAtSignal = handlerFinished;
  };
  opts.childSignal?.addEventListener("abort", onSignal, { once: true });
  try {
    const settled = await settleHandler(
      state,
      async (ctx) => {
        try {
          const outcome = await handler(ctx);
          handlerFinished = true;
          return outcome;
        } catch (err) {
          handlerFinished = true;
          throw err;
        }
      },
      {
        repoRoot: opts.repoRoot,
        issue: opts.issue,
        // The handler sees the caller's copy: what a handler reads is "the log before this visit".
        run,
        steps: run.steps,
        stepKey: key,
        now,
        signal: opts.signal,
        runSignal: combinedSignal(opts.signal, opts.childSignal),
        childSignal: opts.childSignal,
        noteProgress,
      },
      opts.signal,
      opts.stepKillGraceMs,
    );
    if (settled === "cut") {
      if (signalled()) return stopForSignal(drive, current);
      // The step never answered. Save the log as it stands — the open entry is what makes a
      // resume re-run this one step and nothing else — and stop the run the way the boundary
      // would have, so a kill cannot leave a run registered as running behind a wedged child.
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
    if (signalled() && finishedAtSignal === false) return stopForSignal(drive, current);
    outcome = errorOutcome(state, err);
  } finally {
    opts.childSignal?.removeEventListener("abort", onSignal);
  }
  // What the step saved before it decided rides its outcome on every arm, a throw included.
  const progress = current.steps.find((s) => s.key === key)?.progress;
  const logged = withOutcome(current, key, { ...progress, ...outcome }, now());
  // `ready`'s verdict also has to land on the RUN, not only its step record:
  // `derivedSpec` is the only copy of a contract that exists on no issue. Keyed on the
  // step's STATE — `key` is `<issue>:<state>:<n>`, so it is never the bare `ready`.
  const withFacts = state === "ready" ? applyReadyFacts(logged, outcome) : logged;
  const lyingAdoption =
    outcome.kind === "adopted" && !isFullCommitSha(outcome.adoptedHead ?? "")
      ? `an adopted verdict must carry adoptedHead, the 40-hex commit the entry check resolved (${JSON.stringify(outcome.adoptedHead)})`
      : undefined;
  if (signalled()) {
    // A handler that finished before the signal owes its outcome: save it and
    // stop before the next transition. A handler still running at signal time
    // stays undecided, so the resume reruns exactly that step.
    if (
      handlerFinished &&
      finishedAtSignal !== false &&
      outcome.kind !== "error" &&
      hasTransition(state, outcome.kind) &&
      lyingAdoption === undefined
    )
      return stopForSignal(drive, withFacts);
    return stopForSignal(drive, current);
  }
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
    const stale = found !== undefined && (await opts.isStale?.(found));
    if (stale === true && found?.stopCode !== undefined)
      throw new LeanStateError(
        `${file}: a signal-stopped run is unfinished and cannot be superseded`,
      );
    const loaded = stale ? undefined : found;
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
      if (run.stopCode !== undefined) {
        run = clearStopCode(run);
        drive.save(run);
      }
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
    return await driveLoop(
      drive,
      opts,
      run,
      now,
      maxSteps,
      settle,
      reportWriters(drive, opts, now),
    );
  } finally {
    release();
  }
}
