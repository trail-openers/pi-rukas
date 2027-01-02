import type { SpawnOptions } from "./pi-event-shapes.ts";
import { requiredOutputState } from "./required-output-verification.ts";
import {
  finalizeRequiredOutputs,
  requiredOutputReask,
  withRequiredOutputContract,
} from "./required-outputs.ts";
import type { DispatchResult, DispatchSpec } from "./types.ts";

/** Arm the brief and its pre-child verification base at the common spawn seam. */
export function armRequiredOutputSpawn(spec: DispatchSpec): DispatchSpec {
  const prepared = withRequiredOutputContract(spec);
  if (prepared.requiredOutputs === undefined) return prepared;
  return { ...prepared, ...requiredOutputState(prepared) };
}

/** Finalize after every spawn wrapper, including test doubles and isolation. */
export function finalizeSpawnRequiredOutputs(
  spec: DispatchSpec,
  opts: SpawnOptions,
  result: DispatchResult,
): Promise<DispatchResult> {
  if (spec.requiredOutputs === undefined) return Promise.resolve(result);
  const withState: DispatchResult = {
    ...result,
    ...(spec.requiredOutputBase === undefined
      ? {}
      : { requiredOutputBase: spec.requiredOutputBase }),
    ...(spec.requiredOutputBaseline === undefined
      ? {}
      : { requiredOutputBaseline: spec.requiredOutputBaseline }),
  };
  return finalizeRequiredOutputs(spec.requiredOutputs, withState, {
    cwd: spec.cwd,
    base: spec.requiredOutputBase,
    baseline: spec.requiredOutputBaseline,
    signal: opts.signal,
    reask:
      opts.requiredOutputReask ??
      (opts.writeFence === undefined
        ? undefined
        : requiredOutputReask(spec, {
            writeFence: opts.writeFence,
            childBoundMs: opts.childBoundMs,
            timeoutMs: opts.timeoutMs,
            workCycleTrust: opts.workCycleTrust,
            signal: opts.signal,
            extraArgs: opts.extraArgs,
          })),
  });
}
