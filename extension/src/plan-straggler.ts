/**
 * plan-straggler — the bounded grace at the end of a plan investigation.
 *
 * The duplicate-risk child remains an ordinary member of the barrier. Once it
 * settles, every angle still running gets the same grace; an angle that settles
 * during that window is kept, and only the remainder are aborted. The clock is
 * injectable so the barrier can be tested without a real thirty-minute wait.
 */

export const PLAN_STRAGGLER_GRACE_ENV = "PI_ENSEMBLE_PLAN_STRAGGLER_GRACE_MS";

/**
 * The p75-style grace budget uses the measured p90 base of 664 seconds plus
 * ONE p90→p95 extension grant of 350 seconds, yielding the measured p95 value
 * of 1014 seconds. The measurement is the 89 barrier groups / 320 children
 * history recorded for #2876; the 30-minute dispatch cap remains the backstop.
 * Keep the percentile and the grant beside the number.
 */
export const PLAN_STRAGGLER_GRACE_PERCENTILE = 75;
export const PLAN_STRAGGLER_GRACE_BASE_MS = 664_000;
export const PLAN_STRAGGLER_EXTENSION_MS = 350_000;
export const PLAN_STRAGGLER_GRACE_DEFAULT_MS =
  PLAN_STRAGGLER_GRACE_BASE_MS + PLAN_STRAGGLER_EXTENSION_MS;

export type PlanStragglerGraceSetting = number | "off";

/** Read the knob on every call. Only the exact `off` spelling disables grace. */
export function planStragglerGraceSetting(
  env: Record<string, string | undefined> = process.env,
): PlanStragglerGraceSetting {
  const raw = env[PLAN_STRAGGLER_GRACE_ENV]?.trim();
  if (raw === "off") return "off";
  if (raw !== undefined && raw !== "") {
    const value = Number(raw);
    if (Number.isSafeInteger(value) && value > 0) return value;
  }
  return PLAN_STRAGGLER_GRACE_DEFAULT_MS;
}

/** The numeric grace, or undefined for the explicit `off` arm. */
export function planStragglerGraceMs(
  env: Record<string, string | undefined> = process.env,
): number | undefined {
  const setting = planStragglerGraceSetting(env);
  return setting === "off" ? undefined : setting;
}

/** Backwards-friendly short name for callers that already use `straggler`. */
export const stragglerGraceMs = planStragglerGraceMs;

