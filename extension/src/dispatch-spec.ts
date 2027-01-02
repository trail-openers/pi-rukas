import { validateRequiredOutputs } from "./required-output-contract.ts";
import type { DispatchSpec } from "./types.ts";

/**
 * Issue #92: the agent must not pick subagent provider/model per dispatch —
 * that's a data-residency / jurisdiction-routing decision and belongs to the
 * user, via `/ensemble-model` or PI_ENSEMBLE_* env vars. The tool schemas no
 * longer declare a `model` field, but a misaligned client could still pass
 * one; strip it explicitly before the spec reaches spawnSpecialist. `lens`
 * (#1348) selects the per-lens model tier, so it is stripped too: only the
 * lens fan-out, which calls spawnSpecialist directly, may set it.
 *
 * Internal verification state is stripped at the same boundary; required-output
 * declarations are validated, never mined from prompt prose.
 */
export function stripModelOverride(spec: DispatchSpec): DispatchSpec {
  validateRequiredOutputs(spec.requiredOutputs);
  if (
    "model" in spec ||
    "lens" in spec ||
    "requiredOutputBase" in spec ||
    "requiredOutputBaseline" in spec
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
