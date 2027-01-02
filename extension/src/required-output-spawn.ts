import type { SpawnOptions } from "./pi-event-shapes.ts";
import {
  finalizeRequiredOutputs,
  requiredOutputReask,
  withRequiredOutputContract,
} from "./required-outputs.ts";
import { withOperatorConfigGuard } from "./spawn-operator-config.ts";
import type { DispatchResult, DispatchSpec } from "./types.ts";

/** Keep the operator-config guard around the actual child spawn. */
export function guardSpawn(
  spec: DispatchSpec,
  opts: SpawnOptions,
  spawnInner: (spec: DispatchSpec, opts: SpawnOptions) => Promise<DispatchResult>,
): Promise<DispatchResult> {
  return withOperatorConfigGuard(spec.role, () => spawnInner(spec, opts));
}

/** Arm the brief and its pre-child verification base at the common spawn seam. */
export function armRequiredOutputSpawn(spec: DispatchSpec): DispatchSpec {
  return withRequiredOutputContract(spec);
}

/** Finalize after every spawn wrapper, including test doubles and isolation. */
export function finalizeSpawnRequiredOutputs(
  spec: DispatchSpec,
  opts: SpawnOptions,
  result: DispatchResult,
): Promise<DispatchResult> {
  if (spec.requiredOutputBase !== undefined) result.requiredOutputBase = spec.requiredOutputBase;
  if (spec.requiredOutputBaseline !== undefined)
    result.requiredOutputBaseline = spec.requiredOutputBaseline;
  return finalizeRequiredOutputs(spec.requiredOutputs, result, {
    cwd: spec.cwd,
    base: spec.requiredOutputBase,
    baseline: spec.requiredOutputBaseline,
    reask:
      opts.requiredOutputReask ??
      requiredOutputReask(spec, {
        writeFence: opts.writeFence,
        childBoundMs: opts.childBoundMs,
        timeoutMs: opts.timeoutMs,
        workCycleTrust: opts.workCycleTrust,
        signal: opts.signal,
      }),
  });
}