export interface StragglerOptions {
  /** A test/caller override; omitted means read the environment at call time. */
  graceMs?: number | "off";
  /** The extension grant included in the default disclosure, in milliseconds. */
  extensionMs?: number;
  now?: () => number;
  /** Injectable wait; the signal cancels the wait when every angle has settled. */
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface AngleCut {
  /** Milliseconds from this angle's dispatch to the cut. */
  elapsedMs: number;
  /** The total grace applied, including any extension grant. */
  graceMs: number;
  /** The extension grant included in `graceMs`, when the default was used. */
  extensionMs: number;
}

export interface AngleDispatch<T> {
  name: string;
  run: (signal: AbortSignal) => Promise<T>;
}

export type AngleOutcome<T> = { result: T } | { cut: AngleCut };

export interface AngleBarrierResult<D, T> {
  duplicate: D | undefined;
  angles: AngleOutcome<T>[];
}

interface InternalOutcome<T> {
  kind: "result" | "error";
  result?: T;
  error?: unknown;
}

interface AngleState<T> {
  controller: AbortController;
  startedAt: number;
  settled: boolean;
  cutRequested: boolean;
  cut?: AngleCut;
  abortObserved: Promise<void>;
  done: Promise<InternalOutcome<T>>;
  cutPromise: Promise<AngleCut>;
  resolveCut: (cut: AngleCut) => void;
  outcome: Promise<AngleOutcome<T>>;
}

function startAngle<T>(angle: AngleDispatch<T>, now: () => number): AngleState<T> {
  const controller = new AbortController();
  let resolveCut!: (cut: AngleCut) => void;
  const cutPromise = new Promise<AngleCut>((resolve) => {
    resolveCut = resolve;
  });
  let observeAbort!: () => void;
  const abortObserved = new Promise<void>((resolve) => {
    observeAbort = resolve;
  });
  controller.signal.addEventListener("abort", observeAbort, { once: true });
  const state = {
    controller,
    startedAt: now(),
    settled: false,
    cutRequested: false,
    abortObserved,
    cutPromise,
    resolveCut,
  } as AngleState<T>;
  let raw: Promise<InternalOutcome<T>>;
  try {
    raw = Promise.resolve(angle.run(controller.signal)).then(
      (result) => ({ kind: "result" as const, result }),
      (error) => ({ kind: "error" as const, error }),
    );
  } catch (error) {
    raw = Promise.resolve({ kind: "error" as const, error });
  }
  state.done = raw.then((outcome) => {
    state.settled = true;
    return outcome;
  });
  state.outcome = (async () => {
    // A cut wins over the abort-shaped dispatch result. If the child settles
    // normally first, the done arm wins and its finding is built as today.
    await Promise.race([state.done, cutPromise]);
    if (state.cutRequested) return { cut: await cutPromise };
    if (state.cut) return { cut: state.cut };
    const outcome = await state.done;
    if (outcome.kind === "error") throw outcome.error;
    return { result: outcome.result as T };
  })();
  // The aggregate is attached only after the duplicate and grace phases. Mark
  // every rejection observed now so an early transport failure cannot become
  // an unhandled rejection before that aggregate is reached.
  void state.outcome.catch(() => undefined);
  return state;
}

async function cutAngle<T>(
  state: AngleState<T>,
  now: () => number,
  graceMs: number,
  extensionMs: number,
): Promise<void> {
  if (state.settled || state.cut || state.cutRequested) return;
  // Mark the intent before aborting: a dispatch can settle synchronously from
  // its abort listener, and that result must not displace the cut finding.
  state.cutRequested = true;
  state.controller.abort();
  // The abort event is synchronous, but it is not dispatch completion. Wait
  // for the dispatch's own bounded exit/reap path before publishing the cut:
  // dispatchCore settles only after spawn has reaped the process group.
  await state.abortObserved;
  const elapsed = now() - state.startedAt;
  await state.done;
  state.cut = {
    elapsedMs: Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : 0,
    graceMs,
    extensionMs,
  };
  state.resolveCut(state.cut);
}

async function settleAngles<T>(states: readonly AngleState<T>[]): Promise<void> {
  await Promise.allSettled(states.map((state) => state.outcome));
}

function defaultWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

/**
 * Run the angle fan-out behind the duplicate-risk child. The duplicate is
 * awaited, never cut. If grace is disabled (`undefined`), this is the old
 * wait-for-everything barrier. Otherwise the grace starts only after the
 * duplicate settles and ends early when all angles have settled.
 */
export async function runAngleBarrier<D, T>(
  duplicate: Promise<D> | undefined,
  angles: readonly AngleDispatch<T>[],
  opts: {
    graceMs?: number;
    extensionMs?: number;
    now?: () => number;
    wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  } = {},
): Promise<AngleBarrierResult<D, T>> {
  const now = opts.now ?? Date.now;
  const states = angles.map((angle) => startAngle(angle, now));
  const abortRunning = () => {
    for (const state of states) if (!state.settled && !state.cut) state.controller.abort();
  };

  let duplicateResult: D | undefined;
  try {
    duplicateResult = duplicate === undefined ? undefined : await duplicate;
  } catch (error) {
    abortRunning();
    await settleAngles(states);
    throw error;
  }

  if (opts.graceMs !== undefined && states.some((state) => !state.settled)) {
    const grace = new AbortController();
    const wait = opts.wait ?? defaultWait;
    const waiting = Promise.resolve()
      .then(() => wait(opts.graceMs as number, grace.signal))
      .then(() => "expired" as const);
    const settled = Promise.all(states.map((state) => state.done)).then(() => "settled" as const);
    let winner: "expired" | "settled";
    try {
      winner = await Promise.race([waiting, settled]);
    } catch (error) {
      grace.abort();
      abortRunning();
      await settleAngles(states);
      throw error;
    } finally {
      grace.abort();
    }
    if (winner === "expired") {
      await Promise.all(
        states.map((state) => cutAngle(state, now, opts.graceMs as number, opts.extensionMs ?? 0)),
      );
    }
  }

  const outcomes = await Promise.all(states.map((state) => state.outcome));
  return { duplicate: duplicateResult, angles: outcomes };
}
