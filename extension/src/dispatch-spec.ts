import { validateRequiredOutputs } from "./required-output-contract.ts";
import type { DispatchSpec } from "./types.ts";

/**
 * Strip caller-supplied model and internal verification state at the public
 * dispatch boundary. Required-output declarations remain explicit data.
 */
export function stripModelOverride(spec: DispatchSpec, preserveVerification = false): DispatchSpec {
  validateRequiredOutputs(spec.requiredOutputs);
  if (
    "model" in spec ||
    "lens" in spec ||
    (!preserveVerification && ("requiredOutputBase" in spec || "requiredOutputBaseline" in spec))
  ) {
    const {
      model: _m,
      lens: _l,
      requiredOutputBase: _base,
      requiredOutputBaseline: _baseline,
      ...rest
    } = spec as DispatchSpec & {
      model?: unknown;
      lens?: unknown;
      requiredOutputBase?: unknown;
      requiredOutputBaseline?: unknown;
    };
    return rest as DispatchSpec;
  }
  return spec;
}
