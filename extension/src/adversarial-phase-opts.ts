/** Build one adversarial phase's options beside the phase that consumes them. */
import type { AdversarialLoopParams } from "./adversarial-loop-params.ts";
import type { RunPhaseOpts } from "./adversarial-phase.ts";

export function runPhaseOptions(
  params: AdversarialLoopParams,
  runId: string,
  signal: AbortSignal,
  orchestratorJobId: string,
): RunPhaseOpts {
  const opts: RunPhaseOpts = {
    runId,
    signal,
    orchestratorJobId,
    sessionRepoRoot: params.sessionRepoRoot,
    // An absent optional stays absent rather than becoming `undefined`, so the
    // phase options are exactly what the caller supplied.
    ...(params.onSlow ? { onSlow: params.onSlow } : {}),
    ...(params.pi ? { pi: params.pi } : {}),
    processGroup: params.processGroup,
    workCycleTrust: params.workCycleTrust,
    // #1978 — the caller's budget arms, forwarded verbatim (`budgetSignal` is named apart: the loop's
    // own `signal` above is a different abort). #2644 — the window beside the bound is that lever.
    get childBoundMs() {
      return params.childBoundMs;
    },
    ...(params.stallWindowMinutes === undefined
      ? {}
      : { stallWindowMinutes: params.stallWindowMinutes }),
    ...(params.signal === undefined ? {} : { budgetSignal: params.signal }),
    onProgress: params.onProgress,
    ...(params.progress === undefined ? {} : { progress: params.progress }),
  };
  if (params.childBoundGraceMs !== undefined) {
    Object.defineProperty(opts, "childBoundGraceMs", {
      enumerable: true,
      configurable: true,
      get: () => params.childBoundGraceMs,
    });
  }
  return opts;
}
